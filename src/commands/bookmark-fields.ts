import type { Command, OptionValues } from "commander";
import { CLIError, ExitCode } from "../core/errors.js";
import { validDay } from "./search.js";
import { collectionArg } from "../core/validators.js";
import { pickItem, pickList } from "./shared.js";

export function metadataOptions(command: Command) {
  return command
    .option("--note <text>", "bookmark note")
    .option("--excerpt <text>", "bookmark description")
    .option("--created <date>", "saved date (YYYY-MM-DD or ISO timestamp with timezone)")
    .option("--reminder <time>", "ISO timestamp with timezone, or off to clear");
}

function timestamp(input: string, field: string): string {
  const day = input.slice(0, 10);
  const time = Date.parse(input);
  if (
    !validDay(day) ||
    !Number.isFinite(time) ||
    (!(field === "created" && input === day) &&
      !/^T\d\d:\d\d(?:|:\d\d|:\d\d\.\d{1,3})(?:Z|[+-]\d\d:\d\d)$/.test(input.slice(10)))
  )
    throw new CLIError({
      code: "invalid_date",
      message: `Invalid --${field}; use an ISO timestamp with timezone`,
      exitCode: ExitCode.Usage,
    });
  return new Date(time).toISOString();
}

export function bookmarkMetadata(opts: OptionValues) {
  return {
    note: opts.note,
    excerpt: opts.excerpt,
    created: opts.created === undefined ? undefined : timestamp(opts.created, "created"),
    reminder:
      opts.reminder === undefined
        ? undefined
        : opts.reminder === "off"
          ? {}
          : { date: timestamp(opts.reminder, "reminder") },
  };
}

export function destination(value: string) {
  const id = collectionArg(value, "destination collection");
  if (id !== -1 && id <= 0)
    throw new CLIError({
      code: "invalid_collection",
      message: "Choose a collection ID or -1 (Inbox)",
      exitCode: ExitCode.Usage,
    });
  return { $id: id };
}

export function suggestionFields(response: unknown) {
  const item = pickItem(response, "item");
  return {
    collections: pickList(item, "collections")
      .map((c) => c?.$id ?? c?._id ?? c)
      .filter(Number.isSafeInteger),
    tags: pickList(item, "tags").filter((t) => typeof t === "string"),
    new_tags: pickList(item, "new_tags").filter((t) => typeof t === "string"),
  };
}
