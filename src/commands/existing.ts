import type { ApiClient } from "../core/client.js";
import { CLIError } from "../core/errors.js";

// Check one URL at a time: v1 returns a list of IDs, not a URL → ID mapping.
export async function existingBookmark(api: ApiClient, url: string): Promise<unknown> {
  const response = (await api.request({
    method: "POST",
    path: "/import/url/exists",
    body: { urls: [url] },
    operationName: "import.exists",
  })) as {
    ids?: (number | string)[];
    item?: Match;
    items?: Match[];
    duplicates?: Match[];
    result?: boolean | Record<string, Match>;
  };
  const values = [
    response.item,
    ...(response.items ?? []),
    ...(response.duplicates ?? []),
    ...(response.result && typeof response.result === "object"
      ? Object.values(response.result)
      : []),
  ];
  const match = values.find(
    (x) => x && ((x.link ?? x.url) === url || (x._id && !x.link && !x.url)),
  );
  if (match) return match;
  const id = response.ids?.[0];
  if (id != null) return { _id: id, link: url };
  // An ambiguous response is not proof that the URL is new.
  if (
    response.result === false ||
    [response.ids, response.items, response.duplicates].some(
      (list) => Array.isArray(list) && list.length === 0,
    )
  )
    return;
  throw new CLIError({
    code: "duplicate_check_failed",
    message: "Raindrop did not confirm whether the URL already exists",
    hint: "Inspect the URL with raindrop import exists before retrying",
  });
}

type Match = { _id?: number | string; link?: string; url?: string };
