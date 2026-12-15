import { Command } from "commander";
import { CLIError, ExitCode } from "../core/errors.js";
import { table, itemSummary } from "../core/output.js";
import { parseData, mergeBody } from "../core/body.js";
import {
  assertRegularFile,
  collectionArg,
  collectionViews,
  intArg,
  requireForce,
  sharingRoles,
  validateEnum,
} from "../core/validators.js";
import {
  rootOptions,
  pickList,
  pickItem,
  render,
  withErrors,
  client,
  fileForm,
  collect,
} from "./shared.js";
import { markPartial, renderDryRun } from "./mutations.js";

export function registerCollections(program: Command): void {
  const c = program.command("collection").description("Collection operations");
  c.command("list").action(
    withErrors(async (_opts, cmd) => {
      const r: any = await client(cmd).request({
        method: "GET",
        path: "/collections",
        operationName: "collection.list",
      });
      await render(
        r,
        table(pickList(r, "items", "collections"), ["_id", "title", "count"]),
        rootOptions(cmd),
      );
    }),
  );
  c.command("children").action(
    withErrors(async (_opts, cmd) => {
      const r: any = await client(cmd).request({
        method: "GET",
        path: "/collections/childrens",
        operationName: "collection.children",
      });
      const items = pickList(r, "items", "collections");
      await render(r, table(items, ["_id", "title", "parent", "count"]), rootOptions(cmd));
    }),
  );
  c.command("tree").action(
    withErrors(async (_opts, cmd) => {
      const api = client(cmd);
      const [user, roots, children] = await Promise.all([
        api.request({
          method: "GET",
          path: "/user",
          operationName: "user.get",
        }),
        api.request({
          method: "GET",
          path: "/collections",
          operationName: "collection.list",
        }),
        api.request({
          method: "GET",
          path: "/collections/childrens",
          operationName: "collection.children",
        }),
      ]);
      await render(
        { result: true, user, roots, children },
        treeHuman(roots, children),
        rootOptions(cmd),
      );
    }),
  );
  c.command("get")
    .argument("<id>")
    .action(
      withErrors(async (id, _opts, cmd) => {
        const r: any = await client(cmd).request({
          method: "GET",
          path: `/collection/${collectionArg(id, "id")}`,
          operationName: "collection.get",
        });
        const item = pickItem(r, "item", "collection");
        await render(
          r,
          itemSummary(`Collection: ${item.title ?? id}`, {
            _id: item._id,
            title: item.title,
            count: item.count,
            color: item.color,
            cover: item.cover?.url ?? item.cover,
            public: item.public,
            view: item.view,
          }),
          rootOptions(cmd),
        );
      }),
    );
  c.command("create")
    .option("--title <title>")
    .option("--view <view>")
    .option("--parent <id>")
    .option("-d, --data <json>")
    .action(
      withErrors(async (opts, cmd) => {
        const body = mergeBody(await parseData(opts.data), {
          title: opts.title,
          view: opts.view
            ? validateEnum(
                opts.view,
                collectionViews,
                "view",
                "raindrop collection create --view list",
              )
            : undefined,
          parent: opts.parent ? { $id: intArg(opts.parent, "--parent") } : undefined,
        });
        await render(
          await client(cmd).request({
            method: "POST",
            path: "/collection",
            body,
            operationName: "collection.create",
          }),
          "Created collection",
          rootOptions(cmd),
        );
      }),
    );
  c.command("update")
    .argument("<id>")
    .option("--title <title>")
    .option("--parent <id>", "move under this collection (0 moves to the root)")
    .option("--dry-run")
    .option("--public <bool>")
    .option("--view <view>")
    .option("-d, --data <json>")
    .action(
      withErrors(async (id, opts, cmd) => {
        const collectionId = intArg(id, "id");
        const parent = opts.parent === undefined ? undefined : intArg(opts.parent, "--parent");
        if (parent !== undefined && (parent < 0 || parent === collectionId))
          throw new CLIError({
            code: "invalid_parent",
            message: "Parent must be another collection or 0 for root",
            exitCode: ExitCode.Usage,
          });
        const body = mergeBody(await parseData(opts.data), {
          parent: parent === undefined ? undefined : parent === 0 ? {} : { $id: parent },
          title: opts.title,
          public: opts.public === undefined ? undefined : opts.public === "true",
          view: opts.view
            ? validateEnum(
                opts.view,
                collectionViews,
                "view",
                "raindrop collection update 123 --view list",
              )
            : undefined,
        });
        if (opts.dryRun) return renderDryRun(body, { collection_id: collectionId }, cmd);
        await render(
          await client(cmd).request({
            method: "PUT",
            path: `/collection/${collectionId}`,
            body,
            operationName: "collection.update",
          }),
          `Updated collection ${id}`,
          rootOptions(cmd),
        );
      }),
    );
  c.command("delete")
    .argument("<id>")
    .option("--force")
    .action(
      withErrors(async (id, opts, cmd) => {
        requireForce(opts.force, "collection delete");
        await render(
          await client(cmd).request({
            method: "DELETE",
            path: `/collection/${intArg(id, "id")}`,
            operationName: "collection.delete",
          }),
          `Deleted collection ${id}`,
          rootOptions(cmd),
        );
      }),
    );
  c.command("delete-many")
    .argument("<ids...>")
    .option("--force")
    .action(
      withErrors(async (ids, opts, cmd) => {
        requireForce(opts.force, "collection delete-many");
        const intIds = ids.map((id: string) => intArg(id, "id"));
        const response = await client(cmd).request({
          method: "DELETE",
          path: "/collections",
          body: { ids: intIds },
          operationName: "collection.deleteMany",
        });
        await render(
          markPartial(response, intIds.length, "modify"),
          `Deleted ${ids.length} collection(s)`,
          rootOptions(cmd),
        );
      }),
    );
  c.command("reorder")
    .requiredOption("--sort <sort>")
    .action(
      withErrors(async (opts, cmd) => {
        const sort = validateEnum(
          opts.sort,
          ["title", "-title", "count", "-count"],
          "sort",
          "raindrop collection reorder --sort title",
        );
        await render(
          await client(cmd).request({
            method: "PUT",
            path: "/collections",
            body: { sort },
            operationName: "collection.reorder",
          }),
          `Reordered collections by ${sort}`,
          rootOptions(cmd),
        );
      }),
    );
  c.command("expand")
    .option("--all")
    .action(
      withErrors(async (_opts, cmd) =>
        render(
          await client(cmd).request({
            method: "PUT",
            path: "/collections",
            body: { expanded: true },
            operationName: "collection.expand",
          }),
          "Expanded all collections",
          rootOptions(cmd),
        ),
      ),
    );
  c.command("collapse")
    .option("--all")
    .action(
      withErrors(async (_opts, cmd) =>
        render(
          await client(cmd).request({
            method: "PUT",
            path: "/collections",
            body: { expanded: false },
            operationName: "collection.collapse",
          }),
          "Collapsed all collections",
          rootOptions(cmd),
        ),
      ),
    );
  c.command("merge")
    .option("--force")
    .requiredOption("--to <id>")
    .argument("<ids...>")
    .action(
      withErrors(async (ids, opts, cmd) => {
        requireForce(opts.force, "collection merge");
        await render(
          await client(cmd).request({
            method: "PUT",
            path: "/collections/merge",
            body: {
              to: intArg(opts.to, "--to"),
              ids: ids.map((id: string) => intArg(id, "id")),
            },
            operationName: "collection.merge",
          }),
          `Merged ${ids.length} collection(s) into ${opts.to}`,
          rootOptions(cmd),
        );
      }),
    );
  c.command("clean-empty")
    .option("--force")
    .action(
      withErrors(async (opts, cmd) => {
        requireForce(opts.force, "collection clean-empty");
        await render(
          await client(cmd).request({
            method: "PUT",
            path: "/collections/clean",
            operationName: "collection.cleanEmpty",
          }),
          "Cleaned empty collections",
          rootOptions(cmd),
        );
      }),
    );
  c.command("empty-trash")
    .alias("empty-deleted")
    .option("--force")
    .action(
      withErrors(async (opts, cmd) => {
        requireForce(opts.force, "collection empty-trash");
        await render(
          await client(cmd).request({
            method: "DELETE",
            path: "/collection/-99",
            operationName: "collection.emptyTrash",
          }),
          "Emptied Trash",
          rootOptions(cmd),
        );
      }),
    );
  const cover = c.command("cover").description("Collection covers");
  cover
    .command("upload")
    .argument("<id>")
    .requiredOption("--file <path>")
    .action(
      withErrors(async (id, opts, cmd) => {
        await assertRegularFile(opts.file);
        const form = await fileForm(opts.file, "cover");
        await render(
          await client(cmd).request({
            method: "PUT",
            path: `/collection/${intArg(id, "id")}/cover`,
            multipart: form,
            operationName: "collection.coverUpload",
          }),
          `Uploaded cover for collection ${id}`,
          rootOptions(cmd),
        );
      }),
    );
  cover
    .command("search")
    .argument("<text>")
    .action(
      withErrors(async (text, _opts, cmd) => {
        const r: any = await client(cmd).request({
          method: "GET",
          path: `/collections/covers/${encodeURIComponent(text)}`,
          operationName: "collection.coverSearch",
        });
        const items = pickList(r, "items", "covers");
        await render(
          r,
          table(
            items.map((x: any) => ({ _id: x._id, title: x.title ?? x.name })),
            ["_id", "title"],
          ),
          rootOptions(cmd),
        );
      }),
    );
  cover.command("featured").action(
    withErrors(async (_opts, cmd) => {
      const r: any = await client(cmd).request({
        method: "GET",
        path: "/collections/covers",
        operationName: "collection.coverFeatured",
      });
      const items = pickList(r, "items", "covers");
      await render(
        r,
        table(
          items.map((x: any) => ({ _id: x._id, title: x.title ?? x.name })),
          ["_id", "title"],
        ),
        rootOptions(cmd),
      );
    }),
  );
  const sharing = c.command("sharing").description("Collection sharing");
  sharing
    .command("list")
    .argument("<collection-id>")
    .action(
      withErrors(async (id, _opts, cmd) => {
        const r: any = await client(cmd).request({
          method: "GET",
          path: `/collection/${intArg(id, "collection-id")}/sharing`,
          operationName: "collection.sharingList",
        });
        const items = pickList(r, "items", "sharing");
        const rows = (Array.isArray(items) ? items : [items]).map((x: any) => ({
          user: x.user?._id ?? x.user ?? x._id,
          role: x.role,
          email: x.user?.email ?? x.email,
        }));
        await render(r, table(rows, ["user", "role", "email"]), rootOptions(cmd));
      }),
    );
  sharing
    .command("invite")
    .argument("<collection-id>")
    .requiredOption("--role <role>")
    .option("--email <email>", "email", collect, [])
    .action(
      withErrors(async (id, opts, cmd) => {
        const role = validateEnum(
          opts.role,
          sharingRoles,
          "role",
          "raindrop collection sharing invite 123 --role viewer --email a@example.com",
        );
        if (opts.email.length > 10)
          throw new CLIError({
            code: "too_many_emails",
            message: "Sharing invite accepts at most 10 emails",
            exitCode: ExitCode.Usage,
          });
        await render(
          await client(cmd).request({
            method: "POST",
            path: `/collection/${intArg(id, "collection-id")}/sharing`,
            body: { role, emails: opts.email },
            operationName: "collection.sharingInvite",
          }),
          `Invited ${opts.email.length} user(s) as ${role}`,
          rootOptions(cmd),
        );
      }),
    );
  sharing
    .command("update")
    .argument("<collection-id>")
    .argument("<user-id>")
    .requiredOption("--role <role>")
    .action(
      withErrors(async (id, userId, opts, cmd) => {
        const role = validateEnum(
          opts.role,
          sharingRoles,
          "role",
          "raindrop collection sharing update 123 456 --role member",
        );
        await render(
          await client(cmd).request({
            method: "PUT",
            path: `/collection/${intArg(id, "collection-id")}/sharing/${intArg(userId, "user-id")}`,
            body: { role },
            operationName: "collection.sharingUpdate",
          }),
          `Updated user ${userId} to role ${role}`,
          rootOptions(cmd),
        );
      }),
    );
  sharing
    .command("remove")
    .argument("<collection-id>")
    .argument("<user-id>")
    .option("--force")
    .action(
      withErrors(async (id, userId, opts, cmd) => {
        requireForce(opts.force, "collection sharing remove");
        await render(
          await client(cmd).request({
            method: "DELETE",
            path: `/collection/${intArg(id, "collection-id")}/sharing/${intArg(userId, "user-id")}`,
            operationName: "collection.sharingRemove",
          }),
          `Removed user ${userId} from collection ${id}`,
          rootOptions(cmd),
        );
      }),
    );
  sharing
    .command("leave")
    .argument("<collection-id>")
    .option("--force")
    .action(
      withErrors(async (id, opts, cmd) => {
        requireForce(opts.force, "collection sharing leave");
        await render(
          await client(cmd).request({
            method: "DELETE",
            path: `/collection/${intArg(id, "collection-id")}/sharing`,
            operationName: "collection.sharingLeave",
          }),
          `Left collection ${id}`,
          rootOptions(cmd),
        );
      }),
    );
  sharing
    .command("join")
    .argument("<collection-id>")
    .requiredOption("--token <invite-token>")
    .action(
      withErrors(async (id, opts, cmd) =>
        render(
          await client(cmd).request({
            method: "POST",
            path: `/collection/${intArg(id, "collection-id")}/join`,
            body: { token: opts.token },
            operationName: "collection.sharingJoin",
          }),
          `Joined collection ${id}`,
          rootOptions(cmd),
        ),
      ),
    );
}

function treeHuman(roots: any, children: any): string {
  const rootItems = pickList(roots, "items", "collections");
  const childItems = pickList(children, "items", "collections", "childrens");
  const all = [...rootItems, ...childItems];
  if (all.length === 0) return "(no collections)";
  return table(
    all.map((c: any) => ({
      _id: c._id,
      title: c.title ?? "(untitled)",
      parent: c.parent?.$id ?? c.parent ?? "-",
      count: c.count ?? 0,
    })),
    ["_id", "title", "parent", "count"],
  );
}
