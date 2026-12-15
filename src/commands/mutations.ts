import { Command } from "commander";
import { resolveRuntime } from "../core/config.js";
import { CLIError, ExitCode, redact } from "../core/errors.js";
import { safeText } from "../core/output.js";
import { collectionArg } from "../core/validators.js";
import { rootOptions, pickList, pickItem, pickModified, render, client } from "./shared.js";

const collectionTitleCache = new Map<number, string>();

async function lookupCollectionTitle(
  cmd: Command | undefined,
  collectionId: number,
): Promise<string | undefined> {
  if (collectionTitleCache.has(collectionId)) return collectionTitleCache.get(collectionId);
  if (collectionId === 0) {
    collectionTitleCache.set(collectionId, "All bookmarks");
    return "All bookmarks";
  }
  if (collectionId === -1) {
    collectionTitleCache.set(collectionId, "Unsorted");
    return "Unsorted";
  }
  if (collectionId === -99) {
    collectionTitleCache.set(collectionId, "Trash");
    return "Trash";
  }
  try {
    const response: any = await client(cmd).request({
      method: "GET",
      path: `/collection/${collectionId}`,
      operationName: "collection.get",
    });
    const item = pickItem(response, "item", "collection");
    const title = typeof item?.title === "string" ? item.title : undefined;
    if (title) collectionTitleCache.set(collectionId, title);
    return title;
  } catch {
    return undefined;
  }
}

export async function resolveMutationScope(
  cmd: Command | undefined,
  collectionId?: number,
): Promise<{
  profile: string;
  collection_id?: number;
  collection_title?: string;
}> {
  const runtime = await resolveRuntime(rootOptions(cmd));
  const scope: {
    profile: string;
    collection_id?: number;
    collection_title?: string;
  } = { profile: runtime.profile };
  if (collectionId !== undefined) {
    scope.collection_id = collectionId;
    if (runtime.output === "human" || isSystemCollection(collectionId)) {
      const title = await lookupCollectionTitle(cmd, collectionId);
      if (title) scope.collection_title = title;
    }
  }
  return scope;
}

export async function emitScopeHeader(
  scope: { profile: string; collection_id?: number; collection_title?: string },
  cmd: Command | undefined,
): Promise<void> {
  const runtime = await resolveRuntime(rootOptions(cmd));
  if (runtime.output !== "human") return;
  const collection =
    scope.collection_title && scope.collection_id !== undefined
      ? `${scope.collection_title} (${scope.collection_id})`
      : scope.collection_id !== undefined
        ? String(scope.collection_id)
        : undefined;
  const parts = [`profile=${scope.profile}`];
  if (collection) parts.push(`collection=${collection}`);
  process.stderr.write(`-> ${safeText(parts.join(" "))}\n`);
}

export async function resolveCollectionArg(
  opts: any,
  cmd: Command | undefined,
  fallback?: number,
): Promise<number> {
  if (opts.collection !== undefined) return collectionArg(String(opts.collection));
  if (fallback !== undefined) return fallback;
  return (await resolveRuntime(rootOptions(cmd))).default_collection;
}

function isSystemCollection(collectionId: number): boolean {
  return collectionId === 0 || collectionId === -1 || collectionId === -99;
}

export function withScope(value: any, scope: any): any {
  if (!value || typeof value !== "object") return value;
  return { ...value, target: scope };
}

export async function renderDryRun(
  body: unknown,
  scope: any,
  cmd: Command | undefined,
): Promise<void> {
  const value = { result: true, dry_run: true, request: redact(body) };
  await render(
    scope ? withScope(value, scope) : value,
    `Dry run: ${JSON.stringify(value.request)}`,
    rootOptions(cmd),
  );
}

export function assertIfVersion(item: any, expected: string | undefined): void {
  if (!expected) return;
  const current = item?.lastUpdate ?? item?.lastUpdated ?? item?.updated;
  if (current === undefined || current === null)
    throw new CLIError({
      code: "version_unknown",
      message: "Bookmark does not expose a comparable version field for --if-version",
      hint: "Omit --if-version, or refresh after the API exposes lastUpdate",
      exitCode: ExitCode.Usage,
    });
  if (String(current) !== String(expected))
    throw new CLIError({
      code: "version_mismatch",
      message: `Bookmark version ${String(current)} does not match --if-version ${String(expected)}`,
      hint: "Re-fetch the bookmark and rerun with the latest --if-version",
      exitCode: ExitCode.Usage,
    });
}

export function markPartial(response: any, expected: number, kind: "create" | "modify"): any {
  if (!response || typeof response !== "object") return response;
  const items = pickList(response, "items", "raindrops");
  const itemsLen = items.length || undefined;
  const modified = pickModified(response);
  const actual = kind === "create" ? (itemsLen ?? modified) : (modified ?? itemsLen);
  if (typeof actual === "number" && Number.isFinite(actual) && actual < expected) {
    process.exitCode = ExitCode.Partial;
    return {
      ...response,
      partial: true,
      expected_count: expected,
      modified_count: actual,
    };
  }
  return response;
}
