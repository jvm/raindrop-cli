import type { Command } from "commander";
import type { Tool } from "@modelcontextprotocol/client";
import { CLIError, ExitCode } from "../core/errors.js";
import { withMcp } from "../core/mcp.js";
import { table } from "../core/output.js";
import { renderPages } from "../core/pages.js";
import { intArg, validateLimit } from "../core/validators.js";
import { resolveCollectionArg } from "./mutations.js";
import { collect, render, rootOptions, withErrors } from "./shared.js";

function invalid(message: string): never {
  throw new CLIError({
    code: "mcp_input",
    message,
    exitCode: ExitCode.Usage,
    hint: "Inspect supported inputs with raindrop mcp tools",
  });
}

// MCP publishes the tool names, but its argument schema is negotiated at runtime.
// Never silently drop a scope, downgrade to keyword search, or invoke a different tool.
class Inputs {
  private fields: Map<string, { type?: string; items?: { type?: string }; enum?: unknown[] }>;
  private args = new Map<string, unknown>();
  constructor(schema: Tool["inputSchema"]) {
    this.fields = new Map();
    for (const [key, field] of Object.entries(schema.properties ?? {})) {
      if (field && typeof field === "object" && !Array.isArray(field)) this.fields.set(key, field);
    }
  }
  find(...names: string[]) {
    return names.find((key) => this.fields.has(key));
  }
  set(key: string | undefined, value: string | number | boolean | string[]) {
    if (!key) invalid("The server does not advertise a compatible input for this option");
    const field = this.fields.get(key);
    const array = field?.type === "array";
    const type = array ? field?.items?.type : field?.type;
    const values = (Array.isArray(value) ? value : [value]).map((v) =>
      type === "string" ? String(v) : v,
    );
    if (!array && values.length !== 1)
      invalid("This server accepts only one value for this option");
    this.args.set(key, array ? values : values[0]);
  }
  collection(id: number) {
    this.set(
      this.find(
        "collection_id",
        "collectionId",
        "collection_ids",
        "collectionIds",
        "collection",
        "collections",
      ),
      id,
    );
  }
  semantic(query: string) {
    const key = this.find(
      "semantic_query",
      "semanticQuery",
      "semantic_search",
      "semanticSearch",
      "semantic",
    );
    if (key && this.fields.get(key)?.type !== "boolean") {
      this.set(key, query);
      return;
    }
    if (key) this.set(key, true);
    else {
      const mode = this.find("mode", "search_mode", "searchMode");
      if (!mode || !this.fields.get(mode)?.enum?.includes("semantic"))
        invalid("This tool does not advertise semantic search");
      this.set(mode, "semantic");
    }
    this.set(this.find("query", "search", "text", "search_query", "searchQuery"), query);
  }
  build() {
    return Object.fromEntries(this.args);
  }
}

export async function semanticSearch(query: string | undefined, cmd: Command) {
  if (!query?.trim()) invalid("--semantic requires a query");
  const opts = rootOptions(cmd);
  if (
    Object.keys(cmd.opts()).some(
      (key) =>
        !["semantic", "collection", "page", "limit", "all", "fields", "ndjson"].includes(key),
    )
  )
    invalid("REST filters and sorting cannot be combined with --semantic");
  const collection = await resolveCollectionArg(opts, cmd);
  await withMcp(opts, async (reader) => {
    await renderPages(
      opts,
      async (page, perpage) => {
        let paged = false;
        const data = await reader.read("find_bookmarks", (schema) => {
          const args = new Inputs(schema);
          args.semantic(query);
          if (collection !== 0) args.collection(collection);
          const limit = args.find("limit", "perpage", "per_page", "page_size", "pageSize");
          const position = args.find("offset", "page");
          paged = !!limit && !!position;
          if (limit || opts.limit !== undefined) args.set(limit, perpage);
          if (paged) args.set(position, position === "offset" ? page * perpage : page);
          else if (page || opts.all) invalid("The server does not support paged semantic search");
          return args.build();
        });
        const result = data as Record<string, unknown>;
        const rows = Array.isArray(data)
          ? data
          : (result?.items ?? result?.bookmarks ?? result?.raindrops ?? result?.results ?? [data]);
        if (!Array.isArray(rows))
          throw new CLIError({
            code: "mcp_response",
            message: "Expected a list of search results",
          });
        const items = rows.map((row) => (typeof row === "string" ? { text: row } : row));
        const count = paged ? (result?.count ?? result?.total) : items.length;
        return { result: true, items, count, source: "mcp" };
      },
      ["_id", "title", "link", "text"],
    );
  });
}

export function registerMcp(program: Command, bookmarks: Command, library: Command) {
  program
    .command("mcp")
    .description("Opt-in reads via Raindrop MCP")
    .command("tools")
    .action(
      withErrors(async (_opts, cmd) => {
        const opts = rootOptions(cmd);
        await withMcp(opts, async ({ tools }) =>
          render({ result: true, tools }, table(tools, ["name"]), opts),
        );
      }),
    );
  bookmarks
    .command("content")
    .argument("<id>")
    .action(
      withErrors(async (id, _opts, cmd) => {
        const opts = rootOptions(cmd);
        const bookmark = intArg(id, "id");
        if (bookmark <= 0) invalid("Expected a positive bookmark ID");
        await withMcp(opts, async (reader) => {
          const content = await reader.read("fetch_bookmark_content", (schema) => {
            const args = new Inputs(schema);
            args.set(
              args.find(
                "bookmark_id",
                "bookmarkId",
                "raindrop_id",
                "raindropId",
                "id",
                "bookmark_ids",
                "ids",
              ),
              bookmark,
            );
            return args.build();
          });
          await render(
            { result: true, content },
            typeof content === "string" ? content : JSON.stringify(content, null, 2),
            opts,
          );
        });
      }),
    );
  for (const name of ["misplaced", "mistagged"] as const) {
    const command = library
      .command(name)
      .option("--limit <n>", "maximum results, if supported (1–50)");
    if (name === "misplaced") command.option("--collection <id>", "limit to a collection");
    else command.option("--tag <name>", "check a tag (repeatable)", collect);
    command.action(
      withErrors(async (_opts, cmd) => {
        const opts = rootOptions(cmd);
        const collection = name === "misplaced" ? await resolveCollectionArg(opts, cmd) : 0;
        const limit = opts.limit !== undefined ? validateLimit(opts.limit) : undefined;
        await withMcp(opts, async (reader) => {
          const findings = await reader.read(`find_${name}_bookmarks`, (schema) => {
            const args = new Inputs(schema);
            if (collection !== 0) args.collection(collection);
            if (opts.tag) args.set(args.find("tags", "tag", "tag_names", "tagNames"), opts.tag);
            if (limit) args.set(args.find("limit", "perpage", "per_page", "page_size"), limit);
            return args.build();
          });
          await render(
            { result: true, findings },
            typeof findings === "string" ? findings : JSON.stringify(findings, null, 2),
            opts,
          );
        });
      }),
    );
  }
}
