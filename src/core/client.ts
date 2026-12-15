import { link, lstat, mkdir, open, rename, stat, rm } from "./safe-io.js";
import { randomInt, randomUUID } from "node:crypto";
import { readResponse } from "./body.js";
import { secureUrl } from "./transport.js";
import { dirname, basename, join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { maybeProactiveRefresh, refreshStoredToken, resolveToken } from "./auth.js";
import { resolveRuntime } from "./config.js";
import { requestTimeout } from "./duration.js";
import { CLIError, ExitCode, redact, redactText } from "./errors.js";

export type HttpMethod = "GET" | "POST" | "PUT" | "DELETE";
export type ApiOptions = {
  method: HttpMethod;
  path: string;
  query?: Record<string, string | number | boolean | undefined>;
  body?: unknown;
  multipart?: FormData;
  skipAuth?: boolean;
  absoluteUrl?: boolean;
  outputFile?: string;
  force?: boolean;
  profile?: string;
  baseUrl?: string;
  operationName: string;
  raw?: "text" | "binary";
  retryable?: boolean;
};

export function requestUrl(
  baseUrl: string,
  options: Pick<ApiOptions, "absoluteUrl" | "path" | "query" | "skipAuth">,
): URL {
  const target = options.absoluteUrl
    ? options.path
    : `${baseUrl.replace(/\/$/, "")}/${options.path.replace(/^\//, "")}`;
  const url = secureUrl(target);
  if (!options.skipAuth && url.origin !== secureUrl(baseUrl).origin)
    throw new CLIError({
      code: "untrusted_origin",
      message: "Refusing to send credentials outside the configured API origin",
      hint: "Use --no-auth for an unauthenticated request",
      exitCode: ExitCode.Usage,
    });
  for (const [key, value] of Object.entries(options.query ?? {})) {
    if (value !== undefined) url.searchParams.set(key, String(value));
  }
  return url;
}

export function authorize(headers: Headers, token: string) {
  try {
    headers.set("Authorization", `Bearer ${token}`);
  } catch {
    // The native Headers error can include the supplied value.
    throw new CLIError({
      code: "invalid_token",
      message: "Access token is not a valid HTTP header value",
      exitCode: ExitCode.Auth,
    });
  }
}

export class ApiClient {
  constructor(private globalOptions: Record<string, unknown> = {}) {}

  async request(options: ApiOptions): Promise<unknown> {
    const runtime = await resolveRuntime({
      ...this.globalOptions,
      ...(options.profile != null ? { profile: options.profile } : {}),
      ...(options.baseUrl != null ? { baseUrl: options.baseUrl } : {}),
    });
    const url = requestUrl(runtime.base_url, options);
    const timeout = requestTimeout(this.globalOptions);
    const headers = new Headers();
    let canRefresh = false;
    let credential: string | undefined;
    if (!options.skipAuth) {
      await maybeProactiveRefresh(runtime.profile, runtime.token_url, 60, timeout);
      const { token, source } = await resolveToken(runtime.profile);
      canRefresh = source === "credentials";
      credential = token;
      authorize(headers, token);
    }
    let body: BodyInit | undefined;
    if (options.multipart) {
      body = options.multipart;
    } else if (options.body !== undefined) {
      headers.set("Content-Type", "application/json");
      body = JSON.stringify(options.body);
    }

    const retries =
      options.method === "GET" && options.retryable !== false ? runtime.max_retries : 0;
    for (let attempt = 0; ; attempt++) {
      const init = buildRequestInit(options, headers, body, timeout);
      if (this.globalOptions.debug)
        process.stderr.write(
          `${JSON.stringify({ debug: { method: options.method, origin: url.origin, operation: options.operationName } })}\n`,
        );
      const response = await fetch(url, init);
      if (response.status === 401 && canRefresh) {
        const refreshed = await refreshStoredToken(runtime.profile, runtime.token_url, timeout);
        if (refreshed) {
          await response.body?.cancel();
          authorize(headers, refreshed);
          const retry = buildRequestInit(options, headers, body, timeout);
          return await this.handleResponse(await fetch(url, retry), options, retry, refreshed);
        }
      }
      if (!(response.status === 429 || response.status >= 500) || attempt >= retries) {
        return await this.handleResponse(response, options, init, credential);
      }
      await response.body?.cancel();
      await delay(backoffMs(attempt, response));
    }
  }

  private async handleResponse(
    response: Response,
    options: ApiOptions,
    init: ReturnType<typeof buildRequestInit>,
    credential?: string,
  ): Promise<unknown> {
    if (
      init.redirect === "manual" &&
      options.outputFile &&
      response.status >= 300 &&
      response.status < 400
    ) {
      await response.body?.cancel();
      const target = URL.parse(response.headers.get("location") ?? "");
      if (response.status !== 307 || !target || !isS3Endpoint(target)) {
        throw new CLIError({
          code: "download_redirect_blocked",
          message: "Expected a permanent copy redirect to an HTTPS S3 endpoint",
        });
      }
      return await downloadCache(target, init.signal, options.outputFile, Boolean(options.force));
    }
    if (!response.ok) throw await errorFromResponse(response, options.operationName, credential);
    if (options.outputFile)
      return await writeDownload(response, options.outputFile, Boolean(options.force));
    const bytes = await readResponse(response);
    if (options.raw === "binary")
      return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    const text = bytes.toString("utf8");
    if (options.raw === "text") return text;
    const ct = response.headers.get("content-type") ?? "";
    if (ct.includes("json")) return JSON.parse(text);
    if (!text) return { result: true };
    const firstChar = text.trimStart()[0];
    if (firstChar === "{" || firstChar === "[") return JSON.parse(text) as unknown;
    return { result: true, body: text };
  }
}

function isS3Endpoint(url: URL): boolean {
  if (url.protocol !== "https:" || url.port || url.username || url.password || url.hash)
    return false;
  // S3 REST endpoints use either /bucket/key or bucket.s3[.region]/key.
  const isService = (host: string) =>
    host === "s3.amazonaws.com" || /^s3[.-][a-z]{2}-[a-z]+-\d+\.amazonaws\.com$/.test(host);
  const [bucket, ...service] = url.hostname.split(".");
  return (
    isService(url.hostname) ||
    (/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(bucket ?? "") && isService(service.join(".")))
  );
}

async function downloadCache(target: URL, signal: AbortSignal, output: string, force: boolean) {
  // Share the attempt deadline, but never forward API headers or enter the API retry/refresh loop.
  try {
    const response = await fetch(target, {
      method: "GET",
      signal,
      redirect: "error",
      credentials: "omit",
      referrerPolicy: "no-referrer",
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new CLIError({
        code: "download_failed",
        message: `Permanent copy download failed with HTTP ${response.status}`,
        status: response.status,
      });
    }
    return await writeDownload(response, output, force);
  } catch (error) {
    // Transport errors and S3 error documents can include the signed URL.
    if (error instanceof CLIError) throw error;
    signal.throwIfAborted();
    throw new CLIError({ code: "download_failed", message: "Permanent copy download failed" });
  }
}

async function errorFromResponse(
  response: Response,
  operationName: string,
  credential?: string,
): Promise<CLIError> {
  let details: unknown;
  const text = (await readResponse(response)).toString("utf8");
  try {
    const parsed: unknown = text ? JSON.parse(text) : undefined;
    if (parsed && typeof parsed === "object") details = redact(parsed, credential);
  } catch {
    // Opaque error pages can contain echoed requests or credentials.
  }
  const status = response.status;
  const code =
    status === 401 || status === 403
      ? "auth_failed"
      : status === 429
        ? "rate_limited"
        : "api_error";
  const exitCode =
    status === 401 || status === 403
      ? ExitCode.Auth
      : status === 429
        ? ExitCode.RateLimited
        : ExitCode.Failure;
  const requestId =
    response.headers.get("x-request-id") ?? response.headers.get("request-id") ?? undefined;
  const rateLimit = rateLimitFromHeaders(response.headers, credential);
  return new CLIError({
    code,
    message: `Raindrop API ${operationName} failed with HTTP ${status}`,
    status,
    exitCode,
    details,
    ...(requestId ? { requestId: redactText(requestId, credential) } : {}),
    ...(rateLimit ? { rateLimit } : {}),
  });
}

function rateLimitFromHeaders(
  headers: Headers,
  credential?: string,
): Record<string, string | number> | undefined {
  const limit = headers.get("x-ratelimit-limit") ?? headers.get("ratelimit-limit");
  const remaining = headers.get("x-ratelimit-remaining") ?? headers.get("ratelimit-remaining");
  const reset = headers.get("x-ratelimit-reset") ?? headers.get("ratelimit-reset");
  const out: Record<string, string | number> = {};
  const parse = (value: string) =>
    /^\d+$/.test(value) ? Number(value) : redactText(value, credential);
  if (limit) out.limit = parse(limit);
  if (remaining) out.remaining = parse(remaining);
  if (reset) out.reset = parse(reset);
  return Object.keys(out).length ? out : undefined;
}

async function writeDownload(
  response: Response,
  outputPath: string,
  force: boolean,
): Promise<unknown> {
  const existing = await lstat(outputPath).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
  });
  if (existing) {
    if (existing.isDirectory())
      throw new CLIError({
        code: "output_is_directory",
        message: `Output path is a directory: ${outputPath}`,
        exitCode: ExitCode.Usage,
      });
    if (!force)
      throw new CLIError({
        code: "output_exists",
        message: `Output file exists: ${outputPath}`,
        hint: "Pass --force to overwrite",
        exitCode: ExitCode.Usage,
      });
  }
  if (!response.body)
    throw new CLIError({ code: "empty_download", message: "Response had no body" });
  await mkdir(dirname(outputPath), { recursive: true, mode: 0o700 });
  const tmp = join(dirname(outputPath), `.${basename(outputPath)}.${randomUUID()}.tmp`);
  const file = await open(tmp, "wx", 0o600);
  try {
    try {
      await pipeline(
        Readable.fromWeb(response.body as unknown as import("node:stream/web").ReadableStream),
        file.createWriteStream(),
      );
    } finally {
      await file.close();
    }
    if (force) await rename(tmp, outputPath);
    else {
      // link creates a new name atomically, never replacing an intervening file.
      await link(tmp, outputPath).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "EEXIST") throw error;
        throw new CLIError({
          code: "output_exists",
          message: `Output file exists: ${outputPath}`,
          hint: "Pass --force to overwrite",
          exitCode: ExitCode.Usage,
        });
      });
    }
  } finally {
    await rm(tmp, { force: true });
  }
  const s = await stat(outputPath);
  return {
    result: true,
    delivered_to: `file:${outputPath}`,
    path: outputPath,
    bytes: s.size,
    content_type: response.headers.get("content-type"),
  };
}

export function backoffMs(attempt: number, response: Response): number {
  const retryAfter = response.headers.get("retry-after");
  if (retryAfter) {
    const ms = /^\d+$/.test(retryAfter)
      ? Number(retryAfter) * 1000
      : Date.parse(retryAfter) - Date.now();
    if (ms > 0) return Math.min(ms, 120_000);
  }
  const reset =
    response.headers.get("x-ratelimit-reset") ?? response.headers.get("ratelimit-reset");
  if (reset && /^\d+$/.test(reset)) {
    const ms = Number(reset) * 1000 - Date.now();
    if (ms > 0) return Math.min(ms, 120_000);
  }
  return Math.min(10_000, 500 * 2 ** attempt) + randomInt(100);
}

export function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function buildRequestInit(
  options: ApiOptions,
  headers: Headers,
  body: BodyInit | undefined,
  timeout: number,
) {
  const cacheDownload =
    options.method === "GET" &&
    options.operationName === "bookmark.download" &&
    options.outputFile &&
    /^\/raindrop\/\d+\/cache$/.test(options.path);
  return {
    method: options.method,
    headers,
    signal: AbortSignal.timeout(timeout),
    redirect: cacheDownload ? "manual" : "error",
    ...(body === undefined ? {} : { body }),
  } satisfies RequestInit;
}
