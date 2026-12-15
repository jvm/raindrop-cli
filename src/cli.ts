#!/usr/bin/env node
import { Command, CommanderError } from "commander";
import { requestTimeout } from "./core/duration.js";
import { secureUrl } from "./core/transport.js";
import { configureCommands, agentCommands, commandAliases, parserError } from "./core/interface.js";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { mkdir, realpathSync } from "./core/safe-io.js";
import { version } from "./core/version.js";
import { resolveToken } from "./core/auth.js";
import {
  readConfig,
  readProfiles,
  resolveRuntime,
  setConfigPathOverride,
  activeConfigPath,
  assertPrivateFile,
  fixPrivateFilePermissions,
} from "./core/config.js";
import { credentialsPath, jobsPath } from "./core/paths.js";
import { CLIError, ExitCode } from "./core/errors.js";
import { setColorEnabled } from "./core/output.js";
import { reportInstallTelemetry } from "./core/telemetry.js";
import {
  backupFormats,
  bookmarkSorts,
  collectionAliases,
  collectionViews,
  exportFormats,
  highlightColors,
  sharingRoles,
} from "./core/validators.js";
import { registerAuth } from "./commands/auth.js";
import { registerConfig, registerProfile } from "./commands/config.js";
import { registerFeedback } from "./commands/feedback.js";
import { registerUser } from "./commands/user.js";
import { registerCollections } from "./commands/collection.js";
import { registerBookmarks } from "./commands/bookmark.js";
import { registerLibrary } from "./commands/library.js";
import { registerMcp } from "./commands/mcp.js";
import { registerTags, registerFilter } from "./commands/tag.js";
import { registerHighlights } from "./commands/highlight.js";
import { registerImport, registerExport } from "./commands/transfer.js";
import { registerBackups, registerJobs } from "./commands/backup.js";
import { registerApi } from "./commands/api.js";
import { registerCompletion } from "./commands/completion.js";
import { rootOptions, render, withErrors } from "./commands/shared.js";

export function buildProgram(): Command {
  const program = new Command();
  program
    .exitOverride()
    .configureOutput({ writeErr: () => {} })
    .configureHelp({ showGlobalOptions: true });
  program.name("raindrop").description("Agent-friendly CLI for Raindrop.io").version(version);
  program
    .option("--json", "force JSON output")
    .option("--compact", "emit JSON without indentation")
    .option("--request-timeout <duration>", "HTTP timeout per attempt (e.g. 10s)", "30s")
    .option("--human", "human output")
    .option("--debug", "request diagnostics to stderr")
    .option("--no-color", "suppress ANSI/color")
    .option("--config <path>", "read configuration from this TOML file")
    .option("--profile <name>", "select a saved profile")
    .option("--base-url <url>", "set the trusted API base URL")
    .option("--request-schema", "print request JSON schema for the command")
    .option("--response-schema", "print response JSON schema for the command");
  program.hook("preAction", (_thisCommand, actionCommand) => {
    const opts = actionCommand.optsWithGlobals();
    if (opts.human && (opts.json || opts.compact || opts.ndjson))
      throw new CLIError({
        code: "conflicting_options",
        message: "Choose either --human or a JSON output mode",
        exitCode: ExitCode.Usage,
      });
    if (opts.color === false) setColorEnabled(false);
    setConfigPathOverride(
      typeof opts.config === "string" && opts.config.length > 0 ? opts.config : undefined,
    );
    requestTimeout(opts);
  });

  program
    .command("update")
    .description("Print update instructions")
    .action(
      withErrors(async (_opts, cmd) =>
        render(
          { result: true, command: "pnpm add -g @mocito/raindrop-cli@latest" },
          "pnpm add -g @mocito/raindrop-cli@latest",
          rootOptions(cmd),
        ),
      ),
    );

  program
    .command("agent-context")
    .description("Print machine-readable CLI context")
    .option("--command <name>")
    .action(
      withErrors(async (opts, cmd) => {
        const profiles = await readProfiles();
        const commands = agentCommands(program);
        const aliases = commandAliases(program);
        const canonical = aliases.get(opts.command) ?? opts.command;
        if (canonical && !Object.hasOwn(commands, canonical))
          throw new CLIError({
            code: "unknown_command",
            message: `Unknown agent-context command: ${opts.command}`,
            exitCode: ExitCode.Usage,
          });
        const selected = canonical ? { [canonical]: Reflect.get(commands, canonical) } : commands;
        await render(
          {
            schema_version: "1",
            cli: "raindrop",
            version,
            output_contract: { stdout: "json", stderr: "structured_error" },
            commands: selected,
            command_aliases: Object.fromEntries(
              [...aliases].filter(([, id]) => !canonical || canonical === id),
            ),
            global_flags: program.options.map((option) => option.long),
            valid_values: {
              bookmark_sort: bookmarkSorts,
              collection_view: collectionViews,
              export_format: exportFormats,
              backup_format: backupFormats,
              highlight_color: highlightColors,
              sharing_role: sharingRoles,
              delivery_sink: ["stdout", "file:<path>", "webhook:<url>"],
              system_collection_aliases: Object.fromEntries(collectionAliases),
              system_collections: {
                "0": "All bookmarks (excluding Trash)",
                "-1": "Unsorted",
                "-99": "Trash",
              },
            },
            available_profiles: Object.keys(profiles.profiles),
            capabilities: [
              "json",
              "compact",
              "ndjson",
              "fields",
              "pagination",
              "schemas",
              "human",
              "dry_run",
              "delivery",
              "feedback",
              "mcp_read_only",
            ],
          },
          undefined,
          rootOptions(cmd),
        );
      }),
    );

  program
    .command("doctor")
    .description("Run structured diagnostics")
    .option("--fix-permissions")
    .action(
      withErrors(async (opts, cmd) => {
        const checks: any[] = [];

        try {
          await readConfig();
          checks.push({ name: "config_parseable", ok: true });
        } catch (e: any) {
          checks.push({ name: "config_parseable", ok: false, hint: e.message });
        }

        checks.push({
          name: "config_path",
          ok: true,
          path: activeConfigPath(),
        });

        checks.push({
          name: "credentials_path",
          ok: true,
          path: credentialsPath(),
        });

        try {
          await assertPrivateFile(credentialsPath());
          checks.push({ name: "credentials_permissions", ok: true });
        } catch (e: any) {
          if (opts.fixPermissions) {
            await fixPrivateFilePermissions(credentialsPath());
            checks.push({
              name: "credentials_permissions",
              ok: true,
              fixed: true,
            });
          } else {
            checks.push({
              name: "credentials_permissions",
              ok: false,
              hint: e.hint ?? `Run: chmod 600 ${credentialsPath()} or use --fix-permissions`,
            });
          }
        }

        const optsWithGlobals = rootOptions(cmd);
        const runtime = await resolveRuntime(optsWithGlobals);
        let token: string | undefined;
        try {
          const resolved = await resolveToken(optsWithGlobals.profile);
          token = resolved.token;
          checks.push({
            name: "auth_token",
            ok: true,
            source: resolved.source,
          });
        } catch {
          checks.push({
            name: "auth_token",
            ok: false,
            hint: "Run raindrop auth login --token-stdin",
          });
        }

        if (token) {
          try {
            const resp = await fetch(secureUrl(`${runtime.base_url}/user`), {
              redirect: "error",
              signal: AbortSignal.timeout(requestTimeout(rootOptions(cmd))),
              headers: { Authorization: `Bearer ${token}` },
            });
            checks.push({ name: "api_connectivity", ok: true });
            if (resp.ok) {
              await resp.body?.cancel();
              checks.push({
                name: "auth_user",
                ok: true,
              });
            } else {
              checks.push({
                name: "auth_user",
                ok: false,
                status: resp.status,
              });
            }
          } catch {
            checks.push({
              name: "api_connectivity",
              ok: false,
              hint: "Cannot connect to the configured API",
            });
            checks.push({
              name: "auth_user",
              ok: false,
              hint: "Cannot reach Raindrop API",
            });
          }
        } else {
          checks.push({
            name: "auth_user",
            ok: false,
            hint: "No auth token configured",
          });
          checks.push({
            name: "api_connectivity",
            ok: true,
            skipped_auth: true,
          });
        }

        try {
          const { access, constants } = await import("node:fs/promises");
          const stateDir = dirname(jobsPath());
          await mkdir(stateDir, { recursive: true, mode: 0o700 });
          await access(stateDir, constants.W_OK);
          checks.push({ name: "state_dir_writable", ok: true, path: stateDir });
        } catch (e: any) {
          checks.push({
            name: "state_dir_writable",
            ok: false,
            hint: e.message,
          });
        }

        const allOk = checks.every((c) => c.ok);
        const failedAuth =
          !allOk && checks.filter((c) => !c.ok).every((c) => c.name.startsWith("auth"));

        if (failedAuth && !allOk) process.exitCode = ExitCode.Auth;
        else if (!allOk) process.exitCode = ExitCode.Failure;

        await render(
          { result: allOk, checks },
          allOk
            ? "All checks passed"
            : `Failed: ${checks
                .filter((c) => !c.ok)
                .map((c) => c.name)
                .join(", ")}`,
          rootOptions(cmd),
        );
      }),
    );

  registerAuth(program);
  registerConfig(program);
  registerProfile(program);
  registerFeedback(program);
  registerUser(program);
  registerCollections(program);
  const bookmarks = registerBookmarks(program);
  const library = registerLibrary(program);
  registerMcp(program, bookmarks, library);
  registerTags(program);
  registerFilter(program);
  registerHighlights(program);
  registerImport(program);
  registerExport(program);
  registerBackups(program);
  registerJobs(program);
  registerApi(program);
  registerCompletion(program);
  configureCommands(program);
  return program;
}

function isMainModule(): boolean {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1]);
  } catch {
    return false;
  }
}

if (isMainModule()) {
  if (
    !process.argv.some((arg) =>
      [
        "--help",
        "-h",
        "--version",
        "-V",
        "--request-schema",
        "--response-schema",
        "--dry-run",
        "agent-context",
        "completion",
      ].includes(arg),
    )
  )
    void reportInstallTelemetry(version);
  await withErrors(async () => {
    try {
      await buildProgram().parseAsync(process.argv);
    } catch (error) {
      if (!(error instanceof CommanderError)) throw error;
      if (error.exitCode !== 0) throw parserError(error);
    }
  })();
}
