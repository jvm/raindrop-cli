import { lookup } from "node:dns";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { secureUrl } from "./transport.js";
import { isIP } from "node:net";
import { CLIError, ExitCode } from "./errors.js";

export async function postWebhook(
  endpoint: string,
  payload: unknown,
  options: { allowPrivate?: boolean; timeout?: number } = {},
): Promise<Record<string, unknown>> {
  const url = URL.parse(endpoint);
  if (!url || !["https:", "http:"].includes(url.protocol) || url.username || url.password) {
    throw new CLIError({
      code: "invalid_webhook_url",
      message: "Webhook endpoint must be HTTP(S) without embedded credentials",
      exitCode: ExitCode.Usage,
    });
  }
  const hostname = url.hostname.replace(/^\[|\]$/g, "");
  if (
    !options.allowPrivate &&
    (hostname === "localhost" || hostname === "ip6-localhost" || isPrivateIp(hostname))
  )
    throw blockedWebhookError(hostname);
  const target = secureUrl(endpoint);
  const body =
    typeof payload === "string" || payload instanceof ArrayBuffer
      ? payload
      : JSON.stringify(payload);
  const send = target.protocol === "https:" ? httpsRequest : httpRequest;
  const response = await new Promise<{ status: number; contentType?: string | undefined }>(
    (resolve, reject) => {
      const request = send(
        target,
        {
          signal: AbortSignal.timeout(options.timeout ?? 30_000),
          method: "POST",
          agent: false,
          ...(options.allowPrivate ? {} : { lookup: publicLookup }),
          headers: {
            "Content-Type":
              payload instanceof ArrayBuffer
                ? "application/zip"
                : typeof payload === "string"
                  ? "text/plain"
                  : "application/json",
          },
        },
        (res) => {
          res.destroy();
          resolve({ status: res.statusCode ?? 0, contentType: res.headers["content-type"] });
        },
      );
      request.on("error", reject);
      request.end(body instanceof ArrayBuffer ? new Uint8Array(body) : body);
    },
  );
  if (response.status >= 300 && response.status < 400) {
    throw new CLIError({
      code: "webhook_redirect_blocked",
      message: "Webhook redirects are blocked to prevent SSRF bypasses",
      hint: "Use the final public HTTPS webhook URL directly",
      status: response.status,
      exitCode: ExitCode.Usage,
    });
  }
  if (response.status < 200 || response.status >= 300)
    throw new CLIError({
      code: "webhook_failed",
      message: `Webhook returned HTTP ${response.status}`,
      status: response.status,
      exitCode: ExitCode.Failure,
    });
  return {
    status: response.status,
    content_type: response.contentType ?? null,
  };
}

// Resolve at connection time. The socket receives only a checked address;
// TLS still verifies the original hostname.
export const publicLookup: import("node:net").LookupFunction = (hostname, options, callback) => {
  lookup(hostname, { all: true, order: "ipv4first" }, (error, addresses) => {
    if (error || !addresses[0])
      return callback(
        new CLIError({ code: "webhook_resolve_failed", message: "Could not resolve webhook host" }),
        "",
        0,
      );
    if (addresses.some(({ address }) => !isIP(address) || isPrivateIp(address)))
      return callback(blockedWebhookError(hostname), "", 0);
    if (options.all) return callback(null, addresses);
    const { address, family } = addresses[0];
    callback(null, address, family);
  });
};

function blockedWebhookError(target: string): CLIError {
  return new CLIError({
    code: "private_webhook_blocked",
    message: `Webhook host resolves to a private/loopback address: ${target}`,
    hint: "Pass --allow-private-webhook to override (only for trusted internal endpoints)",
    exitCode: ExitCode.Usage,
  });
}

export function isPrivateIp(ip: string): boolean {
  if (!ip) return false;
  const normalized = normalizeMappedIpv4(ip.toLowerCase());
  if (isIP(normalized) === 4) return isPrivateIpv4(normalized);
  if (isIP(normalized) === 6) return isPrivateIpv6(normalized);
  return false;
}

function normalizeMappedIpv4(ip: string): string {
  if (isIP(ip) !== 6) return ip;
  const canonical = new URL(`http://[${ip}]/`).hostname.slice(1, -1);
  if (!canonical.startsWith("::ffff:")) return canonical;
  const parts = canonical.slice(7).split(":");
  if (parts.length !== 2) return canonical;
  return parts
    .flatMap((part) => {
      const word = Number.parseInt(part, 16);
      return [word >> 8, word & 255];
    })
    .join(".");
}

function isPrivateIpv4(ip: string): boolean {
  const parts = ip.split(".").map(Number);
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part))) return false;
  const [a, b] = parts as [number, number, number, number];
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // carrier-grade NAT
  if (a === 169 && b === 254) return true; // link-local / metadata
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 192 && b === 0 && parts[2] === 0) return true;
  if (a === 192 && b === 0 && parts[2] === 2) return true; // TEST-NET-1
  if (a === 198 && (b === 18 || b === 19)) return true; // benchmark
  if (a === 198 && b === 51 && parts[2] === 100) return true; // TEST-NET-2
  if (a === 203 && b === 0 && parts[2] === 113) return true; // TEST-NET-3
  if (a >= 224) return true; // multicast/reserved/broadcast
  return false;
}

function isPrivateIpv6(ip: string): boolean {
  const lower = ip.toLowerCase();
  return (
    !/^[23][0-9a-f]{3}:/.test(lower) ||
    lower.startsWith("2002:") ||
    lower.startsWith("2001:0:") ||
    lower.startsWith("2001::") ||
    lower.startsWith("2001:db8:")
  );
}
