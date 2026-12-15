import { Command } from "commander";
import { CLIError, ExitCode } from "../core/errors.js";
import { table } from "../core/output.js";
import { requireForce } from "../core/validators.js";
import { rootOptions, pickList, render, withErrors, client } from "./shared.js";
import { resolveCollectionArg } from "./mutations.js";

export function registerTags(program: Command): void {
  const t = program.command("tag").description("Tag operations");
  t.command("list")
    .option("--collection <id>")
    .action(
      withErrors(async (opts, cmd) => {
        const id = await resolveCollectionArg(opts, cmd, 0);
        const r: any = await client(cmd).request({
          method: "GET",
          path: `/tags/${id}`,
          operationName: "tag.list",
        });
        await render(
          r,
          table(
            pickList(r, "items", "tags").map((x) =>
              typeof x === "string" ? { tag: x } : { tag: x.tag ?? x._id, count: x.count },
            ),
            ["tag", "count"],
          ),
          rootOptions(cmd),
        );
      }),
    );
  t.command("rename")
    .argument("<old>")
    .argument("<new>")
    .option("--collection <id>")
    .action(
      withErrors(async (oldName, newName, opts, cmd) => {
        validateTagName(oldName, "<old>");
        validateTagName(newName, "<new>");
        if (oldName === newName)
          throw new CLIError({
            code: "tag_rename_identical",
            message: "Old and new tag names must differ",
            usage: "raindrop tag rename old-name new-name --collection 0",
            exitCode: ExitCode.Usage,
          });
        await render(
          await client(cmd).request({
            method: "PUT",
            path: `/tags/${await resolveCollectionArg(opts, cmd, 0)}`,
            body: { tags: [oldName], replace: newName },
            operationName: "tag.rename",
          }),
          "Renamed tag",
          rootOptions(cmd),
        );
      }),
    );
  t.command("merge")
    .option("--force")
    .argument("<new>")
    .argument("<old...>")
    .option("--collection <id>")
    .action(
      withErrors(async (newName, oldTags, opts, cmd) => {
        validateTagName(newName, "<new>");
        for (const tag of oldTags) validateTagName(tag, "<old>");
        if (oldTags.includes(newName))
          throw new CLIError({
            code: "tag_merge_includes_target",
            message: "Cannot merge a tag into itself",
            usage: "raindrop tag merge new old-a old-b --collection 0 --force",
            exitCode: ExitCode.Usage,
          });
        requireForce(opts.force, "tag merge");
        await render(
          await client(cmd).request({
            method: "PUT",
            path: `/tags/${await resolveCollectionArg(opts, cmd, 0)}`,
            body: { tags: oldTags, replace: newName },
            operationName: "tag.merge",
          }),
          "Merged tags",
          rootOptions(cmd),
        );
      }),
    );
  t.command("delete")
    .argument("<tags...>")
    .option("--collection <id>")
    .option("--force")
    .action(
      withErrors(async (tags, opts, cmd) => {
        requireForce(opts.force, "tag delete");
        await render(
          await client(cmd).request({
            method: "DELETE",
            path: `/tags/${await resolveCollectionArg(opts, cmd, 0)}`,
            body: { tags },
            operationName: "tag.delete",
          }),
          "Deleted tag(s)",
          rootOptions(cmd),
        );
      }),
    );
}

export function registerFilter(program: Command): void {
  program
    .command("filter")
    .description("Filter operations")
    .command("get")
    .option("--collection <id>")
    .option("--search <query>")
    .option("--tags-sort <sort>")
    .action(
      withErrors(async (opts, cmd) =>
        render(
          await client(cmd).request({
            method: "GET",
            path: `/filters/${await resolveCollectionArg(opts, cmd, 0)}`,
            query: { search: opts.search, tagsSort: opts.tagsSort },
            operationName: "filter.get",
          }),
          "Filters",
          rootOptions(cmd),
        ),
      ),
    );
}

function validateTagName(value: string, label: string): void {
  if (typeof value !== "string" || value.trim() === "")
    throw new CLIError({
      code: "invalid_tag",
      message: `${label} must be a non-empty tag name`,
      usage: "raindrop tag rename old-name new-name --collection 0",
      exitCode: ExitCode.Usage,
    });
}
