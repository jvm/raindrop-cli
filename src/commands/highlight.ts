import { Command } from "commander";
import { pageOptions, renderPages } from "../core/pages.js";
import { CLIError, ExitCode } from "../core/errors.js";
import {
  collectionArg,
  highlightColors,
  intArg,
  requireForce,
  validateEnum,
} from "../core/validators.js";
import { rootOptions, pickItem, render, withErrors, client } from "./shared.js";
import { renderDryRun, assertIfVersion } from "./mutations.js";

export function registerHighlights(program: Command): void {
  const h = program.command("highlight").description("Highlight operations");
  pageOptions(h.command("list")).action(
    withErrors(async (opts, cmd) => {
      const path = opts.collection
        ? `/highlights/${collectionArg(opts.collection)}`
        : "/highlights";
      await renderPages(rootOptions(cmd), { path, operationName: "highlight.list" }, [
        "_id",
        "text",
        "color",
      ]);
    }),
  );
  h.command("add")
    .argument("<bookmark-id>")
    .requiredOption("--text <text>")
    .option("--color <color>", "highlight color", "yellow")
    .option("--note <note>")
    .option("--if-version <lastUpdate>")
    .option("--dry-run")
    .action(
      withErrors(async (id, opts, cmd) => {
        const color = validateEnum(
          opts.color,
          highlightColors,
          "color",
          "raindrop highlight add 123 --text quote --color yellow",
        );
        const current: any = await client(cmd).request({
          method: "GET",
          path: `/raindrop/${intArg(id, "bookmark-id")}`,
          operationName: "bookmark.get",
        });
        const item = pickItem(current, "item", "raindrop");
        assertIfVersion(item, opts.ifVersion);
        const body = { highlights: [{ text: opts.text, color, note: opts.note }] };
        if (opts.dryRun) return renderDryRun(body, undefined, cmd);
        await render(
          await client(cmd).request({
            method: "PUT",
            path: `/raindrop/${intArg(id, "bookmark-id")}`,
            body,
            operationName: "highlight.add",
          }),
          "Added highlight",
          rootOptions(cmd),
        );
      }),
    );
  h.command("update")
    .argument("<bookmark-id>")
    .argument("<highlight-id>")
    .option("--text <text>")
    .option("--color <color>")
    .option("--note <note>")
    .option("--if-version <lastUpdate>")
    .option("--dry-run")
    .action(
      withErrors(async (id, highlightId, opts, cmd) => {
        if (opts.text === "" || (opts.text == null && opts.color == null && opts.note == null))
          throw new CLIError({
            code: "invalid_highlight_update",
            message:
              "Specify a non-empty --text, --color or --note. Use highlight delete to remove it.",
            exitCode: ExitCode.Usage,
          });
        const current: any = await client(cmd).request({
          method: "GET",
          path: `/raindrop/${intArg(id, "bookmark-id")}`,
          operationName: "bookmark.get",
        });
        const item = pickItem(current, "item", "raindrop");
        assertIfVersion(item, opts.ifVersion);
        const color =
          opts.color === undefined
            ? undefined
            : validateEnum(
                opts.color,
                highlightColors,
                "color",
                "raindrop highlight update 123 abc --color green",
              );
        const body = {
          highlights: [{ _id: highlightId, text: opts.text, color, note: opts.note }],
        };
        if (opts.dryRun) return renderDryRun(body, undefined, cmd);
        await render(
          await client(cmd).request({
            method: "PUT",
            path: `/raindrop/${intArg(id, "bookmark-id")}`,
            body,
            operationName: "highlight.update",
          }),
          "Updated highlight",
          rootOptions(cmd),
        );
      }),
    );
  h.command("delete")
    .argument("<bookmark-id>")
    .argument("<highlight-id>")
    .option("--force")
    .option("--if-version <lastUpdate>")
    .option("--dry-run")
    .action(
      withErrors(async (id, highlightId, opts, cmd) => {
        if (!opts.dryRun) requireForce(opts.force, "highlight delete");
        const current: any = await client(cmd).request({
          method: "GET",
          path: `/raindrop/${intArg(id, "bookmark-id")}`,
          operationName: "bookmark.get",
        });
        const item = pickItem(current, "item", "raindrop");
        assertIfVersion(item, opts.ifVersion);
        const body = { highlights: [{ _id: highlightId, text: "" }] };
        if (opts.dryRun) return renderDryRun(body, undefined, cmd);
        await render(
          await client(cmd).request({
            method: "PUT",
            path: `/raindrop/${intArg(id, "bookmark-id")}`,
            body,
            operationName: "highlight.delete",
          }),
          "Deleted highlight",
          rootOptions(cmd),
        );
      }),
    );
}
