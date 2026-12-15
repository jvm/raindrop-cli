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
  return runCli(["--base-url", server.url, "library", ...args], {
    env: { RAINDROP_ACCESS_TOKEN: "mock" },
  });
}

it("reports unavailable counts separately from zero", async () => {
  server.addRoute({
    method: "GET",
    path: "/filters/0",
    body: { duplicates: { count: 2 }, notag: { count: 0 } },
  });
  expect(JSON.parse((await run("check")).stdout).counts).toEqual({
    duplicates: 2,
    untagged: 0,
    broken: null,
  });
});

it.each([
  ["broken", "broken:true"],
  ["duplicates", "duplicate:true"],
])("uses server-side %s detection", async (name, search) => {
  server.addRoute({ method: "GET", path: "/raindrops/4", body: { items: [{ _id: 12 }] } });
  const res = await run(name, "--collection", "4", "--nested", "--ndjson");
  expect(JSON.parse(res.stdout)).toEqual({ _id: 12 });
  const q = new URL(server.requests[0]!.url, server.url).searchParams;
  expect(q.get("search")).toBe(search);
  expect(q.get("nested")).toBe("true");
});

const row = {
  _id: 12,
  title: "name",
  lastUpdate: "2026-03-01T10:00:00Z",
  tags: ["a"],
  collection: { $id: -1 },
};
it("previews, checks scope and applies only reviewed fields with approval", async () => {
  server.addRoute({ method: "GET", path: "/raindrops/-1", body: { items: [row] } });
  server.addRoute({
    method: "GET",
    path: "/raindrop/12/suggest",
    body: { item: { collections: [{ $id: 4 }], tags: ["a", "b"] } },
  });
  server.addRoute({ method: "GET", path: "/raindrop/12", body: { item: row } });
  server.addRoute({ method: "PUT", path: "/raindrop/12" });
  const preview = await run("organize", "--dry-run");
  const plan = JSON.parse(preview.stdout);
  expect(plan.items[0]).toMatchObject({ to: 4, tags: ["b"] });
  const args = ["apply", "--data", preview.stdout];
  expect((await run(...args)).code).toBe(2);
  expect((await run(...args, "--dry-run", "--force")).code).toBe(0);
  expect(server.requests.every((r) => r.method === "GET")).toBe(true);
  expect((await run(...args, "--force")).code).toBe(0);
  expect(server.requests.at(-1)?.body).toEqual({ collection: { $id: 4 }, tags: ["a", "b"] });
});

it("checks all versions before any writes", async () => {
  server.addRoute({ method: "GET", path: "/raindrop/12", body: { item: row } });
  server.addRoute({
    method: "GET",
    path: "/raindrop/13",
    body: { item: { ...row, _id: 13, lastUpdate: "changed" } },
  });
  const plan = {
    target: { collection_id: -1, profile: "default" },
    items: [
      { ...row, to: 4 },
      { ...row, _id: 13, to: 4 },
    ],
  };
  const result = await run("apply", "--data", JSON.stringify(plan), "--force");
  expect(JSON.parse(result.stderr).error.code).toBe("version_mismatch");
  expect(server.requests.every((r) => r.method === "GET")).toBe(true);
});

it("reports confirmed IDs when a later write fails", async () => {
  const items = [12, 13, 14].map((_id) => ({ ...row, _id, to: 4 }));
  for (const item of items) {
    server.addRoute({ method: "GET", path: `/raindrop/${item._id}`, body: { item } });
    server.addRoute({
      method: "PUT",
      path: `/raindrop/${item._id}`,
      status: item._id === 13 ? 409 : 200,
    });
  }
  const plan = { target: { collection_id: -1, profile: "default" }, items };
  const result = await run("apply", "--data", JSON.stringify(plan), "--force");
  expect(result.code).toBe(6);
  expect(JSON.parse(result.stderr).error.details).toEqual({ applied: [12], failed: 13 });
  expect(server.requests.filter((r) => r.method === "PUT")).toHaveLength(2);
});
