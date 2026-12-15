import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { backoffMs } from "../src/core/client.js";
import { createMockServer, type MockServer } from "./helpers/mock-server.js";
import { runCli } from "./helpers/run-cli.js";

// Shapes from developer.raindrop.io/v1/{tags,import,highlights,backups,export}.
let server: MockServer;
let dir: string;
const env = { RAINDROP_ACCESS_TOKEN: randomUUID() };
beforeEach(async () => {
  server = await createMockServer();
  dir = await mkdtemp(join(tmpdir(), "rd-contract-"));
});
afterEach(async () => {
  vi.useRealTimers();
  await server.close();
  await rm(dir, { recursive: true, force: true });
});
async function run(...args: string[]) {
  const result = await runCli(["--base-url", server.url, ...args], { configDir: dir, env });
  expect(result.code, result.stderr).toBe(0);
  return result.stdout;
}

it("uses the source tag array, replacement name and tag _id", async () => {
  server.addRoute({ method: "PUT", path: "/tags/9" });
  server.addRoute({
    method: "GET",
    path: "/tags/9",
    body: { items: [{ _id: "api", count: 100 }] },
  });
  await run("tag", "rename", "old", "new", "--collection", "9");
  expect(server.requests[0]?.body).toEqual({ tags: ["old"], replace: "new" });
  expect(await run("--human", "tag", "list", "--collection", "9")).toMatch(/api\s+100/);
});

it.each([{ ids: [3322, 12323] }, { duplicates: [{ link: "https://example.org/", _id: 3322 }] }])(
  "avoids a second save for a positive existence check (%#)",
  async (body) => {
    server.addRoute({
      method: "POST",
      path: "/import/url/exists",
      body: { result: true, ...body },
    });
    const result = JSON.parse(await run("bookmark", "add", "https://example.org/"));
    expect(result).toMatchObject({ existing: true, item: { _id: 3322 } });
    expect(server.requests).toHaveLength(1);
  },
);

it("does not create after an inconclusive existence check", async () => {
  server.addRoute({ method: "POST", path: "/import/url/exists", body: { result: true } });
  const result = await runCli(
    ["--base-url", server.url, "bookmark", "add", "https://example.org/"],
    { configDir: dir, env },
  );
  expect(JSON.parse(result.stderr).error.code).toBe("duplicate_check_failed");
  expect(server.requests).toHaveLength(1);
});

it("sends a single highlight delta and only deletes by explicit empty text", async () => {
  const path = "/raindrop/123";
  server.addRoute({
    method: "GET",
    path,
    body: { item: { highlights: [{ _id: "A" }, { _id: "B" }] } },
  });
  server.addRoute({ method: "PUT", path });
  await run("highlight", "add", "123", "--text", "quote");
  await run("highlight", "update", "123", "A", "--note", "");
  await run("highlight", "delete", "123", "A", "--force");
  expect(server.requests.filter((r) => r.method === "PUT").map((r) => r.body)).toEqual([
    { highlights: [{ text: "quote", color: "yellow" }] },
    { highlights: [{ _id: "A", note: "" }] },
    { highlights: [{ _id: "A", text: "" }] },
  ]);
});

it("waits for a different alphanumeric backup ID", async () => {
  const old = "659d42a35ffbb2eb5ae1cb86";
  for (const _id of [old, old, "659d42a35ffbb2eb5ae1cb87"])
    server.addRoute({ method: "GET", path: "/backups", body: { items: [{ _id }] }, once: true });
  server.addRoute({ method: "GET", path: "/backup" });
  const result = JSON.parse(
    await run("backup", "generate", "--wait", "--poll-interval", "5ms", "--timeout", "2s"),
  );
  expect(result.backup_id).toBe("659d42a35ffbb2eb5ae1cb87");
});

it("posts Netscape files under the import field", async () => {
  server.addRoute({ method: "POST", path: "/import/file", body: { items: [] } });
  const path = join(dir, "test.html");
  await writeFile(path, "<!DOCTYPE NETSCAPE-Bookmark-file-1>");
  await run("import", "parse-file", "--file", path);
  expect(server.requests[0]?.body).toContain('name="import"; filename="test.html"');
});

it("keeps non-UTF8 ZIP bytes intact on stdout and webhooks", async () => {
  const bytes = Buffer.from([80, 75, 3, 4, 0, 254, 255, 128]);
  server.addRoute({ method: "GET", path: "/raindrops/0/export.zip", body: bytes });
  const args = ["--base-url", server.url, "export", "bookmarks", "0", "zip"];
  const { stdout } = await promisify(execFile)(process.execPath, ["dist/cli.js", ...args], {
    encoding: "buffer",
    env: { ...env, HOME: dir, RAINDROP_CONFIG_DIR: dir, RAINDROP_TELEMETRY: "0" },
  });
  expect(stdout.equals(bytes)).toBe(true);
  server.addRoute({ method: "POST", path: "/hook" });
  await run(...args.slice(2), "--deliver", `webhook:${server.url}/hook`, "--allow-private-webhook");
  expect(server.requests.at(-1)?.headers["content-type"]).toBe("application/zip");
  expect(server.requests.at(-1)?.body).toEqual(bytes);
});

it("converts UTC epoch seconds, honors retry-after and limits excessive delays", () => {
  vi.useFakeTimers();
  vi.setSystemTime(1_800_000_000_000);
  const wait = (headers: Record<string, string>) =>
    backoffMs(0, new Response(null, { status: 429, headers }));
  expect(wait({ "X-RateLimit-Reset": "1800000008" })).toBe(8000);
  expect(wait({ "Retry-After": "3" })).toBe(3000);
  expect(wait({ "X-RateLimit-Reset": "1900000000" })).toBe(120000);
});
