import { CommanderError, type Command, type Option } from "commander";
import { commandSpecs } from "../generated/command-specs.js";
import { resolveRuntime } from "./config.js";
import { CLIError, ExitCode } from "./errors.js";
import { writeOutput } from "./output.js";
import {
  backupFormats,
  bookmarkSorts,
  bookmarkTypes,
  bulkBookmarkTarget,
  collectionArg,
  collectionViews,
  exportFormats,
  highlightColors,
  intArg,
  safeProfileName,
  sharingRoles,
} from "./validators.js";

const specs = new Map(commandSpecs.map((spec) => [spec.name, spec]));

export function commandId(command: Command): string {
  const names: string[] = [];
  for (let cmd = command; cmd.parent; cmd = cmd.parent) names.unshift(cmd.name());
  return names.join(".");
}

export function* walkCommands(program: Command): Generator<Command> {
  yield program;
  for (const child of program.commands) yield* walkCommands(child);
}

export function commandPaths(cmd: Command): string[] {
  if (!cmd.parent) return [""];
  return commandPaths(cmd.parent).flatMap((prefix) =>
    [cmd.name(), ...cmd.aliases()].map((name) => (prefix ? `${prefix}.${name}` : name)),
  );
}

export function commandAliases(program: Command) {
  const aliases = new Map<string, string>();
  for (const cmd of walkCommands(program)) {
    const id = commandId(cmd);
    for (const alias of commandPaths(cmd)) if (alias !== id) aliases.set(alias, id);
  }
  return aliases;
}

const descriptions = new Map(
  Object.entries({
    "absolute-url": "use a full HTTPS URL; other origins require --no-auth",
    "allow-duplicate": "create even if the URL already exists",
    "allow-private-webhook": "allow a trusted private network destination",
    "client-id": "OAuth application ID",
    "client-secret": "OAuth application secret",
    collection: "collection ID or name: all (0), inbox (-1, Unsorted), deleted (-99, Trash)",
    command: "filter by command ID, e.g. bookmark.add",
    data: "JSON object, @file, or - for stdin",
    "default-collection": "collection ID to use by default",
    deliver: "destination: stdout, file:<path> or webhook:<url>",
    "dry-run": "preview without applying changes; no --force needed",
    email: "invite this email address (repeatable)",
    endpoint: "send feedback to this webhook URL",
    file: "path to a regular input file",
    "fix-permissions": "restrict credential file access to the owner",
    force: "confirm this destructive action",
    ids: "comma-separated bookmark IDs",
    "if-version": "require a matching lastUpdate value",
    important: "mark the bookmark as important",
    limit: "items per page (1–50; configured limit or 50 by default)",
    "manual-code": "exchange an OAuth authorization code",
    "no-auth": "do not load or send credentials",
    "no-browser": "do not launch a browser for OAuth",
    note: "highlight note",
    output: "write to this file (use --force to replace it)",
    page: "zero-based starting page",
    parent: "parent collection ID",
    parse: "ask Raindrop to parse the URL",
    public: "make public (true or false)",
    query: "add a key=value parameter (repeatable)",
    "redirect-uri": "registered OAuth redirect URI",
    search: "Raindrop search expression",
    tag: "bookmark tag (repeatable)",
    "tags-sort": "tag sort order",
    text: "highlight text",
    title: "set the title",
    to: "destination collection ID",
    token: "access token (prefer --token-stdin)",
    "token-stdin": "read the access token from stdin",
    url: "bookmark URL to analyze",
    wait: "poll until a new backup is available",
  }),
);

function choices(id: string, field: string) {
  switch (field) {
    case "type":
      return id === "bookmark.list" || id === "bookmark.search" ? bookmarkTypes : undefined;
    case "sort":
      return id === "collection.reorder" ? ["title", "-title", "count", "-count"] : bookmarkSorts;
    case "color":
      return highlightColors;
    case "view":
      return collectionViews;
    case "role":
      return sharingRoles;
    case "variant":
      return ["cache", "cover"];
    case "format":
      return id === "backup.download" ? backupFormats : exportFormats;
    case "method":
      return ["GET", "POST", "PUT", "DELETE"];
    case "shell":
      return ["bash", "zsh", "fish", "powershell"];
    case "output":
      return id === "profile.save" ? ["json", "human"] : undefined;
    default:
      return undefined;
  }
}

const confirmed = new Set([
  "auth.logout",
  "profile.delete",
  "feedback.clear",
  "bookmark.delete",
  "bookmark.bulk-delete",
  "bookmark.bulk-create",
  "bookmark.bulk-update",
  "jobs.prune",
  "collection.merge",
  "tag.merge",
  "collection.delete",
  "collection.delete-many",
  "collection.clean-empty",
  "collection.empty-trash",
  "collection.sharing.remove",
  "collection.sharing.leave",
  "tag.delete",
  "highlight.delete",
  "library.apply",
]);

const reads = new Set([
  "agent-context",
  "update",
  "completion",
  "auth.status",
  "config.list",
  "config.path",
  "config.get",
  "profile.list",
  "profile.get",
  "user.get",
  "user.public",
  "user.stats",
  "collection.list",
  "collection.children",
  "collection.tree",
  "collection.get",
  "collection.cover.search",
  "collection.cover.featured",
  "collection.sharing.list",
  "bookmark.list",
  "bookmark.search",
  "bookmark.content",
  "mcp.tools",
  "library.misplaced",
  "library.mistagged",
  "bookmark.get",
  "bookmark.suggest",
  "library.check",
  "library.broken",
  "library.duplicates",
  "library.organize",
  "tag.list",
  "filter.get",
  "highlight.list",
  "import.parse-url",
  "import.parse-file",
  "import.exists",
  "backup.list",
  "jobs.list",
  "jobs.get",
  "feedback.list",
]);

function describeOption(id: string, option: Option): string {
  const name = option.name();
  if (id === "library.organize" && ["collection", "limit", "dry-run"].includes(name))
    return option.description;
  if (id === "import.bookmarks" && ["file", "dry-run"].includes(name)) return option.description;
  if ((id === "library.misplaced" || id === "library.mistagged") && name === "limit")
    return option.description;
  if (id === "collection.update" && name === "parent") return option.description;
  if (id === "bookmark.bulk-update" && name === "tag") return "append a tag (repeatable)";
  if (id === "bookmark.update" && name === "tag")
    return "replace tags with the supplied values (repeatable)";
  if (
    ["import.bookmarks", "bookmark.bulk-update", "bookmark.bulk-delete"].includes(id) &&
    name === "collection"
  )
    return id === "import.bookmarks"
      ? "destination collection ID or inbox"
      : "source collection ID, inbox or deleted (not all)";
  if (name === "note" && id.startsWith("bookmark.")) return "bookmark note";
  if (name === "force" && id === "feedback.send") return "clear feedback after successful delivery";
  if (name === "force" && id === "api.request") return "confirm a DELETE request";
  if (name === "force" && !confirmed.has(id)) return "overwrite an existing file";
  if (name === "token" && id === "collection.sharing.join") return "invitation token";
  if (name === "all")
    return id.startsWith("collection.")
      ? "apply to every collection"
      : option.description || "fetch all remaining pages";
  const values = choices(id, name);
  if (values) return `choose ${name}: ${values.join(", ")}`;
  return descriptions.get(name) ?? option.description;
}

function showSchema(cmd: Command) {
  const opts = cmd.optsWithGlobals();
  if (!opts.requestSchema && !opts.responseSchema) return;
  if (opts.requestSchema && opts.responseSchema)
    throw new CLIError({
      code: "conflicting_options",
      message: "Choose one schema at a time",
      exitCode: ExitCode.Usage,
    });
  writeOutput(
    schemaFor(cmd, opts.requestSchema ? "request" : "response"),
    undefined,
    "json",
    opts.compact,
  );
  throw new CommanderError(0, "schema", "Schema displayed");
}

function validatePreview(id: string, cmd: Command) {
  const opts = cmd.optsWithGlobals();
  switch (id) {
    case "bookmark.bulk-delete":
      bulkBookmarkTarget(opts.collection, opts.ids, "delete");
      break;
    case "bookmark.delete":
    case "collection.delete":
    case "collection.delete-many":
    case "collection.sharing.leave":
    case "collection.sharing.remove":
      for (const arg of cmd.processedArgs.flat()) intArg(arg, "id");
      break;
    case "collection.merge":
      intArg(opts.to, "--to");
      for (const arg of cmd.processedArgs.flat()) intArg(arg, "id");
      break;
    case "profile.delete":
      safeProfileName(cmd.processedArgs[0]);
      break;
    case "tag.delete":
    case "tag.merge":
      if (opts.collection !== undefined) collectionArg(opts.collection);
      break;
  }
}

export function configureCommands(program: Command) {
  for (const cmd of walkCommands(program)) {
    const id = commandId(cmd);
    const spec = specs.get(id);
    if (!spec) continue;
    cmd.description(spec.summary);
    cmd.addHelpText("after", `\nExamples:\n  ${spec.examples.join("\n  ")}`);
    // Commander checks mandatory inputs before preAction. Schema inspection
    // never needs those values, and must not invoke the action.
    cmd.exitOverride((error) => {
      if (
        error.code === "commander.missingArgument" ||
        error.code === "commander.missingMandatoryOptionValue"
      )
        showSchema(cmd);
      throw error;
    });
    if (confirmed.has(id) && !cmd.options.some((opt) => opt.long === "--dry-run")) {
      cmd.option("--dry-run").hook("preAction", async (_, action) => {
        const opts = action.optsWithGlobals();
        if (!opts.dryRun) return;
        validatePreview(id, action);
        const runtime = await resolveRuntime(opts);
        const target = {
          profile: id === "profile.delete" ? action.processedArgs[0] : runtime.profile,
          args: action.processedArgs,
          collection: opts.collection ?? (id === "tag.delete" ? "0" : undefined),
          ids: opts.ids,
          to: opts.to,
        };
        writeOutput(
          { result: true, dry_run: true, command: id, target },
          `Dry run: ${id} ${JSON.stringify(target)}`,
          runtime.output,
          opts.compact,
        );
        throw new CommanderError(0, "preview", "Preview displayed");
      });
    }
    for (const option of cmd.options) option.description = describeOption(id, option);
    for (const arg of cmd.registeredArguments) {
      const values = choices(id, arg.name());
      if (values) arg.description = values.join(", ");
    }
  }
  program.hook("preAction", (_, cmd) => showSchema(cmd));
}

export function parserError(error: CommanderError): CLIError {
  const codes = new Map([
    ["commander.unknownCommand", "unknown_command"],
    ["commander.unknownOption", "unknown_option"],
    ["commander.missingArgument", "missing_argument"],
    ["commander.missingMandatoryOptionValue", "missing_option"],
    ["commander.optionMissingArgument", "missing_option_value"],
    ["commander.excessArguments", "excess_arguments"],
    ["commander.help", "missing_command"],
  ]);
  const [message, hint] = error.message.replace(/^error: /, "").split("\n");
  return new CLIError({
    code: codes.get(error.code) ?? "invalid_usage",
    message:
      error.code === "commander.help"
        ? "A command is required"
        : (message ?? "Invalid arguments").replace(/(--[\w-]+)=.*$/, "$1'"),
    hint: hint ?? "Use raindrop --help or raindrop <command> --help",
    exitCode: ExitCode.Usage,
  });
}

export function agentCommands(program: Command) {
  const entries = [];
  for (const cmd of walkCommands(program)) {
    const id = commandId(cmd);
    const spec = specs.get(id);
    if (!spec) continue;
    const flags = cmd.options.map((o) => o.long);
    entries.push([
      id,
      {
        summary: spec.summary,
        examples: spec.examples,
        arguments: cmd.registeredArguments.map((a) => ({
          name: a.name(),
          required: a.required,
          variadic: a.variadic,
        })),
        flags,
        required_flags: cmd.options.filter((o) => o.mandatory).map((o) => o.long),
        safety: {
          mutates: !reads.has(id),
          dry_run: flags.includes("--dry-run"),
          requires_force: confirmed.has(id),
          ...(id === "api.request" ? { force_for: ["DELETE"] } : {}),
        },
      },
    ]);
  }
  return Object.fromEntries(entries);
}

function requestSchema(command: Command, id: string) {
  const required: string[] = [];
  const properties = new Map<string, unknown>();
  for (const arg of command.registeredArguments) {
    const name = arg.name();
    if (arg.required) required.push(name);
    const item = { type: "string", enum: choices(id, name) };
    properties.set(name, arg.variadic ? { type: "array", items: item, minItems: 1 } : item);
  }
  for (const opt of command.options) {
    const name = opt.name();
    if (opt.mandatory) required.push(name);
    const repeatable = ["tag", "email", "query"].includes(name);
    const type = repeatable ? "array" : opt.required || opt.optional ? "string" : "boolean";
    properties.set(name, {
      type,
      description: opt.description,
      default: opt.defaultValue,
      enum: choices(id, name),
      ...(repeatable ? { items: { type: "string" } } : {}),
    });
  }
  return {
    type: "object",
    properties: Object.fromEntries(properties),
    required,
    additionalProperties: false,
  };
}

function responseSchema(id: string) {
  if (id === "completion") return { type: "string" };
  const item = { type: "object", additionalProperties: true };
  const items = { type: "array", items: item };
  const result = { type: "boolean" };
  const integer = { type: "integer" };
  const paged = [
    "bookmark.list",
    "bookmark.search",
    "highlight.list",
    "library.broken",
    "library.duplicates",
  ].includes(id);
  if (paged)
    return {
      type: "object",
      properties: {
        result,
        items,
        page: integer,
        perpage: integer,
        count: integer,
        next_page: integer,
        truncated: result,
      },
      required: ["items", "page", "perpage", "count", "truncated"],
      additionalProperties: true,
    };
  if (id === "agent-context")
    return {
      type: "object",
      properties: { commands: item, cli: { const: "raindrop" }, version: { type: "string" } },
      required: ["commands", "cli", "version"],
    };
  if (id === "api.request")
    return { description: "Unmodified API response, dependent on the requested route" };
  const properties = new Map<string, unknown>([["result", result]]);
  const string = { type: "string" };
  if (id === "profile.list") properties.set("profiles", { type: "array", items: string });
  else if (id === "config.list") properties.set("values", item);
  else if (id === "config.path") {
    properties.set("path", string);
    properties.set("credentials_path", string);
    properties.set("profiles_path", string);
  } else if (id.startsWith("config.")) {
    properties.set("key", string);
    if (id !== "config.unset") properties.set("value", {});
  } else if (id === "profile.use") properties.set("active_profile", string);
  else if (id.startsWith("profile.")) {
    properties.set("name", string);
    if (id !== "profile.delete") properties.set("profile", item);
  } else if (id === "collection.tree") {
    for (const key of ["roots", "children", "user"]) properties.set(key, item);
  } else if (id === "jobs.get") {
    properties.set("item", { type: ["object", "null"] });
    properties.set("job_id", string);
  } else if (id === "jobs.prune") {
    properties.set("pruned", integer);
    properties.set("older_than", string);
  } else if (id === "feedback") properties.set("entry", item);
  else if (id === "feedback.send") properties.set("sent", integer);
  else if (id === "update") properties.set("command", string);
  else if (id === "library.check") properties.set("counts", item);
  else if (id === "bookmark.content") properties.set("content", {});
  else if (id === "mcp.tools") properties.set("tools", items);
  else if (id === "library.misplaced" || id === "library.mistagged") properties.set("findings", {});
  else if (id === "library.organize" || id === "library.apply") {
    properties.set("target", item);
    properties.set("items", items);
    properties.set("dry_run", result);
    if (id === "library.apply") properties.set("applied", { type: "array", items: integer });
  } else if (id === "import.bookmarks") {
    properties.set("items", items);
    properties.set("skipped", items);
    properties.set("planned", integer);
    properties.set("created", integer);
  } else if (id.endsWith(".list") || id.endsWith(".children")) properties.set("items", items);
  else if (id === "user.get") properties.set("user", item);
  else if (id === "doctor") properties.set("checks", items);
  else if (id === "backup.generate") properties.set("job_id", { type: "string" });
  else if (id.endsWith(".download") || id === "export.bookmarks")
    properties.set("delivered_to", { type: "string" });
  else if (id.startsWith("auth.")) {
    properties.set("profile", string);
    if (id === "auth.status") {
      properties.set("authenticated", result);
      properties.set("source", string);
    }
  } else properties.set("item", item);
  return { type: "object", properties: Object.fromEntries(properties), additionalProperties: true };
}

export function schemaFor(command: Command, kind: "request" | "response") {
  const id = commandId(command);
  return {
    result: true,
    schema_version: "1",
    command: id,
    kind,
    schema: {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      title: `${id} ${kind}`,
      description: command.description(),
      ...(kind === "request" ? requestSchema(command, id) : responseSchema(id)),
    },
  };
}
