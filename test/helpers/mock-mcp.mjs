// Preloaded in a clean child. No real network and no stored credentials.
import process from "node:process";
import { randomUUID } from "node:crypto";

const { Headers, Response } = globalThis;
const scenario = process.env.MCP_SCENARIO;
const tools = [
  ["fetch_bookmark_content", { bookmark_id: { type: "integer" } }],
  [
    "find_bookmarks",
    {
      ...(scenario === "keyword" ? {} : { semantic: { type: "boolean" } }),
      query: { type: "string" },
      collection_ids: { type: "array", items: { type: "number" } },
      offset: { type: "number" },
      limit: { type: "integer" },
    },
  ],
  ["find_mistagged_bookmarks", { tags: { type: "array", items: { type: "string" } } }],
  ["find_misplaced_bookmarks", { collection_id: { type: "integer" } }],
  ["delete_bookmarks", {}],
].map(([name, properties]) => ({
  name,
  inputSchema: { type: "object", properties },
  annotations: { readOnlyHint: scenario !== "unsafe" },
}));
globalThis.fetch = async (url, init) => {
  const token = process.env.RAINDROP_ACCESS_TOKEN;
  if (
    String(url) !== "https://api.raindrop.io/rest/v2/ai/mcp" ||
    init.redirect !== "error" ||
    new Headers(init.headers).get("authorization") !== `Bearer ${token}`
  )
    throw new Error("Untrusted request");
  if (init.method === "GET") return new Response(null, { status: 405 });
  if (scenario === "denied") return new Response(token, { status: 403 });
  const { method, id, params } = JSON.parse(init.body);
  const reply = (result) => Response.json({ jsonrpc: "2.0", id, result });
  if (method === "initialize")
    return reply({
      protocolVersion: "2025-11-25",
      capabilities: { tools: {} },
      serverInfo: { name: "mock", version: "1" },
    });
  if (method === "notifications/initialized") return new Response(null, { status: 202 });
  if (method === "tools/list") return reply({ tools });
  if (method !== "tools/call") throw new Error("Unsupported method");
  if (scenario === "restricted")
    return reply({ content: [{ type: "text", text: token }], isError: true });
  const args = params.arguments;
  if (params.name === "find_bookmarks")
    return reply({
      content: [],
      structuredContent: { bookmarks: [{ _id: args.offset + 1, ...args }], total: 2 },
    });
  return reply({
    content: [
      {
        type: "text",
        text: JSON.stringify({ name: params.name, args, echo: token, password: randomUUID() }),
      },
    ],
  });
};
