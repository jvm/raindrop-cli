import { beforeEach, afterEach, expect, it } from "vitest";
import { createMockServer, type MockServer } from "./helpers/mock-server.js";
import { runCli } from "./helpers/run-cli.js";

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

it("normalizes timestamps, clears a note and preserves JSON fields", async () => {
  const res = await run(
    "bookmark",
    "update",
    "9",
    "--note",
    "",
    "--created",
    "2026-03-01",
    "--reminder",
    "2027-01-01T10:00+02:00",
    "--data",
    '{"note":"old","excerpt":"original"}',
    "--dry-run",
  );
  expect(JSON.parse(res.stdout).request).toEqual({
    note: "",
    excerpt: "original",
    created: "2026-03-01T00:00:00.000Z",
    reminder: { date: "2027-01-01T08:00:00.000Z" },
  });
  const add = await run(
    "bookmark",
    "add",
    "https://example.org",
    "--reminder",
    "2027-02-29",
    "--dry-run",
  );
  expect(add.code).toBe(2);
  expect(server.requests).toHaveLength(0);
});

it("previews collection moves and combines a move with bulk tags", async () => {
  const result = await run("collection", "update", "11", "--parent", "9", "--dry-run");
  expect(JSON.parse(result.stdout).request).toEqual({ parent: { $id: 9 } });
  const bulk = await run(
    "bookmark",
    "bulk-update",
    "--collection",
    "11",
    "--ids",
    "3,4",
    "--to",
    "9",
    "--tag",
    "a",
    "--tag",
    "b",
    "--dry-run",
  );
  expect(JSON.parse(bulk.stdout).request).toEqual({
    collection: { $id: 9 },
    ids: [3, 4],
    tags: ["a", "b"],
  });
  expect(server.requests).toHaveLength(0);
});

it("shows suggestion details without replacing the API response", async () => {
  const item = { collections: [{ $id: 87 }], tags: ["existing"], new_tags: ["new"] };
  server.addRoute({ method: "GET", path: "/raindrop/8/suggest", body: { item } });
  expect((await run("--human", "bookmark", "suggest", "8")).stdout).toContain("collections: 87");
  expect(JSON.parse((await run("bookmark", "suggest", "8")).stdout)).toEqual({ item });
});

it("flattens folders and skips saved and repeated links before import", async () => {
  const saved = { link: "https://example.org/" };
  const fresh = { link: "https://example.net/", title: "one", collection: { $id: 88 } };
  const data = JSON.stringify({
    items: [{ folders: [{ bookmarks: [fresh, fresh] }], bookmarks: [saved] }],
  });
  const args = ["import", "bookmarks", "--data", data, "--collection", "9"];
  for (let i = 0; i < 2; i++)
    for (const ids of [[1], []])
      server.addRoute({
        method: "POST",
        path: "/import/url/exists",
        body: { result: !!ids.length, ids },
        once: true,
      });
  const preview = await run(...args, "--dry-run");
  expect(JSON.parse(preview.stdout)).toMatchObject({
    planned: 1,
    skipped: [{ reason: "existing" }, { reason: "repeated" }],
  });
  expect(server.requests).toHaveLength(2);
  server.addRoute({ method: "POST", path: "/raindrops", body: { items: [{ _id: 12 }] } });
  expect((await run(...args)).code).toBe(0);
  expect(server.requests.at(-1)?.body).toEqual({ items: [{ ...fresh, collection: { $id: 9 } }] });
});

it("does not claim complete success for a partial import", async () => {
  server.addRoute({ method: "POST", path: "/import/url/exists", body: { ids: [] } });
  server.addRoute({ method: "POST", path: "/raindrops", body: { items: [] } });
  const result = await run(
    "import",
    "bookmarks",
    "--data",
    '{"items":[{"link":"https://example.org"}]}',
    "--collection",
    "9",
  );
  expect(result.code).toBe(6);
  expect(JSON.parse(result.stderr).error.details).toMatchObject({ confirmed: 0, planned: 1 });
});
