import { afterEach, beforeEach, expect, it } from "vitest";
import { runCli } from "./helpers/run-cli.js";
import { createMockServer, type MockServer } from "./helpers/mock-server.js";

let server: MockServer;
beforeEach(async () => {
  server = await createMockServer();
});
afterEach(async () => {
  await server.close();
});
function run(...args: string[]) {
  return runCli(["--base-url", server.url, ...args], { env: { RAINDROP_ACCESS_TOKEN: "mock" } });
}

it.each([
  ["drop", "Inbox", -1],
  ["bookmark", "unsorted", -1],
  ["drops", "deleted", -99],
  ["bookmark", "Trash", -99],
  ["drop", "all", 0],
] as const)("maps %s list --collection %s to the original API scope", async (group, name, id) => {
  server.addRoute({
    method: "GET",
    path: `/raindrops/${id}`,
    body: { items: [{ _id: 1 }], count: 1 },
  });
  const result = await run(group, "list", "--collection", name, "--sort", "-sort");
  expect(result.code, result.stderr).toBe(0);
  expect(JSON.parse(result.stdout)).toMatchObject({
    items: [{ _id: 1 }],
    count: 1,
    page: 0,
    truncated: false,
  });
  expect(new URL(server.requests[0]!.url, server.url).searchParams.get("sort")).toBe("-sort");
});

it("preserves the original JSON scope labels and rejects aliases as bookmark IDs", async () => {
  const result = await run(
    "drop",
    "add",
    "https://example.com",
    "--collection",
    "inbox",
    "--dry-run",
  );
  expect(JSON.parse(result.stdout)).toMatchObject({
    target: { collection_id: -1, collection_title: "Unsorted" },
    request: { collection: { $id: -1 } },
  });
  expect((await run("drop", "get", "inbox")).code).toBe(2);
  expect(
    (await run("drop", "bulk-delete", "--collection", "all", "--ids", "42", "--dry-run")).code,
  ).toBe(2);
  expect((await run("collection", "empty-deleted")).code).not.toBe(0);
  expect(server.requests).toHaveLength(0);
});

it("uses the same collection mapping for defaults, highlights, export and moves", async () => {
  server.addRoute({ method: "GET", path: "/highlights/-1", body: { items: [] } });
  server.addRoute({ method: "GET", path: "/raindrops/-99/export.csv", body: "link,title" });
  expect((await run("highlight", "list", "--collection", "Inbox")).code).toBe(0);
  expect((await run("export", "bookmarks", "Deleted", "csv", "--deliver", "stdout")).code).toBe(0);
  const preview = await run(
    "drop",
    "bulk-update",
    "--ids",
    "10",
    "--collection",
    "42",
    "--to",
    "inbox",
    "--dry-run",
  );
  expect(JSON.parse(preview.stdout).request.collection).toEqual({ $id: -1 });
  const cfg = await run("config", "set", "default_collection", "Inbox");
  expect(JSON.parse(cfg.stdout).value).toBe(-1);
});

it("returns the collection tree without user groups", async () => {
  server.addRoute({ method: "GET", path: "/user", body: { user: { _id: 1 } } });
  server.addRoute({
    method: "GET",
    path: "/collections/childrens",
    body: { items: [{ _id: 4, title: "Child", parent: { $id: 3 } }] },
  });
  server.addRoute({
    method: "GET",
    path: "/collections",
    body: { items: [{ _id: 3, title: "Root" }] },
  });
  const tree = await run("collection", "tree", "--human");
  expect(tree.code, tree.stderr).toBe(0);
  expect(tree.stdout).toContain("Root");
  expect(tree.stdout).toContain("Child");
});

it("resolves aliases in agent context, schemas and shell completion without renaming command IDs", async () => {
  const context = JSON.parse((await run("agent-context", "--command", "drops.search")).stdout);
  expect(Object.keys(context.commands)).toEqual(["bookmark.search"]);
  expect(context.command_aliases["drop.search"]).toBe("bookmark.search");
  expect(context.valid_values.system_collection_aliases).toMatchObject({ inbox: -1, deleted: -99 });
  expect(context.valid_values.system_collections["-99"]).toBe("Trash");
  expect(JSON.parse((await run("drop", "get", "--request-schema")).stdout).command).toBe(
    "bookmark.get",
  );
  expect((await run("completion", "bash")).stdout).toContain("'drop search')");
});
