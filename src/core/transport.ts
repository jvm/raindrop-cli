import { CLIError, ExitCode } from "./errors.js";

export function isLoopback(url: URL): boolean {
  return url.hostname === "127.0.0.1" || url.hostname === "[::1]" || url.hostname === "localhost";
}

export function secureUrl(input: string): URL {
  const url = URL.parse(input);
  if (
    !url ||
    url.username ||
    url.password ||
    url.hash ||
    (url.protocol !== "https:" && !(url.protocol === "http:" && isLoopback(url)))
  ) {
    throw new CLIError({
      code: "invalid_url",
      message: "Use HTTPS without embedded credentials or fragments (HTTP only on loopback)",
      exitCode: ExitCode.Usage,
    });
  }
  // Never rely on DNS to keep a plaintext development request on this machine.
  if (url.protocol === "http:" && url.hostname === "localhost") url.hostname = "127.0.0.1";
  return url;
}
