import { createHash } from "node:crypto";
import { checkSize } from "./body.js";
import { once } from "node:events";
import type { Command, OptionValues } from "commander";
import { ApiClient, type ApiOptions } from "./client.js";
import { resolveRuntime } from "./config.js";
import { CLIError, ExitCode } from "./errors.js";
import { table, writeOutput } from "./output.js";
import { intArg, validateLimit } from "./validators.js";

type Row = Record<string, unknown>;

export function pageOptions(command: Command) {
  return command
    .option("--collection <id>")
    .option("--page <n>", "zero-based starting page", "0")
    .option("--limit <n>", "items per page, defaults to configured limit or 50")
    .option("--all", "fetch up to 1000 pages (64 MiB total); use --page to resume")
    .option("--fields <names>", "select comma-separated item fields, e.g. _id,title")
    .option("--ndjson", "stream one JSON object per line, without the page envelope");
}

function parseFields(value: string | undefined) {
  if (value === undefined) return;
  const fields = value.split(",").map((key) => key.trim());
  if (fields.some((key) => !key || !/^[\w$-]+$/.test(key)))
    throw new CLIError({
      code: "invalid_fields",
      message: "Use comma-separated field names",
      exitCode: ExitCode.Usage,
    });
  return [...new Set(fields)];
}

export async function renderPages(
  opts: OptionValues,
  request:
    | Pick<ApiOptions, "path" | "query" | "operationName">
    | ((page: number, perpage: number) => Promise<Row>),
  columns: string[],
) {
  const runtime = await resolveRuntime(opts);
  const start = intArg(opts.page, "--page");
  if (start < 0 || !Number.isSafeInteger(start))
    throw new CLIError({
      code: "invalid_page",
      message: "--page must be a non-negative integer",
      exitCode: ExitCode.Usage,
    });
  const fields = parseFields(opts.fields);
  const perpage = validateLimit(opts.limit ?? runtime.default_limit);
  const client = new ApiClient(opts);
  const items: Row[] = [];
  let first: Row | undefined;
  let count: number | undefined;
  let next: number | undefined;
  let previousPage: string | undefined;
  let bytes = 0;
  for (let page = start; ; page++) {
    if (!Number.isSafeInteger(page) || page - start >= 1000)
      throw new CLIError({
        code: "page_limit",
        message: "Page limit reached",
        hint: `Resume with --page ${page}`,
      });
    const response =
      typeof request === "function"
        ? await request(page, perpage)
        : ((await client.request({
            ...request,
            method: "GET",
            query: { ...request.query, page, perpage },
          })) as Row);
    bytes += Buffer.byteLength(JSON.stringify(response) ?? "");
    checkSize(bytes, 64 * 1024 * 1024);
    first ??= response;
    const rows = response?.items ?? response?.raindrops ?? response?.highlights;
    if (
      !Array.isArray(rows) ||
      rows.some((item) => !item || typeof item !== "object" || Array.isArray(item))
    )
      throw new CLIError({
        code: "invalid_page_response",
        message: "Expected an array of items from the API",
      });
    if (response.count != null && Number.isSafeInteger(Number(response.count)))
      count = Number(response.count);
    // Do not loop forever if the endpoint ignores the page parameter.
    if (opts.all && rows.length) {
      const signature = createHash("sha256")
        .update(JSON.stringify(rows.map((item) => item._id ?? item.id ?? item)))
        .digest("hex");
      if (signature === previousPage)
        throw new CLIError({ code: "repeated_page", message: `API repeated page ${page - 1}` });
      previousPage = signature;
    }
    for (const row of rows) {
      const item: Row = fields
        ? Object.fromEntries(
            fields
              .filter((key) => Object.hasOwn(row, key))
              .map((key) => [key, Reflect.get(row, key)]),
          )
        : row;
      if (!opts.ndjson) items.push(item);
      else if (!process.stdout.write(`${JSON.stringify(item)}\n`))
        await once(process.stdout, "drain");
    }
    const more =
      count === undefined ? rows.length >= perpage : page * perpage + rows.length < count;
    if (!rows.length || !more) break;
    if (!opts.all) {
      next = page + 1;
      break;
    }
  }
  if (opts.ndjson) return;
  const envelope: Row = {
    ...first,
    items,
    page: start,
    perpage,
    count: count ?? items.length,
    truncated: next !== undefined,
    next_page: next,
    hint: next === undefined ? undefined : `add --page=${next} to fetch the next page`,
  };
  // Keep alternate API keys consistent without leaking unprojected items.
  if (Array.isArray(first.raindrops)) envelope.raindrops = items;
  if (Array.isArray(first.highlights)) envelope.highlights = items;
  writeOutput(
    envelope,
    runtime.output === "human" ? table(items, fields ?? columns) : undefined,
    runtime.output,
    opts.compact,
  );
}
