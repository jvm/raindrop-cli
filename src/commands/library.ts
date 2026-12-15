import type { Command } from "commander";
import { parseData } from "../core/body.js";
import { CLIError, ExitCode } from "../core/errors.js";
import { itemSummary, table } from "../core/output.js";
import { pageOptions, renderPages } from "../core/pages.js";
import { intArg, requireForce, validateLimit } from "../core/validators.js";
import { destination, suggestionFields } from "./bookmark-fields.js";
import { assertIfVersion, resolveCollectionArg, resolveMutationScope } from "./mutations.js";
import { client, pickItem, render, rootOptions, withErrors } from "./shared.js";

export function registerLibrary(program: Command) {
  const library = program.command("library").description("Check and organize bookmarks");
  library
    .command("check")
    .option("--collection <id>")
    .action(
      withErrors(async (opts, cmd) => {
        const id = await resolveCollectionArg(opts, cmd, 0);
        const response = (await client(cmd).request({
          method: "GET",
          path: `/filters/${id}`,
          operationName: "library.check",
        })) as Record<string, { count?: number }>;
        const counts = {
          broken: response.broken?.count ?? null,
          duplicates: response.duplicates?.count ?? response.duplicate?.count ?? null,
          untagged: response.notag?.count ?? null,
        };
        await render(
          { result: true, collection_id: id, counts },
          itemSummary(
            `Library health (${id})`,
            Object.fromEntries(
              Object.entries(counts).map(([name, n]) => [name, n ?? "unavailable"]),
            ),
          ),
          rootOptions(cmd),
        );
      }),
    );
  for (const [command, search] of [
    ["duplicates", "duplicate:true"],
    ["broken", "broken:true"],
  ] as const) {
    pageOptions(library.command(command))
      .option("--nested", "include descendant collections")
      .action(
        withErrors(async (opts, cmd) => {
          const id = await resolveCollectionArg(opts, cmd, 0);
          await renderPages(
            rootOptions(cmd),
            {
              path: `/raindrops/${id}`,
              query: { search, nested: opts.nested },
              operationName: `library.${command}`,
            },
            ["_id", "title", "link"],
          );
        }),
      );
  }
  library
    .command("organize")
    .option("--collection <id>", "source collection (default: Inbox)")
    .option("--limit <n>", "maximum suggestions (1–50, default 10)", "10")
    .option("--page <n>", "zero-based source page", "0")
    .option("--dry-run", "preview only; this command never changes bookmarks")
    .action(
      withErrors(async (opts, cmd) => {
        const id = await resolveCollectionArg(opts, cmd, -1);
        destination(String(id));
        const page = intArg(opts.page, "--page");
        if (page < 0) invalidPlan("Page must be non-negative");
        const perpage = validateLimit(opts.limit);
        const api = client(cmd);
        const scope = await resolveMutationScope(cmd, id);
        const source = await api.request({
          method: "GET",
          path: `/raindrops/${id}`,
          query: { page, perpage, nested: false },
          operationName: "bookmark.list",
        });
        const rows = pickItem(source, "items", "raindrops");
        if (!Array.isArray(rows))
          throw new CLIError({
            code: "invalid_page_response",
            message: "Expected a list of bookmarks for the preview",
          });
        const items = [];
        for (const row of rows.slice(0, perpage)) {
          const bookmark = intArg(String(row._id), "bookmark ID");
          const response = await api.request({
            method: "GET",
            path: `/raindrop/${bookmark}/suggest`,
            operationName: "bookmark.suggest",
          });
          const suggestions = suggestionFields(response);
          const top = suggestions.collections.find((n) => n > 0);
          const to = top === id ? undefined : top;
          const tags = [...new Set([...suggestions.tags, ...suggestions.new_tags])].filter(
            (t) => !row.tags?.includes(t),
          );
          if (to || tags.length)
            items.push({ _id: bookmark, title: row.title, lastUpdate: row.lastUpdate, to, tags });
        }
        await render(
          { result: true, dry_run: true, target: scope, page, items },
          `Preview only: ${scope.profile}, collection ${id}\n${table(items, ["_id", "title", "to", "tags"])}`,
          rootOptions(cmd),
        );
      }),
    );
  library
    .command("apply")
    .requiredOption("-d, --data <json>")
    .option("--force")
    .option("--dry-run")
    .action(
      withErrors(async (opts, cmd) => {
        if (!opts.dryRun) requireForce(opts.force, "library apply");
        const plan = await parseData(opts.data);
        const target = plan.target as { profile: string; collection_id: number } | undefined;
        if (
          !target ||
          !Number.isSafeInteger(target.collection_id) ||
          !Array.isArray(plan.items) ||
          plan.items.length > 50
        )
          invalidPlan("Expected a library organize plan with at most 50 items");
        const source = destination(String(target.collection_id)).$id;
        const scope = await resolveMutationScope(cmd, source);
        if (scope.profile !== target.profile) invalidPlan("Active profile does not match the plan");
        const api = client(cmd);
        const seen = new Set<number>();
        const updates = [];
        for (const entry of plan.items) {
          if (
            !entry ||
            !Number.isSafeInteger(entry._id) ||
            entry._id <= 0 ||
            seen.has(entry._id) ||
            typeof entry.lastUpdate !== "string" ||
            !entry.lastUpdate ||
            (entry.to !== undefined && !Number.isSafeInteger(entry.to)) ||
            !Array.isArray(entry.tags) ||
            entry.tags.some((t: unknown) => typeof t !== "string" || !t.trim())
          )
            invalidPlan(
              "Require unique bookmark IDs, lastUpdate, optional destination and non-empty tag names",
            );
          seen.add(entry._id);
          const collection = entry.to === undefined ? undefined : destination(String(entry.to));
          const path = `/raindrop/${entry._id}`;
          const current = pickItem(
            await api.request({ method: "GET", path, operationName: "bookmark.get" }),
            "item",
            "raindrop",
          );
          if (
            current?._id !== entry._id ||
            (current.collection?.$id ?? current.collectionId ?? current.collection) !== source
          )
            invalidPlan("Bookmark is no longer in the source collection");
          assertIfVersion(current, entry.lastUpdate);
          if (entry.tags.length && !Array.isArray(current.tags))
            invalidPlan("Missing current tag list");
          const tags = entry.tags.length
            ? [...new Set([...current.tags, ...entry.tags])]
            : undefined;
          if (tags || collection) updates.push({ _id: entry._id, body: { collection, tags } });
        }
        if (opts.dryRun)
          return render(
            { result: true, dry_run: true, target: scope, items: updates },
            `Would update ${updates.length} bookmarks`,
            rootOptions(cmd),
          );
        const applied: number[] = [];
        for (const { _id, body } of updates) {
          try {
            const response = (await api.request({
              method: "PUT",
              path: `/raindrop/${_id}`,
              body,
              operationName: "bookmark.update",
            })) as { result?: boolean };
            if (response.result === false)
              throw new CLIError({ code: "update_failed", message: "Update was rejected" });
            applied.push(_id);
          } catch (error) {
            if (!applied.length) throw error;
            throw new CLIError({
              code: "partial_organization",
              message: "Stopped after a failed update",
              details: { applied, failed: _id },
              exitCode: ExitCode.Partial,
            });
          }
        }
        await render(
          { result: true, target: scope, applied },
          `Updated ${applied.length} bookmarks`,
          rootOptions(cmd),
        );
      }),
    );
  return library;
}

function invalidPlan(message: string): never {
  throw new CLIError({ code: "invalid_plan", message, exitCode: ExitCode.Usage });
}
