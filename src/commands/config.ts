import { Command } from "commander";
import {
  readConfig,
  writeConfig,
  readProfiles,
  writeProfiles,
  readCredentials,
  resolveRuntime,
  activeConfigPath,
} from "../core/config.js";
import { credentialsPath, profilesPath } from "../core/paths.js";
import { table, keyval } from "../core/output.js";
import {
  deleteProfileConfig,
  getProfile,
  getProfileConfig,
  setProfileConfig,
} from "../core/profiles-map.js";
import {
  collectionArg,
  requireForce,
  safeProfileName,
  validateConfigKey,
  validateEnum,
} from "../core/validators.js";
import { rootOptions, render, withErrors } from "./shared.js";

export function registerConfig(program: Command): void {
  const cfg = program.command("config").description("Manage config");
  cfg.command("path").action(
    withErrors(async (_opts, cmd) =>
      render(
        {
          result: true,
          path: activeConfigPath(),
          credentials_path: credentialsPath(),
          profiles_path: profilesPath(),
        },
        activeConfigPath(),
        rootOptions(cmd),
      ),
    ),
  );
  cfg.command("list").action(
    withErrors(async (_opts, cmd) => {
      const opts = rootOptions(cmd);
      const runtime = await resolveRuntime(opts);
      const file = await readConfig();
      const profiles = await readProfiles();
      const profileValues = getProfileConfig(profiles, runtime.profile) ?? {};
      const values = Object.fromEntries(
        Object.entries(runtime).map(([key, value]) => [
          key,
          { value, source: configSource(key, opts, profileValues, file) },
        ]),
      );
      await render(
        { result: true, values },
        Object.entries(values)
          .map(([k, v]: [string, any]) => `${k}: ${v.value} (${v.source})`)
          .join("\n"),
        rootOptions(cmd),
      );
    }),
  );
  cfg
    .command("get")
    .argument("<key>")
    .action(
      withErrors(async (key, _opts, cmd) => {
        validateConfigKey(key);
        const value = Reflect.get(await readConfig(), key) ?? null;
        await render({ result: true, key, value }, String(value ?? ""), rootOptions(cmd));
      }),
    );
  cfg
    .command("set")
    .argument("<key>")
    .argument("<value>")
    .action(
      withErrors(async (key, value, _opts, cmd) => {
        validateConfigKey(key);
        const c = await readConfig();
        const parsed =
          key === "default_collection" ? collectionArg(value, key) : coerceValue(value);
        Reflect.set(c, key, parsed);
        await writeConfig(c);
        await render({ result: true, key, value: parsed }, `${key}=${parsed}`, rootOptions(cmd));
      }),
    );
  cfg
    .command("unset")
    .argument("<key>")
    .action(
      withErrors(async (key, _opts, cmd) => {
        validateConfigKey(key);
        const c = await readConfig();
        Reflect.deleteProperty(c, key);
        await writeConfig(c);
        await render({ result: true, key }, `unset ${key}`, rootOptions(cmd));
      }),
    );
}

export function registerProfile(program: Command): void {
  const profile = program.command("profile").description("Manage profiles");
  profile.command("list").action(
    withErrors(async (_opts, cmd) => {
      const profiles = await readProfiles();
      await render(
        { result: true, profiles: Object.keys(profiles.profiles) },
        table(
          Object.keys(profiles.profiles).map((name) => ({ name })),
          ["name"],
        ),
        rootOptions(cmd),
      );
    }),
  );
  profile
    .command("get")
    .argument("<name>")
    .action(
      withErrors(async (name, _opts, cmd) => {
        safeProfileName(name);
        const profiles = await readProfiles();
        const creds = await readCredentials();
        await render(
          {
            result: true,
            name,
            profile: getProfileConfig(profiles, name) ?? {},
            auth: {
              configured: Boolean(getProfile(creds, name)?.access_token),
            },
          },
          keyval(getProfileConfig(profiles, name) ?? {}),
          rootOptions(cmd),
        );
      }),
    );
  profile
    .command("save")
    .argument("<name>")
    .option("--default-collection <id>")
    .option("--output <mode>")
    .action(
      withErrors(async (name, opts, cmd) => {
        safeProfileName(name);
        const profiles = await readProfiles();
        const existing = getProfileConfig(profiles, name) ?? {};
        const updated: typeof existing = { ...existing };
        if (opts.defaultCollection !== undefined)
          updated.default_collection = collectionArg(
            opts.defaultCollection,
            "--default-collection",
          );
        if (opts.output !== undefined)
          updated.output = validateEnum(
            opts.output,
            ["json", "human"],
            "output",
            "raindrop profile save work --output json",
          ) as "json" | "human";
        setProfileConfig(profiles, name, updated);
        await writeProfiles(profiles);
        await render({ result: true, name, profile: updated }, `saved ${name}`, rootOptions(cmd));
      }),
    );
  profile
    .command("use")
    .argument("<name>")
    .action(
      withErrors(async (name, _opts, cmd) => {
        safeProfileName(name);
        const cfg = await readConfig();
        cfg.active_profile = name;
        await writeConfig(cfg);
        await render({ result: true, active_profile: name }, `using ${name}`, rootOptions(cmd));
      }),
    );
  profile
    .command("delete")
    .argument("<name>")
    .option("--force")
    .action(
      withErrors(async (name, opts, cmd) => {
        requireForce(opts.force, "profile delete");
        const profiles = await readProfiles();
        deleteProfileConfig(profiles, name);
        await writeProfiles(profiles);
        await render(
          { result: true, name, credentials_removed: false, active_profile_changed: false },
          `Deleted defaults for ${name}; credentials and active selection unchanged`,
          rootOptions(cmd),
        );
      }),
    );
}

function configSource(
  key: string,
  flags: Record<string, unknown>,
  profile: Record<string, unknown>,
  file: Record<string, unknown>,
): string {
  if (
    (key === "output" && (flags.human || flags.json || flags.compact)) ||
    (key === "base_url" && flags.baseUrl) ||
    (key === "profile" && flags.profile)
  )
    return "flag";
  const envName = `RAINDROP_${key.toUpperCase()}`;
  if (
    Reflect.get(process.env, envName) ||
    (key === "profile" && process.env.RAINDROP_PROFILE) ||
    (key === "output" && process.env.RAINDROP_OUTPUT)
  )
    return "env";
  if (Object.hasOwn(profile, key)) return "profile";
  if (Object.hasOwn(file, key === "profile" ? "active_profile" : key)) return "file";
  return "default";
}

function coerceValue(value: string): any {
  if (value === "true") return true;
  if (value === "false") return false;
  if (/^-?\d+$/.test(value)) return Number(value);
  return value;
}
