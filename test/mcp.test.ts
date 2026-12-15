import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { runCli } from "./helpers/run-cli.js";

async function mcp(args: string[], scenario = "normal", code = 0) {
  const token = randomUUID();
  const r = await runCli(args, {
    env: {
      NODE_OPTIONS: "--import=./test/helpers/mock-mcp.mjs",
      MCP_SCENARIO: scenario,
      RAINDROP_ACCESS_TOKEN: token,
    },
  });
  expect((r.stdout + r.stderr).includes(token)).toBe(false);
  expect(r.code, r.stderr).toBe(code);
  expect(code ? r.stdout : r.stderr).toBe("");
  return JSON.parse(code ? r.stderr : r.stdout);
}

it("discovers only the four supported read tools", async () => {
  const result = await mcp(["mcp", "tools"]);
  expect(result.tools).toHaveLength(4);
  expect(JSON.stringify(result.tools)).not.toContain("delete_bookmarks");
});
it("uses the advertised semantic parameters, collection, pagination and field projection", async () => {
  const result = await mcp([
    "bookmark",
    "search",
    "green ideas",
    "--semantic",
    "--collection",
    "42",
    "--all",
    "--limit",
    "1",
    "--fields",
    "_id,query,semantic,collection_ids",
  ]);
  expect(result.items).toEqual(
    [1, 2].map((_id) => ({ _id, query: "green ideas", semantic: true, collection_ids: [42] })),
  );
  expect(result.truncated).toBe(false);
});
it("reads content and sanitizes JSON embedded in text blocks", async () => {
  const result = await mcp(["bookmark", "content", "123"]);
  expect(result.content).toEqual({
    name: "fetch_bookmark_content",
    args: { bookmark_id: 123 },
    echo: "[redacted]",
    password: "[redacted]",
  });
});
it("can scope both library checks", async () => {
  expect((await mcp(["library", "mistagged", "--tag", "x", "--tag", "y"])).findings.args).toEqual({
    tags: ["x", "y"],
  });
  expect((await mcp(["library", "misplaced", "--collection", "42"])).findings.args).toEqual({
    collection_id: 42,
  });
});
it.each([
  [["mcp", "tools", "--base-url", "https://example.test"], "normal", 2, "mcp_custom_endpoint"],
  [["bookmark", "search", "x", "--semantic", "--sort", "title"], "normal", 2, "mcp_input"],
  [["bookmark", "search", "x", "--semantic"], "keyword", 2, "mcp_input"],
  [["library", "misplaced"], "unsafe", 1, "mcp_unavailable"],
  [["library", "mistagged"], "restricted", 1, "mcp_request_failed"],
  [["bookmark", "content", "42"], "denied", 3, "mcp_access_denied"],
] as const)("fails safely for %j (%s)", async (args, scenario, code, error) => {
  expect((await mcp([...args], scenario, code)).error.code).toBe(error);
});
