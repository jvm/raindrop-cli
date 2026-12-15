import { afterEach, beforeEach, expect, it } from "vitest";
import { createMockServer, type MockServer } from "./helpers/mock-server.js";
import { runCli } from "./helpers/run-cli.js";

let server: MockServer;
beforeEach(async () => {
  server = await createMockServer();
});
afterEach(async () => {
  await server.close();
});

function run(...argv: string[]) {
  return runCli(["--base-url", server.url, ...argv], { env: { RAINDROP_ACCESS_TOKEN: "test" } });
}

function page(body: unknown, status = 200) {
  server.addRoute({ method: "GET", path: "/", body, status, once: true });
}

it("keeps the default bounded and honors configured page size", async () => {
  page({ count: 20, items: [{ _id: 1 }] });
  const result = await runCli(["bookmark", "list"], {
    env: {
      RAINDROP_BASE_URL: server.url,
      RAINDROP_ACCESS_TOKEN: "test",
      RAINDROP_DEFAULT_LIMIT: "1",
    },
  });
  expect(JSON.parse(result.stdout)).toMatchObject({
    page: 0,
    perpage: 1,
    truncated: true,
    next_page: 1,
  });
  expect(server.requests.length).toBe(1);
});

it("collects remaining pages and preserves the query, filters and unknown metadata", async () => {
  page({ count: 3, raindrops: [{ _id: 2, title: "A", other: "hide" }], custom: true });
  page({ count: 3, raindrops: [{ _id: 3, title: "B", other: "hide" }] });
  const result = await run(
    "bookmark",
    "search",
    "notes",
    "--all",
    "--fields",
    "title,_id",
    "--limit",
    "1",
    "--page",
    "1",
    "--collection",
    "7",
    "--sort",
    "title",
    "--compact",
  );
  expect(result.code).toBe(0);
  expect(result.stdout.trim().split("\n")).toHaveLength(1);
  const items = [
    { _id: 2, title: "A" },
    { _id: 3, title: "B" },
  ];
  const parsed = JSON.parse(result.stdout);
  expect(parsed).toMatchObject({
    items,
    raindrops: items,
    count: 3,
    truncated: false,
    custom: true,
  });
  expect(result.stdout).not.toContain("hide");
  expect(server.requests.map((r) => r.url)).toEqual([
    "/raindrops/7?sort=title&search=notes&page=1&perpage=1",
    "/raindrops/7?sort=title&search=notes&page=2&perpage=1",
  ]);
});

it("streams projected highlight rows and stops at a short page without a total", async () => {
  page({
    highlights: [
      { _id: 1, text: "a" },
      { _id: 2, text: "b" },
    ],
  });
  page({ highlights: [{ _id: 3, text: "c" }] });
  const result = await run(
    "highlight",
    "list",
    "--all",
    "--limit",
    "2",
    "--fields",
    "text",
    "--ndjson",
  );
  expect(result.stdout).toBe('{"text":"a"}\n{"text":"b"}\n{"text":"c"}\n');
  expect(result.code).toBe(0);
});

it("retains complete NDJSON lines when a subsequent page fails", async () => {
  page({ items: [{ _id: 1 }], count: 2 });
  page({}, 400);
  const result = await run("bookmark", "list", "--all", "--limit", "1", "--ndjson");
  expect(result.code).toBe(1);
  expect(result.stdout).toBe('{"_id":1}\n');
  expect(JSON.parse(result.stderr).error.status).toBe(400);
});

it.each([{ _id: 1 }, { text: "no ID" }])("stops if an API repeats a page: %j", async (row) => {
  page({ items: [row] });
  page({ items: [row] });
  const result = await run("bookmark", "list", "--all", "--limit", "1");
  expect(JSON.parse(result.stderr).error.code).toBe("repeated_page");
  expect(result.stdout).toBe("");
});

it("reports malformed rows before writing the page", async () => {
  page({ items: [{ _id: 1 }, null] });
  const result = await run("bookmark", "list", "--ndjson");
  expect(result.stdout).toBe("");
  expect(JSON.parse(result.stderr).error.code).toBe("invalid_page_response");
});

it("rejects incompatible or malformed flags before requests", async () => {
  for (const flags of [
    ["--page", "-1"],
    ["--fields", "_id,"],
    ["--human", "--ndjson"],
  ]) {
    const result = await run("bookmark", "list", ...flags);
    expect(result.code).toBe(2);
  }
  expect(server.requests.length).toBe(0);
});
