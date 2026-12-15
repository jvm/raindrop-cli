import { Command } from "commander";
import { keyval, itemSummary } from "../core/output.js";
import { parseData } from "../core/body.js";
import { rootOptions, pickItem, render, withErrors, client } from "./shared.js";

export function registerUser(program: Command): void {
  const user = program.command("user").description("User operations");
  user.command("get").action(
    withErrors(async (_opts, cmd) => {
      const r: any = await client(cmd).request({
        method: "GET",
        path: "/user",
        operationName: "user.get",
      });
      const u = pickItem(r, "user", "item");
      await render(
        r,
        itemSummary(`User: ${u.fullName ?? u.email ?? u._id ?? "?"}`, {
          _id: u._id,
          email: u.email,
          fullName: u.fullName,
          pro: u.pro,
        }),
        rootOptions(cmd),
      );
    }),
  );
  user
    .command("public")
    .argument("<name>")
    .action(
      withErrors(async (name, _opts, cmd) => {
        const r: any = await client(cmd).request({
          method: "GET",
          path: `/user/${encodeURIComponent(name)}`,
          operationName: "user.public",
        });
        const u = pickItem(r, "user", "item");
        await render(
          r,
          itemSummary(`Public user: ${name}`, {
            _id: u._id,
            fullName: u.fullName,
          }),
          rootOptions(cmd),
        );
      }),
    );
  user.command("stats").action(
    withErrors(async (_opts, cmd) => {
      const r: any = await client(cmd).request({
        method: "GET",
        path: "/user/stats",
        operationName: "user.stats",
      });
      const s = r.stats ?? r;
      await render(
        r,
        keyval({
          bookmarks: s.bookmarks ?? s.count,
          collections: s.collections,
          tags: s.tags,
        }),
        rootOptions(cmd),
      );
    }),
  );
  user
    .command("update")
    .option("-d, --data <json>")
    .action(
      withErrors(async (opts, cmd) => {
        const r: any = await client(cmd).request({
          method: "PUT",
          path: "/user",
          body: await parseData(opts.data),
          operationName: "user.update",
        });
        const u = pickItem(r, "user", "item");
        await render(
          r,
          itemSummary(`Updated: ${u.fullName ?? u.email ?? "user"}`, {
            _id: u._id,
            email: u.email,
            fullName: u.fullName,
          }),
          rootOptions(cmd),
        );
      }),
    );
}
