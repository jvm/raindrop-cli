import { Command } from "commander";
import { existingBookmark } from "./existing.js";
import {
  metadataOptions,
  bookmarkMetadata,
  destination,
  suggestionFields,
} from "./bookmark-fields.js";
import { renderPages } from "../core/pages.js";
import { searchOptions, searchExpression } from "./search.js";
import { semanticSearch } from "./mcp.js";
import { CLIError, ExitCode } from "../core/errors.js";
import { itemSummary } from "../core/output.js";
import { parseData, mergeBody } from "../core/body.js";
import {
  assertRegularFile,
  bookmarkSorts,
  bulkBookmarkTarget,
  collectionArg,
  intArg,
  requireForce,
  validateEnum,
} from "../core/validators.js";
import { rootOptions, pickItem, render, withErrors, client, fileForm, collect } from "./shared.js";
import {
  resolveMutationScope,
  emitScopeHeader,
  resolveCollectionArg,
  withScope,
  renderDryRun,
  markPartial,
} from "./mutations.js";

export function registerBookmarks(program: Command) {
  const b = program
    .command("bookmark")
    .aliases(["drop", "drops"])
    .description("Bookmark operations (Drops in Raindrop 7)");
  searchOptions(b.command("list"))
    .option("--search <query>")
    .action(withErrors(async (opts, cmd) => bookmarkList(opts, cmd)));
  searchOptions(b.command("search"))
    .argument("[query]")
    .option("--semantic", "search by meaning via official MCP (requires Pro)")
    .action(
      withErrors(async (query, opts, cmd) =>
        opts.semantic ? semanticSearch(query, cmd) : bookmarkList({ ...opts, search: query }, cmd),
      ),
    );
  b.command("get")
    .argument("<id>")
    .action(
      withErrors(async (id, _opts, cmd) => {
        const r: any = await client(cmd).request({
          method: "GET",
          path: `/raindrop/${intArg(id, "id")}`,
          operationName: "bookmark.get",
        });
        const item = pickItem(r, "item", "raindrop");
        await render(
          r,
          itemSummary(`Bookmark: ${item.title ?? id}`, {
            _id: item._id,
            title: item.title,
            link: item.link,
            collection: item.collection?.$id ?? item.collection,
            tags: item.tags,
            important: item.important,
            note: item.note,
            excerpt: item.excerpt,
            created: item.created,
            reminder: item.reminder?.date ?? item.reminder?.data,
          }),
          rootOptions(cmd),
        );
      }),
    );
  metadataOptions(b.command("add"))
    .argument("<url>")
    .option("--title <title>")
    .option("--collection <id>")
    .option("--tag <tag>", "tag", collect, [])
    .option("--important")
    .option("--parse")
    .option("--allow-duplicate")
    .option("--dry-run")
    .action(
      withErrors(async (url, opts, cmd) => {
        const collectionId = await resolveCollectionArg(opts, cmd);
        const scope = await resolveMutationScope(cmd, collectionId);
        const body: any = {
          ...bookmarkMetadata(opts),
          link: url,
          collection: { $id: collectionId },
          ...(opts.title ? { title: opts.title } : {}),
          ...(opts.tag.length ? { tags: opts.tag } : {}),
          ...(opts.important ? { important: true } : {}),
          ...(opts.parse ? { pleaseParse: {} } : {}),
        };
        if (opts.dryRun) return renderDryRun(body, scope, cmd);
        await emitScopeHeader(scope, cmd);
        if (!opts.allowDuplicate) {
          const existing = await existingBookmark(client(cmd), url);
          if (existing)
            return render(
              withScope({ result: true, existing: true, item: existing }, scope),
              "(existing bookmark)",
              rootOptions(cmd),
            );
        }
        await render(
          withScope(
            await client(cmd).request({
              method: "POST",
              path: "/raindrop",
              body,
              operationName: "bookmark.add",
            }),
            scope,
          ),
          "Added bookmark",
          rootOptions(cmd),
        );
      }),
    );
  metadataOptions(b.command("create"))
    .option("-d, --data <json>")
    .option("--dry-run")
    .action(
      withErrors(async (opts, cmd) => {
        const body = mergeBody(await parseData(opts.data), bookmarkMetadata(opts));
        const bodyCollection = body.collection;
        const collectionId =
          typeof bodyCollection === "object" &&
          bodyCollection !== null &&
          "$id" in bodyCollection &&
          typeof bodyCollection.$id === "number"
            ? bodyCollection.$id
            : typeof bodyCollection === "number"
              ? bodyCollection
              : undefined;
        const scope = await resolveMutationScope(cmd, collectionId);
        if (opts.dryRun) return renderDryRun(body, scope, cmd);
        await emitScopeHeader(scope, cmd);
        await render(
          withScope(
            await client(cmd).request({
              method: "POST",
              path: "/raindrop",
              body,
              operationName: "bookmark.create",
            }),
            scope,
          ),
          "Created bookmark",
          rootOptions(cmd),
        );
      }),
    );
  metadataOptions(b.command("update"))
    .argument("<id>")
    .option("--title <title>")
    .option("--collection <id>")
    .option("--tag <tag>", "tag", collect, undefined)
    .option("--important <bool>")
    .option("--parse")
    .option("-d, --data <json>")
    .option("--dry-run")
    .action(
      withErrors(async (id, opts, cmd) => {
        const collectionId =
          opts.collection === undefined ? undefined : collectionArg(opts.collection);
        const body = mergeBody(await parseData(opts.data), {
          ...bookmarkMetadata(opts),
          title: opts.title,
          collection: collectionId === undefined ? undefined : { $id: collectionId },
          tags: opts.tag,
          important: opts.important === undefined ? undefined : opts.important === "true",
          pleaseParse: opts.parse ? {} : undefined,
        });
        const scope = await resolveMutationScope(cmd, collectionId);
        if (opts.dryRun) return renderDryRun(body, scope, cmd);
        await emitScopeHeader(scope, cmd);
        await render(
          withScope(
            await client(cmd).request({
              method: "PUT",
              path: `/raindrop/${intArg(id, "id")}`,
              body,
              operationName: "bookmark.update",
            }),
            scope,
          ),
          "Updated bookmark",
          rootOptions(cmd),
        );
      }),
    );
  b.command("delete")
    .argument("<id>")
    .option("--force")
    .action(
      withErrors(async (id, opts, cmd) => {
        requireForce(opts.force, "bookmark delete");
        const bookmarkId = intArg(id, "id");
        let resolvedCollectionId: number | undefined;
        try {
          const current: any = await client(cmd).request({
            method: "GET",
            path: `/raindrop/${bookmarkId}`,
            operationName: "bookmark.get",
          });
          const item = pickItem(current, "item", "raindrop");
          resolvedCollectionId = item.collection?.$id ?? item.collectionId ?? item.collection;
          if (resolvedCollectionId === -99) {
            process.stderr.write(
              JSON.stringify({
                warning: "Deleting a bookmark from Trash can permanently remove it",
                bookmark_id: bookmarkId,
              }) + "\n",
            );
          }
        } catch {
          /* already deleted; DELETE below handles it */
        }
        const scope = await resolveMutationScope(cmd, resolvedCollectionId);
        await emitScopeHeader(scope, cmd);
        await render(
          withScope(
            await client(cmd).request({
              method: "DELETE",
              path: `/raindrop/${bookmarkId}`,
              operationName: "bookmark.delete",
            }),
            scope,
          ),
          "Deleted bookmark",
          rootOptions(cmd),
        );
      }),
    );
  b.command("upload-file")
    .requiredOption("--file <path>")
    .option("--collection <id>")
    .action(
      withErrors(async (opts, cmd) => {
        await assertRegularFile(opts.file);
        const collectionId = await resolveCollectionArg(opts, cmd);
        const form = await fileForm(opts.file, "file");
        form.set("collectionId", String(collectionId));
        const scope = await resolveMutationScope(cmd, collectionId);
        await emitScopeHeader(scope, cmd);
        await render(
          withScope(
            await client(cmd).request({
              method: "PUT",
              path: "/raindrop/file",
              multipart: form,
              operationName: "bookmark.uploadFile",
            }),
            scope,
          ),
          "Uploaded file bookmark",
          rootOptions(cmd),
        );
      }),
    );
  b.command("upload-cover")
    .argument("<id>")
    .requiredOption("--file <path>")
    .action(
      withErrors(async (id, opts, cmd) => {
        await assertRegularFile(opts.file);
        await render(
          await client(cmd).request({
            method: "PUT",
            path: `/raindrop/${intArg(id, "id")}/cover`,
            multipart: await fileForm(opts.file, "cover"),
            operationName: "bookmark.uploadCover",
          }),
          "Uploaded cover",
          rootOptions(cmd),
        );
      }),
    );
  b.command("download")
    .argument("<id>")
    .requiredOption("--variant <variant>")
    .requiredOption("--output <path>")
    .option("--force")
    .action(
      withErrors(async (id, opts, cmd) => {
        const variant = validateEnum(
          opts.variant,
          ["cache", "cover"],
          "variant",
          "raindrop bookmark download 123 --variant cache --output cached.html",
        );
        const bookmarkId = intArg(id, "id");
        const path =
          variant === "cache" ? `/raindrop/${bookmarkId}/cache` : `/raindrop/${bookmarkId}`;
        const query = variant === "cover" ? { redirect: "cover" } : undefined;
        await render(
          await client(cmd).request({
            method: "GET",
            path,
            ...(query ? { query } : {}),
            outputFile: opts.output,
            force: opts.force,
            operationName: "bookmark.download",
          }),
          "Downloaded",
          rootOptions(cmd),
        );
      }),
    );
  b.command("suggest")
    .argument("[id]")
    .option("--url <url>")
    .action(
      withErrors(async (id, opts, cmd) => {
        if (Boolean(opts.url) === Boolean(id))
          throw new CLIError({
            code: "suggest_target_required",
            message: "Provide a bookmark id or --url",
            hint: "raindrop bookmark suggest 123  OR  raindrop bookmark suggest --url https://example.com",
            exitCode: ExitCode.Usage,
          });
        const response = await client(cmd).request(
          opts.url
            ? {
                method: "POST",
                path: "/raindrop/suggest",
                body: { link: opts.url },
                operationName: "bookmark.suggestUrl",
              }
            : {
                method: "GET",
                path: `/raindrop/${intArg(id, "id")}/suggest`,
                operationName: "bookmark.suggest",
              },
        );
        await render(
          response,
          itemSummary("Suggestions", suggestionFields(response)),
          rootOptions(cmd),
        );
      }),
    );
  b.command("bulk-create")
    .option("--force")
    .requiredOption("-d, --data <json>")
    .option("--dry-run")
    .action(
      withErrors(async (opts, cmd) => {
        const body = await parseData(opts.data);
        const items = Array.isArray(body.items) ? body.items : [];
        if (items.length < 1 || items.length > 100)
          throw new CLIError({
            code: "invalid_bulk_size",
            message: "bulk-create requires body.items with 1..100 bookmarks",
            hint: "Provide a JSON body with { items: [...] } containing 1 to 100 bookmarks",
            exitCode: ExitCode.Usage,
          });
        if (!opts.dryRun) requireForce(opts.force, "bookmark bulk-create");
        const scope = await resolveMutationScope(cmd);
        if (opts.dryRun) return renderDryRun(body, scope, cmd);
        await emitScopeHeader(scope, cmd);
        const response = await client(cmd).request({
          method: "POST",
          path: "/raindrops",
          body,
          operationName: "bookmark.bulkCreate",
        });
        await render(
          withScope(markPartial(response, items.length, "create"), scope),
          "Bulk created bookmarks",
          rootOptions(cmd),
        );
      }),
    );
  b.command("bulk-update")
    .option("--force")
    .requiredOption("--collection <id>")
    .requiredOption("--ids <ids>")
    .option("--to <collection>")
    .option("--tag <tag>", "tag", collect, undefined)
    .option("--title <title>")
    .option("-d, --data <json>")
    .option("--dry-run")
    .action(
      withErrors(async (opts, cmd) => {
        const { collectionId, ids } = bulkBookmarkTarget(opts.collection, opts.ids, "update");
        const body = mergeBody(await parseData(opts.data), {
          ids,
          collection: opts.to === undefined ? undefined : destination(opts.to),
          tags: opts.tag,
          title: opts.title,
        });
        if (!opts.dryRun) requireForce(opts.force, "bookmark bulk-update");
        const scope = await resolveMutationScope(cmd, collectionId);
        if (opts.dryRun) return renderDryRun(body, scope, cmd);
        await emitScopeHeader(scope, cmd);
        const response = await client(cmd).request({
          method: "PUT",
          path: `/raindrops/${collectionId}`,
          body,
          operationName: "bookmark.bulkUpdate",
        });
        await render(
          withScope(markPartial(response, ids.length, "modify"), scope),
          "Bulk updated bookmarks",
          rootOptions(cmd),
        );
      }),
    );
  b.command("bulk-delete")
    .requiredOption("--collection <id>")
    .requiredOption("--ids <ids>")
    .option("--force")
    .action(
      withErrors(async (opts, cmd) => {
        requireForce(opts.force, "bookmark bulk-delete");
        const { collectionId, ids } = bulkBookmarkTarget(opts.collection, opts.ids, "delete");
        const scope = await resolveMutationScope(cmd, collectionId);
        await emitScopeHeader(scope, cmd);
        const response = await client(cmd).request({
          method: "DELETE",
          path: `/raindrops/${collectionId}`,
          body: { ids },
          operationName: "bookmark.bulkDelete",
        });
        await render(
          withScope(markPartial(response, ids.length, "modify"), scope),
          "Bulk deleted bookmarks",
          rootOptions(cmd),
        );
      }),
    );
  return b;
}

async function bookmarkList(opts: any, cmd?: Command): Promise<void> {
  const search = searchExpression(opts);
  if (cmd?.name() === "search" && !search)
    throw new CLIError({
      code: "missing_argument",
      message: "Provide a search expression or a filter",
      exitCode: ExitCode.Usage,
    });
  const collectionId = await resolveCollectionArg(opts, cmd);
  const sort = opts.sort
    ? validateEnum(opts.sort, bookmarkSorts, "sort", "raindrop bookmark list --sort -created")
    : undefined;
  await renderPages(
    rootOptions(cmd),
    {
      path: `/raindrops/${collectionId}`,
      operationName: "bookmark.list",
      query: { sort, search, nested: opts.nested },
    },
    ["_id", "title", "link"],
  );
}
