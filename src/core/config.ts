import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { dirname, join } from "node:path";
import { parse, stringify } from "smol-toml";
import { lstat, mkdir, open, readFile, rename, rm, rmdir, writeFile } from "./safe-io.js";
import { CLIError, ExitCode } from "./errors.js";
import { configPath, credentialsPath, profilesPath } from "./paths.js";
import { collectionAliases, safeProfileName } from "./validators.js";
import { getProfileConfig } from "./profiles-map.js";

export type Config = {
  output?: "json" | "human";
  default_collection?: number;
  default_limit?: number;
  active_profile?: string;
  base_url?: string;
  auth_url?: string;
  token_url?: string;
  max_retries?: number;
};

export type CredentialProfile = {
  revision?: string;
  access_token?: string;
  refresh_token?: string;
  token_type?: string;
  expires_at?: string;
  client_id?: string;
  client_secret?: string;
  redirect_uri?: string;
};

export type Credentials = { profiles: Record<string, CredentialProfile> };
export type Profiles = { profiles: Record<string, Config> };

export async function readConfig(path?: string): Promise<Config> {
  const resolved = path ?? activeConfigPath();
  try {
    const text = await readFile(resolved, "utf8");
    return parse(text) as Config;
  } catch (error: any) {
    if (error?.code === "ENOENT") return {};
    throw new CLIError({
      code: "config_invalid",
      message: `Could not read config: ${error.message}`,
      exitCode: ExitCode.Failure,
    });
  }
}

let configPathOverride: string | undefined;
let runtimeCache: { key: string; value: Promise<RuntimeContext> } | undefined;

export function setConfigPathOverride(path: string | undefined): void {
  if (configPathOverride !== path) runtimeCache = undefined;
  configPathOverride = path;
}

export function activeConfigPath(): string {
  return configPathOverride ?? configPath();
}

export async function writeConfig(config: Config, path?: string): Promise<void> {
  runtimeCache = undefined;
  const resolved = path ?? activeConfigPath();
  await mkdir(dirname(resolved), { recursive: true, mode: 0o700 });
  await writeFile(resolved, stringify(config), { mode: 0o600 });
}

function insecureFile(): CLIError {
  return new CLIError({
    code: "credentials_insecure_permissions",
    message: "Cannot verify a private, user-owned credentials file",
    hint: "Inspect the file and run raindrop doctor --fix-permissions",
    exitCode: ExitCode.Auth,
  });
}

// Use native SIDs, not localized account names or parsed icacls output.
// Neither the path nor the operation is interpolated into the script.
const aclScript = `
$ErrorActionPreference = 'Stop'
$file = $env:RD_FILE
$sid = [Security.Principal.WindowsIdentity]::GetCurrent().User
$type = [Security.Principal.SecurityIdentifier]
if (!$sid -or ([IO.File]::GetAttributes($file) -band [IO.FileAttributes]::ReparsePoint)) { exit 1 }
if ($env:RD_FIX -eq 'yes') {
  $acl = [Security.AccessControl.FileSecurity]::new()
  $acl.SetOwner($sid)
  $acl.SetAccessRuleProtection($true, $false)
  $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($sid, 'FullControl', 'Allow'))
  [IO.File]::SetAccessControl($file, $acl)
}
$acl = [IO.File]::GetAccessControl($file)
if (!$acl.GetOwner($type).Equals($sid)) { exit 1 }
$own = $false
foreach ($rule in $acl.GetAccessRules($true, $true, $type)) {
  if ($rule.AccessControlType -ne 'Allow') { continue }
  if ($rule.IdentityReference.Equals($sid)) { $own = $true }
  elseif ($rule.IdentityReference.Value -notin 'S-1-5-18','S-1-5-32-544') { exit 1 }
}
if (!$own) { exit 1 }
[Console]::Write('private')
`;

function windowsAcl(path: string, fix: boolean) {
  const root = process.env.SystemRoot;
  if (!root) throw insecureFile();
  const result = spawnSync(
    join(root, "System32", "WindowsPowerShell", "v1.0", "powershell.exe"),
    ["-NoProfile", "-NonInteractive", "-Command", aclScript],
    {
      encoding: "utf8",
      timeout: 10000,
      env: { SystemRoot: root, RD_FILE: path, RD_FIX: fix ? "yes" : "no" },
    },
  );
  if (result.status !== 0 || result.stdout !== "private") throw insecureFile();
}

async function privateFile(path: string, operation: "check" | "repair" | "read") {
  const windows = process.platform === "win32";
  const entry = await lstat(path, { bigint: true }).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw insecureFile();
    return undefined;
  });
  if (!entry) return;
  if (!entry.isFile() || entry.nlink !== 1n) throw insecureFile();
  const file = await open(
    path,
    windows ? "r" : constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  ).catch(() => {
    throw insecureFile();
  });
  try {
    const info = await file.stat({ bigint: true });
    if (!info.isFile() || info.ino !== entry.ino || info.dev !== entry.dev || info.nlink !== 1n)
      throw insecureFile();
    if (windows) {
      windowsAcl(path, operation === "repair");
      const after = await lstat(path, { bigint: true });
      if (after.ino !== info.ino || after.dev !== info.dev || !after.isFile()) throw insecureFile();
    } else {
      if (Number(info.uid) !== process.getuid?.()) throw insecureFile();
      if (operation === "repair") await file.chmod(0o600);
      if (((await file.stat()).mode & 0o077) !== 0) throw insecureFile();
    }
    if (operation === "read") return await file.readFile("utf8");
  } finally {
    await file.close();
  }
}

export async function assertPrivateFile(path: string) {
  await privateFile(path, "check");
}
export async function fixPrivateFilePermissions(path: string) {
  await privateFile(path, "repair");
}

export async function readCredentials(path = credentialsPath()): Promise<Credentials> {
  try {
    const text = await privateFile(path, "read");
    if (text === undefined) return { profiles: {} };
    return JSON.parse(text) as Credentials;
  } catch (error) {
    if (error instanceof CLIError) throw error;
    throw new CLIError({
      code: "credentials_invalid",
      message: "Could not read credentials file",
      exitCode: ExitCode.Auth,
    });
  }
}

export async function writeCredentials(credentials: Credentials): Promise<void> {
  runtimeCache = undefined;
  // Neither a profile name nor a custom config file can select the credentials file.
  const destination = credentialsPath();
  const dir = dirname(destination);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const tmp = join(dir, `.credentials-${randomUUID()}.tmp`);
  const file = await open(tmp, "wx", 0o600);
  try {
    try {
      // Secure the new file before writing secrets. On POSIX, use the open handle.
      if (process.platform === "win32") windowsAcl(tmp, true);
      else await file.chmod(0o600);
      await file.writeFile(`${JSON.stringify(credentials, null, 2)}\n`);
    } finally {
      await file.close();
    }
    // Replace the directory entry atomically instead of following a symlink.
    await rename(tmp, destination);
  } catch (error) {
    await rm(tmp, { force: true });
    throw error;
  }
}

// Hold the cross-process lock only during local read/modify/write, never over HTTP.
export async function updateCredentials(update: (current: Credentials) => void): Promise<void> {
  const path = credentialsPath();
  const lock = `${path}.lock`;
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  for (let attempt = 0; ; attempt++) {
    try {
      await mkdir(lock, { mode: 0o700 });
      break;
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "EEXIST")) throw error;
      if (attempt >= 200)
        throw new CLIError({
          code: "credentials_busy",
          message: "Credentials are locked",
          hint: "Retry after other commands finish; inspect credentials.json.lock if a process crashed",
          exitCode: ExitCode.Auth,
        });
      await delay(50);
    }
  }
  try {
    const creds = await readCredentials(path);
    update(creds);
    await writeCredentials(creds);
  } finally {
    await rmdir(lock);
  }
}

export async function readProfiles(path = profilesPath()): Promise<Profiles> {
  try {
    return JSON.parse(await readFile(path, "utf8")) as Profiles;
  } catch (error: any) {
    if (error?.code === "ENOENT") return { profiles: {} };
    throw new CLIError({
      code: "profiles_invalid",
      message: `Could not read profiles: ${error.message}`,
      exitCode: ExitCode.Failure,
    });
  }
}

export async function writeProfiles(profiles: Profiles, path = profilesPath()): Promise<void> {
  runtimeCache = undefined;
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  await writeFile(path, `${JSON.stringify(profiles, null, 2)}\n`, { mode: 0o600 });
}

export async function activeProfileName(explicit?: string): Promise<string> {
  // Validate every source so profile keys can never collide with prototype
  // properties (__proto__, constructor, ...) on the credentials map.
  if (explicit) return safeProfileName(explicit);
  if (process.env.RAINDROP_PROFILE) {
    return safeProfileName(process.env.RAINDROP_PROFILE);
  }
  const cfg = await readConfig();
  return safeProfileName(cfg.active_profile ?? "default");
}

export type RuntimeContext = Required<
  Pick<
    Config,
    | "output"
    | "default_collection"
    | "default_limit"
    | "base_url"
    | "auth_url"
    | "token_url"
    | "max_retries"
  >
> & { profile: string };

export async function resolveRuntime(flags: Record<string, unknown> = {}): Promise<RuntimeContext> {
  const key = runtimeCacheKey(flags);
  if (runtimeCache?.key === key) return runtimeCache.value;
  const value = buildRuntime(flags);
  runtimeCache = { key, value };
  return value;
}

async function buildRuntime(flags: Record<string, unknown>): Promise<RuntimeContext> {
  const cfg = await readConfig();
  const profile = await activeProfileName(
    typeof flags.profile === "string" ? flags.profile : undefined,
  );
  const profiles = await readProfiles();
  const p = getProfileConfig(profiles, profile) ?? {};
  return {
    profile,
    output: outputFrom(flags, p, cfg),
    default_collection: firstNumber(
      ...[
        flags.collection,
        process.env.RAINDROP_DEFAULT_COLLECTION,
        p.default_collection,
        cfg.default_collection,
        0,
      ].map((value) =>
        typeof value === "string" ? (collectionAliases.get(value.toLowerCase()) ?? value) : value,
      ),
    ),
    default_limit: firstNumber(
      flags.limit,
      process.env.RAINDROP_DEFAULT_LIMIT,
      p.default_limit,
      cfg.default_limit,
      50,
    ),
    base_url: String(
      firstDefined(
        flags.baseUrl,
        process.env.RAINDROP_BASE_URL,
        p.base_url,
        cfg.base_url,
        "https://api.raindrop.io/rest/v1",
      ),
    ),
    auth_url: String(
      firstDefined(
        process.env.RAINDROP_AUTH_URL,
        p.auth_url,
        cfg.auth_url,
        "https://raindrop.io/oauth/authorize",
      ),
    ),
    token_url: String(
      firstDefined(
        process.env.RAINDROP_TOKEN_URL,
        p.token_url,
        cfg.token_url,
        "https://raindrop.io/oauth/access_token",
      ),
    ),
    max_retries: firstNumber(process.env.RAINDROP_MAX_RETRIES, p.max_retries, cfg.max_retries, 3),
  };
}

function outputFrom(
  flags: Record<string, unknown>,
  profile: Config,
  file: Config,
): "json" | "human" {
  if (flags.human) return "human";
  if (flags.json || flags.compact || flags.ndjson || flags.fields) return "json";
  return firstDefined(process.env.RAINDROP_OUTPUT, profile.output, file.output, "json") as
    "json" | "human";
}

function firstDefined<T>(...values: Array<T | undefined | null | "">): T {
  for (const value of values) {
    if (value !== undefined && value !== null && value !== "") return value as T;
  }
  return undefined as T;
}

function firstNumber(...values: unknown[]): number {
  for (const value of values) {
    const n = numberFrom(value);
    if (n !== undefined) return n;
  }
  return 0;
}

function numberFrom(value: unknown): number | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  const n = Number(value);
  return Number.isFinite(n) ? n : undefined;
}

function runtimeCacheKey(flags: Record<string, unknown>): string {
  return JSON.stringify({
    configPath: activeConfigPath(),
    flags,
    env: {
      RAINDROP_PROFILE: process.env.RAINDROP_PROFILE,
      RAINDROP_OUTPUT: process.env.RAINDROP_OUTPUT,
      RAINDROP_DEFAULT_COLLECTION: process.env.RAINDROP_DEFAULT_COLLECTION,
      RAINDROP_DEFAULT_LIMIT: process.env.RAINDROP_DEFAULT_LIMIT,
      RAINDROP_BASE_URL: process.env.RAINDROP_BASE_URL,
      RAINDROP_AUTH_URL: process.env.RAINDROP_AUTH_URL,
      RAINDROP_TOKEN_URL: process.env.RAINDROP_TOKEN_URL,
      RAINDROP_MAX_RETRIES: process.env.RAINDROP_MAX_RETRIES,
    },
  });
}
