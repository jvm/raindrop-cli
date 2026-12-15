import type { OptionValues } from "commander";
import type { Tool, CallToolResult } from "@modelcontextprotocol/client";
import { maybeProactiveRefresh, resolveToken } from "./auth.js";
import { authorize } from "./client.js";
import { resolveRuntime } from "./config.js";
import { requestTimeout } from "./duration.js";
import { CLIError, ExitCode, redact } from "./errors.js";
import { version } from "./version.js";

const endpoint = "https://api.raindrop.io/rest/v2/ai/mcp";
const allowed = [
  "find_bookmarks",
  "fetch_bookmark_content",
  "find_misplaced_bookmarks",
  "find_mistagged_bookmarks",
] as const;
type Name = (typeof allowed)[number];
export type McpReader = {
  tools: Pick<Tool, "name" | "inputSchema">[];
  read: (
    name: Name,
    args: (schema: Tool["inputSchema"]) => Record<string, unknown>,
  ) => Promise<unknown>;
};

function failure(status?: number) {
  const auth = status === 401 || status === 403;
  return new CLIError({
    code: auth ? "mcp_access_denied" : status === 429 ? "rate_limited" : "mcp_request_failed",
    message: "Raindrop MCP could not complete this read",
    ...(status ? { status } : {}),
    exitCode: auth ? ExitCode.Auth : status === 429 ? ExitCode.RateLimited : ExitCode.Failure,
    hint:
      status === 429
        ? "Try again later"
        : "Check your token, plan and available tools with raindrop mcp tools. Semantic search requires Pro.",
  });
}

function unpack(result: CallToolResult) {
  if (result.isError) throw failure();
  if (result.structuredContent !== undefined) return result.structuredContent;
  const parts = result.content.flatMap((part) => {
    if (part.type !== "text") return [];
    try {
      return [JSON.parse(part.text)];
    } catch {
      return [part.text];
    }
  });
  if (!parts.length) throw failure();
  return parts.length === 1 ? parts[0] : parts;
}

// Keep the SDK and its transport entirely off the normal REST command path.
export async function withMcp(opts: OptionValues, run: (reader: McpReader) => Promise<void>) {
  const runtime = await resolveRuntime(opts);
  if (
    !["https://api.raindrop.io/rest/v1", "https://api.raindrop.io/rest/v1/"].includes(
      runtime.base_url,
    ) ||
    runtime.token_url !== "https://raindrop.io/oauth/access_token"
  )
    throw new CLIError({
      code: "mcp_custom_endpoint",
      message: "MCP requires the official Raindrop API and token endpoints",
      exitCode: ExitCode.Usage,
    });
  const timeout = requestTimeout(opts);
  await maybeProactiveRefresh(runtime.profile, runtime.token_url, 60, timeout);
  const { token } = await resolveToken(runtime.profile);
  const { Client, StreamableHTTPClientTransport } = await import("@modelcontextprotocol/client");
  const client = new Client({ name: "raindrop-cli", version }, { listMaxPages: 8 });
  let status: number | undefined;
  const transport = new StreamableHTTPClientTransport(new URL(endpoint), {
    fetch: async (url, init) => {
      if (String(url) !== endpoint) throw failure();
      const headers = new Headers(init?.headers);
      authorize(headers, token);
      const timer = AbortSignal.timeout(timeout);
      const response = await fetch(url, {
        ...init,
        headers,
        redirect: "error",
        signal: init?.signal ? AbortSignal.any([init.signal, timer]) : timer,
      });
      if (init?.method === "POST") status = response.ok ? undefined : response.status;
      return response;
    },
  });
  try {
    await client.connect(transport, { timeout });
    const { tools } = await client.listTools(undefined, { timeout });
    const supported = tools.filter(
      (t) =>
        allowed.some((name) => name === t.name) &&
        t.annotations?.readOnlyHint !== false &&
        !t.annotations?.destructiveHint,
    );
    await run({
      tools: supported.map(({ name, inputSchema }) => ({
        name,
        inputSchema: redact(inputSchema, token) as Tool["inputSchema"],
      })),
      async read(name, args) {
        const tool = supported.find((t) => t.name === name);
        if (!tool)
          throw new CLIError({
            code: "mcp_unavailable",
            message: `${name} is not available as a read-only tool`,
            hint: "Check your plan and run raindrop mcp tools",
          });
        const input = args(tool.inputSchema);
        if (tool.inputSchema.required?.some((key) => !Object.hasOwn(input, key)))
          throw new CLIError({
            code: "mcp_schema",
            message: `Missing required inputs for ${name}`,
            hint: "Check the advertised schema with raindrop mcp tools and supply the required scope",
            exitCode: ExitCode.Usage,
          });
        const result = await client.callTool({ name, arguments: input }, { timeout });
        return redact(unpack(result), token);
      },
    });
  } catch (error) {
    // Transport errors can include the full server response. Never echo it.
    if (error instanceof CLIError) throw error;
    throw failure(status);
  } finally {
    await client.close().catch(() => {});
  }
}
