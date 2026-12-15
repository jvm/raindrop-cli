import { stat } from "./safe-io.js";
import { CLIError, ExitCode } from "./errors.js";

export const bookmarkSorts = [
  "-created",
  "created",
  "score",
  "-sort",
  "title",
  "-title",
  "domain",
  "-domain",
];
export const bookmarkTypes = ["article", "image", "video", "audio", "document", "link"];
export const collectionViews = ["list", "simple", "grid", "masonry"];
export const exportFormats = ["csv", "html", "zip"];
export const backupFormats = ["csv", "html"];
export const sharingRoles = ["member", "viewer"];
export const highlightColors = [
  "blue",
  "brown",
  "cyan",
  "gray",
  "green",
  "indigo",
  "orange",
  "pink",
  "purple",
  "red",
  "teal",
  "yellow",
];

export function requireForce(force: boolean | undefined, what: string): void {
  if (!force) {
    throw new CLIError({
      code: "force_required",
      message: `${what} requires --force`,
      hint: `Re-run with --force after verifying the target scope`,
      exitCode: ExitCode.Usage,
    });
  }
}

export function intArg(value: string, name: string): number {
  const n = Number(value);
  if (!/^-?\d+$/.test(value) || !Number.isSafeInteger(n))
    throw new CLIError({
      code: "invalid_integer",
      message: `${name} must be an integer`,
      exitCode: ExitCode.Usage,
    });
  return n;
}

export const collectionAliases = new Map([
  ["all", 0],
  ["inbox", -1],
  ["unsorted", -1],
  ["deleted", -99],
  ["trash", -99],
]);

export function collectionArg(value: string, name = "--collection") {
  return collectionAliases.get(value.toLowerCase()) ?? intArg(value, name);
}

export function bulkBookmarkTarget(collection: string, ids: string, action: "delete" | "update") {
  const collectionId = collectionArg(collection);
  if (collectionId === 0)
    throw new CLIError({
      code: "invalid_collection",
      message: `bulk-${action} cannot target collection 0`,
      hint: "Use a concrete collection id, -1, or -99",
      exitCode: ExitCode.Usage,
    });
  return {
    collectionId,
    ids: ids.split(",").map((id) => intArg(id.trim(), "--ids")),
  };
}

export function validateLimit(value: unknown): number {
  const n = Number(value ?? 50);
  if (!Number.isInteger(n) || n < 1 || n > 50) {
    throw new CLIError({
      code: "invalid_limit",
      message: "--limit must be an integer from 1 to 50",
      hint: "Use: raindrop bookmark list --limit 50",
      exitCode: ExitCode.Usage,
    });
  }
  return n;
}

export function validateEnum(value: string, valid: string[], label: string, usage: string): string {
  if (!valid.includes(value)) {
    throw new CLIError({
      code: `invalid_${label}`,
      message: `Invalid ${label}: ${value}`,
      validValues: valid,
      usage,
      exitCode: ExitCode.Usage,
    });
  }
  return value;
}

export async function assertRegularFile(path: string): Promise<void> {
  const s = await stat(path).catch(() => undefined);
  if (!s || !s.isFile())
    throw new CLIError({
      code: "invalid_file",
      message: `File does not exist or is not a regular file: ${path}`,
      exitCode: ExitCode.Usage,
    });
}

export function safeProfileName(name: string): string {
  if (!/^[A-Za-z0-9._-]+$/.test(name)) {
    throw new CLIError({
      code: "invalid_profile",
      message: "Profile names must use only letters, numbers, dot, underscore, and dash",
      exitCode: ExitCode.Usage,
    });
  }
  // Block names that would alias Object.prototype keys when used as a
  // record key on the credentials map. "constructor" / "hasOwnProperty" /
  // "toString" etc. would otherwise read from the prototype chain.
  if (name === "__proto__" || name === "prototype" || name === "constructor") {
    throw new CLIError({
      code: "invalid_profile",
      message: `Reserved profile name: ${name}`,
      exitCode: ExitCode.Usage,
    });
  }
  return name;
}

const validConfigKeys = new Set([
  "output",
  "default_collection",
  "default_limit",
  "active_profile",
  "base_url",
  "auth_url",
  "token_url",
  "max_retries",
]);

export function validateConfigKey(key: string): void {
  if (!validConfigKeys.has(key)) {
    throw new CLIError({
      code: "invalid_config_key",
      message: `Unknown config key: ${key}`,
      validValues: [...validConfigKeys],
      hint: "Run: raindrop config list to see all valid keys",
      exitCode: ExitCode.Usage,
    });
  }
}
