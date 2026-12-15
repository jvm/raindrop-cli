import type { Command } from "commander";
import { parseData } from "../core/body.js";
import { CLIError, ExitCode } from "../core/errors.js";
import { table } from "../core/output.js";
import { assertRegularFile } from "../core/validators.js";
import { destination } from "./bookmark-fields.js";
import { existingBookmark } from "./existing.js";
import { client, fileForm, render, rootOptions, withErrors } from "./shared.js";

type Entry = {
  link: string;
  title?: string;
  tags?: string[];
  note?: string;
  excerpt?: string;
  created?: string;
};

function invalid(message: string): never {
  throw new CLIError({ code: "invalid_import", message, exitCode: ExitCode.Usage });
}

// The parser returns folders, bulk-create takes flat bookmarks. Never let a
// file set IDs, sharing settings or override the explicit destination.
function* entries(nodes: unknown, depth = 0): Generator<Entry> {
  if (depth > 32) invalid("Import exceeds 32 folder levels");
  if (!Array.isArray(nodes)) invalid("Expected an items array with bookmarks or folders");
  for (const node of nodes) {
    if (!node || typeof node !== "object") invalid("Invalid import entry");
    if ("folders" in node || "bookmarks" in node) {
      yield* entries(node.bookmarks ?? [], depth + 1);
      yield* entries(node.folders ?? [], depth + 1);
      continue;
    }
    const { link, title, tags, note, excerpt, created } = node;
    const url = typeof link === "string" ? URL.parse(link) : null;
    if (!url || !["http:", "https:"].includes(url.protocol) || url.username || url.password)
      invalid("Expected an HTTP(S) bookmark without embedded credentials");
    if (
      [title, note, excerpt, created].some((v) => v !== undefined && typeof v !== "string") ||
      (tags !== undefined && (!Array.isArray(tags) || tags.some((t) => typeof t !== "string")))
    )
      invalid("Invalid bookmark metadata");
    yield { link, title, tags, note, excerpt, created };
  }
}

export function registerBookmarkImport(group: Command) {
  group
    .command("bookmarks")
    .option("--file <html>", "upload an HTML file to Raindrop for parsing")
    .option("-d, --data <json>")
    .requiredOption("--collection <id>")
    .option("--dry-run", "upload HTML and check URLs remotely without saving bookmarks")
    .action(
      withErrors(async (opts, cmd) => {
        if (Boolean(opts.file) === Boolean(opts.data)) invalid("Choose --file or --data");
        const collection = destination(opts.collection);
        const api = client(cmd);
        let source: { items?: unknown };
        if (opts.file) {
          await assertRegularFile(opts.file);
          source = (await api.request({
            method: "POST",
            path: "/import/file",
            multipart: await fileForm(opts.file, "import"),
            operationName: "import.parseFile",
          })) as typeof source;
        } else source = await parseData(opts.data);
        const input = [];
        for (const entry of entries(source.items)) {
          if (input.length >= 10000) invalid("Import exceeds 10000 bookmarks");
          input.push(entry);
        }
        const seen = new Set<string>();
        const skipped = [];
        const items = [];
        for (const entry of input) {
          if (seen.has(entry.link)) {
            skipped.push({ link: entry.link, reason: "repeated" });
            continue;
          }
          seen.add(entry.link);
          if (await existingBookmark(api, entry.link))
            skipped.push({ link: entry.link, reason: "existing" });
          else items.push({ ...entry, collection });
        }
        const summary = { collection_id: collection.$id, skipped, planned: items.length };
        if (opts.dryRun)
          return render(
            { result: true, dry_run: true, ...summary, items },
            `Would import ${items.length} into ${collection.$id}; skip ${skipped.length}\n${table(items, ["title", "link"])}`,
            rootOptions(cmd),
          );
        const created: unknown[] = [];
        for (let offset = 0; offset < items.length; offset += 100) {
          const batch = items.slice(offset, offset + 100);
          try {
            const response = (await api.request({
              method: "POST",
              path: "/raindrops",
              body: { items: batch },
              operationName: "bookmark.bulkCreate",
            })) as { items?: unknown[]; result?: boolean };
            const saved = Array.isArray(response.items) ? response.items : [];
            created.push(...saved);
            if (response.result === false || saved.length !== batch.length)
              throw new CLIError({
                code: "incomplete_import",
                message: "API did not confirm every bookmark",
              });
          } catch (error) {
            if (!created.length && error instanceof CLIError && error.code !== "incomplete_import")
              throw error;
            throw new CLIError({
              code: "partial_import",
              message: "Import stopped; check saved items before retrying",
              details: {
                confirmed: created.length,
                planned: items.length,
                cause: error instanceof CLIError ? error.code : "request_failed",
              },
              exitCode: ExitCode.Partial,
            });
          }
        }
        await render(
          { result: true, ...summary, items: created, created: created.length },
          `Imported ${created.length} into ${collection.$id}; skipped ${skipped.length}`,
          rootOptions(cmd),
        );
      }),
    );
}
