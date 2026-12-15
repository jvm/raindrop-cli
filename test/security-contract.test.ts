import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { fileForm } from "../src/commands/shared.js";
import { createMockServer, type MockServer } from "./helpers/mock-server.js";
import { runCli } from "./helpers/run-cli.js";

let server: MockServer;
let dir: string;
beforeEach(async () => {
  server = await createMockServer();
  dir = await mkdtemp(join(tmpdir(), "raindrop-security-"));
});
afterEach(async () => {
  await server.close();
  await rm(dir, { recursive: true, force: true });
});

function run(argv: string[]) {
  return runCli(argv, {
    configDir: dir,
    env: { RAINDROP_ACCESS_TOKEN: randomUUID(), RAINDROP_TOKEN_URL: `${server.url}/oauth` },
  });
}

it("allows 16 MiB of HTML and rejects larger files on both import paths before upload", async () => {
  const file = join(dir, "bookmarks.html");
  const limit = 16 * 1024 * 1024;
  await writeFile(file, "");
  await truncate(file, limit);
  expect((await fileForm(file, "import")).has("import")).toBe(true);
  await truncate(file, limit + 1);
  for (const command of [["parse-file"], ["bookmarks", "--collection", "1", "--dry-run"]]) {
    const result = await run(["--base-url", server.url, "import", ...command, "--file", file]);
    expect(JSON.parse(result.stderr).error.code).toBe("size_limit");
  }
  expect(server.requests.length).toBe(0);
});

it.each([
  ["jobs", "prune"],
  ["tag", "merge", "new", "old"],
  ["collection", "merge", "1", "2", "--to", "3"],
  [
    "bookmark",
    "bulk-create",
    "-d",
    JSON.stringify({ items: [{ link: "https://example.invalid" }] }),
  ],
  ["bookmark", "bulk-update", "--collection", "1", "--ids", "2,3", "--title", "test"],
])("requires confirmation or a preview for %s %s", async (...args: string[]) => {
  const argv = ["--base-url", server.url, ...args];
  const denied = await run(argv);
  expect(JSON.parse(denied.stderr).error.code).toBe("force_required");
  const preview = await run([...argv, "--dry-run"]);
  expect(JSON.parse(preview.stdout).dry_run).toBe(true);
  expect(server.requests.length).toBe(0);
});

it("rejects deep imports before remote checks and blocks ordinary API redirects", async () => {
  let items: unknown[] = [];
  for (let n = 0; n < 34; n++) items = [{ folders: items }];
  const imported = await run([
    "--base-url",
    server.url,
    "import",
    "bookmarks",
    "--collection",
    "1",
    "--data",
    JSON.stringify({ items }),
  ]);
  expect(JSON.parse(imported.stderr).error.code).toBe("invalid_import");
  server.addRoute({
    method: "GET",
    path: "/user",
    status: 302,
    headers: { location: `${server.url}/other` },
  });
  const result = await run(["--base-url", server.url, "user", "get"]);
  expect(result.code).not.toBe(0);
  expect(server.requests.map((r) => r.url)).toEqual(["/user"]);
});

it("only enables manual redirect handling for the bookmark cache variant", async () => {
  for (const variant of ["cover", "cache"]) {
    const path = `/raindrop/123${variant === "cache" ? "/cache" : "?redirect=cover"}`;
    server.addRoute({
      method: "GET",
      path,
      status: 307,
      headers: { location: `${server.url}/other` },
    });
    const result = await run([
      "--base-url",
      server.url,
      "bookmark",
      "download",
      "123",
      "--variant",
      variant,
      "--output",
      join(dir, variant),
    ]);
    expect(result.code).not.toBe(0);
    expect(JSON.parse(result.stderr).error.code === "download_redirect_blocked").toBe(
      variant === "cache",
    );
  }
  expect(server.requests.map((r) => r.url)).toEqual([
    "/raindrop/123?redirect=cover",
    "/raindrop/123/cache",
  ]);
});

it("blocks cross-origin credentials and honors --no-auth with an ambient token", async () => {
  server.addRoute({ method: "GET", path: "/public" });
  const argv = ["api", "request", "GET", `${server.url}/public`, "--absolute-url"];
  const denied = await run(argv);
  expect(denied.code).toBe(2);
  expect(JSON.parse(denied.stderr).error.code).toBe("untrusted_origin");
  expect(server.requests.length).toBe(0);
  const allowed = await run([...argv, "--no-auth"]);
  expect(allowed.code).toBe(0);
  expect(server.requests.length).toBe(1);
  expect(Boolean(server.requests[0]?.headers.authorization)).toBe(false);
});

it("never falls back to stored credentials after an environment token gets a 401", async () => {
  const profile = {
    access_token: randomUUID(),
    refresh_token: randomUUID(),
    client_secret: randomUUID(),
    client_id: "test",
  };
  await writeFile(
    join(dir, "credentials.json"),
    JSON.stringify({ profiles: { default: profile } }),
    { mode: 0o600 },
  );
  server.addRoute({ method: "GET", path: "/user", status: 401 });
  const result = await run(["--base-url", server.url, "user", "get"]);
  expect(result.code).toBe(3);
  expect(server.requests.map((r) => r.url)).toEqual(["/user"]);
});

it("hides credentials echoed outside secret fields, including response metadata", async () => {
  const token = randomUUID();
  server.addRoute({
    method: "GET",
    path: "/user",
    status: 400,
    body: { diagnostics: [`invalid: ${token}`] },
    headers: { "x-request-id": token, "x-ratelimit-remaining": "0" },
  });
  const result = await runCli(["--base-url", server.url, "user", "get"], {
    env: { RAINDROP_ACCESS_TOKEN: token },
  });
  expect(result.code).toBe(1);
  expect(result.stderr.includes(token)).toBe(false);
  expect(JSON.parse(result.stderr).error.rate_limit.remaining).toBe(0);
});

it("rejects malformed credentials without echoing the header", async () => {
  const token = randomUUID();
  const result = await runCli(["--base-url", server.url, "user", "get"], {
    env: { RAINDROP_ACCESS_TOKEN: `${token}\ninvalid` },
  });
  expect(result.code).toBe(3);
  expect(result.stderr.includes(token)).toBe(false);
  expect(server.requests).toHaveLength(0);
});

it("previews raw DELETE requests without sending or echoing private data", async () => {
  const argv = [
    "api",
    "request",
    "DELETE",
    `${server.url}/private-path`,
    "--absolute-url",
    "--dry-run",
  ];
  expect((await run(argv)).code).toBe(2);
  const preview = await run([...argv, "--no-auth", "--query", "q=private-query", "--force"]);
  expect(preview.code).toBe(0);
  expect(JSON.parse(preview.stdout)).toMatchObject({
    dry_run: true,
    target: { method: "DELETE", origin: server.url, auth: false },
  });
  expect(preview.stdout).not.toContain("private-");
  expect(server.requests).toHaveLength(0);
});

it("does not print query values, paths or opaque error bodies in debug mode", async () => {
  server.server.removeAllListeners("request");
  server.server.on("request", (_, res) => res.writeHead(400).end("private-error-page"));
  const result = await run([
    "--debug",
    "--base-url",
    server.url,
    "api",
    "request",
    "GET",
    "/private-path",
    "--query",
    "q=private-query",
  ]);
  expect(result.code).toBe(1);
  expect(result.stderr).toContain("api.request");
  expect(result.stderr).not.toContain("private-");
});

it("aborts stalled requests with a structured error", async () => {
  server.server.removeAllListeners("request");
  server.server.on("request", () => {});
  const result = await run(["--base-url", server.url, "--request-timeout", "40ms", "user", "get"]);
  expect(result.code).toBe(1);
  expect(JSON.parse(result.stderr).error.code).toBe("request_timeout");
});

it.each(["POST", "PUT", "DELETE"])("does not replay %s on a server error", async (method) => {
  server.addRoute({ method, path: "/resource", status: 503, once: true });
  server.addRoute({ method, path: "/resource" });
  const result = await run([
    "--base-url",
    server.url,
    "api",
    "request",
    method,
    "/resource",
    "--force",
  ]);
  expect(result.code).toBe(1);
  expect(server.requests.length).toBe(1);
});

it("validates backup options before any request and never retries the GET trigger", async () => {
  const argv = ["--base-url", server.url, "backup", "generate"];
  for (const args of [
    ["--timeout", "oops"],
    ["--poll-interval", "0s"],
    ["--request-timeout", "-1"],
  ]) {
    const result = await run([...argv, ...args]);
    expect(result.code).toBe(2);
  }
  expect(server.requests.length).toBe(0);
  server.addRoute({ method: "GET", path: "/backups", body: { items: [] } });
  server.addRoute({ method: "GET", path: "/backup", status: 503, once: true });
  const result = await run(argv);
  expect(result.code).toBe(1);
  expect(server.requests.filter((r) => r.url === "/backup").length).toBe(1);
  expect(JSON.parse((await run(["jobs", "list"])).stdout).items).toHaveLength(0);
});

it("applies backup wait and prune defaults", async () => {
  server.addRoute({ method: "GET", path: "/backups", body: { items: [] }, once: true });
  server.addRoute({ method: "GET", path: "/backup", once: true });
  server.addRoute({ method: "GET", path: "/backups", body: { items: [{ _id: 12 }] } });
  const result = await run([
    "--base-url",
    server.url,
    "backup",
    "generate",
    "--wait",
    "--poll-interval",
    "5ms",
  ]);
  expect(JSON.parse(result.stdout).backup_id).toBe(12);
  const job = await run(["jobs", "get", JSON.parse(result.stdout).job_id]);
  expect(JSON.parse(job.stdout).item.status).toBe("completed");
  expect(JSON.parse((await run(["jobs", "prune", "--force"])).stdout).older_than).toBe("30d");
});

it("previews pruning old completed entries without changing the ledger", async () => {
  const state = join(dir, "state", "raindrop");
  await mkdir(state, { recursive: true });
  const path = join(state, "jobs.jsonl");
  const input = JSON.stringify({ id: "old", completed_at: "2020-01-01T00:00:00Z" }) + "\n";
  await writeFile(path, input);
  const preview = await run(["jobs", "prune", "--dry-run"]);
  expect(JSON.parse(preview.stdout)).toMatchObject({ dry_run: true, pruned: 1 });
  expect(await readFile(path, "utf8")).toBe(input);
  expect((await run(["jobs", "prune", "--force"])).code).toBe(0);
  expect(await readFile(path, "utf8")).toBe("");
});
