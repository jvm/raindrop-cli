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
  return runCli(["--base-url", server.url, "bookmark", ...args], {
    env: { RAINDROP_ACCESS_TOKEN: "mock" },
  });
}

it("keeps quoted tags and nested scope across pages", async () => {
  for (const _id of [1, 2])
    server.addRoute({
      method: "GET",
      path: "/raindrops/7",
      once: true,
      body: { items: [{ _id }], count: 2 },
    });
  const result = await run(
    "search",
    "typescript",
    "--tag",
    "development",
    "--tag",
    "web tools",
    "--nested",
    "--collection",
    "7",
    "--all",
    "--limit",
    "1",
    "--match-any",
  );
  expect(result.code, result.stderr).toBe(0);
  expect(server.requests).toHaveLength(2);
  for (const { url } of server.requests) {
    const q = new URL(url, server.url).searchParams;
    expect(q.get("nested")).toBe("true");
    expect(q.get("search")).toBe('typescript #development #"web tools" match:OR');
  }
});

it("supports filter-only searches and leaves nested off by default", async () => {
  server.addRoute({ method: "GET", path: "/raindrops/0", body: { items: [] } });
  const result = await run(
    "search",
    "--untagged",
    "--updated-since",
    "2026-12-01",
    "--type",
    "article",
  );
  expect(result.code, result.stderr).toBe(0);
  const q = new URL(server.requests[0]!.url, server.url).searchParams;
  expect(q.has("nested")).toBe(false);
  expect(q.get("search")).toBe("notag:true type:article lastUpdate:>2026-12-01");
});

it.each([
  [],
  ["--updated-since", "2026-02-29"],
  ["--tag", 'bad"tag'],
  ["--untagged", "--tag", "a"],
])("rejects invalid filters before network access (%#)", async (...args: string[]) => {
  expect((await run("search", ...args)).code).not.toBe(0);
  expect(server.requests).toHaveLength(0);
});
