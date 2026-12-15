import type { Command, OptionValues } from "commander";
import { CLIError, ExitCode } from "../core/errors.js";
import { pageOptions } from "../core/pages.js";
import { bookmarkTypes, validateEnum } from "../core/validators.js";
import { collect } from "./shared.js";

export function searchOptions(cmd: Command) {
  return pageOptions(cmd)
    .option("--sort <sort>")
    .option("--nested", "include bookmarks from descendant collections")
    .option("--tag <name>", "match a tag", collect)
    .option("--untagged", "only bookmarks without tags")
    .option("--favorite", "only favorite bookmarks")
    .option("--has-reminder", "only bookmarks with a reminder")
    .option("--has-highlights", "only bookmarks with highlights")
    .option("--type <type>", "filter by content type")
    .option("--updated-since <date>", "updated after YYYY-MM-DD")
    .option("--created-since <date>", "created after YYYY-MM-DD")
    .option("--match-any", "match any search term instead of all terms");
}

function invalid(message: string): never {
  throw new CLIError({ code: "invalid_search", message, exitCode: ExitCode.Usage });
}

export function searchExpression(opts: OptionValues): string | undefined {
  const terms: string[] = [];
  if (opts.search?.trim()) terms.push(opts.search);
  if (opts.tag && opts.untagged) invalid("Choose --tag or --untagged");
  for (const tag of opts.tag ?? []) {
    if (!tag.trim() || /["\\\p{Cc}]/u.test(tag))
      invalid("Tags cannot be empty or contain quotes, backslashes or control characters");
    terms.push(/\s/.test(tag) ? `#"${tag}"` : `#${tag}`);
  }
  if (opts.untagged) terms.push("notag:true");
  if (opts.favorite) terms.push("❤️");
  if (opts.hasReminder) terms.push("reminder:true");
  if (opts.hasHighlights) terms.push("highlights:true");
  if (opts.type !== undefined) {
    validateEnum(opts.type, bookmarkTypes, "type", "raindrop bookmark search --type article");
    terms.push(`type:${opts.type}`);
  }
  for (const [field, date] of [
    ["lastUpdate", opts.updatedSince],
    ["created", opts.createdSince],
  ]) {
    if (date === undefined) continue;
    if (!validDay(date)) invalid("Expected a valid calendar date (YYYY-MM-DD)");
    terms.push(`${field}:>${date}`);
  }
  if (opts.matchAny) {
    if (!terms.length) invalid("--match-any requires a query or filters");
    terms.push("match:OR");
  }
  return terms.length ? terms.join(" ") : undefined;
}

export function validDay(date: string): boolean {
  return (
    /^\d{4}-\d{2}-\d{2}$/.test(date) &&
    Number.isFinite(Date.parse(date)) &&
    new Date(date).toISOString().startsWith(date)
  );
}
