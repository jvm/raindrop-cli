import { Command } from "commander";
import { parseDurationMs, requestTimeout } from "../core/duration.js";
import { randomBytes } from "node:crypto";
import { isLoopback, secureUrl } from "../core/transport.js";
import { execFile } from "node:child_process";
import { createServer } from "node:http";
import {
  clearProfileToken,
  postTokenEndpoint,
  refreshProfile,
  resolveToken,
  storeOAuthTokens,
  storeToken,
} from "../core/auth.js";
import { resolveRuntime, type RuntimeContext } from "../core/config.js";
import { CLIError, ExitCode } from "../core/errors.js";
import { readStdin } from "../core/body.js";
import { requireForce } from "../core/validators.js";
import { rootOptions, render, withErrors } from "./shared.js";

async function completeOAuthLogin(args: {
  runtime: RuntimeContext;
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  code: string;
  cmd: Command;
}): Promise<void> {
  const tokens = await postTokenEndpoint(
    args.runtime.token_url,
    {
      grant_type: "authorization_code",
      code: args.code,
      client_id: args.clientId,
      client_secret: args.clientSecret,
      redirect_uri: args.redirectUri,
    },
    "oauth_exchange_failed",
    requestTimeout(rootOptions(args.cmd)),
  );
  const profile = await storeOAuthTokens({
    tokens,
    profile: args.runtime.profile,
    clientId: args.clientId,
    clientSecret: args.clientSecret,
    redirectUri: args.redirectUri,
  });
  await render(
    {
      result: true,
      profile,
      token_type: tokens.token_type ?? "Bearer",
    },
    `Logged in profile ${profile}`,
    rootOptions(args.cmd),
  );
}

export function registerAuth(program: Command): void {
  const auth = program.command("auth").description("Authenticate");
  auth
    .command("login")
    .option("--token <token>")
    .option("--token-stdin")
    .option("--client-id <id>")
    .option("--client-secret <secret>")
    .option("--redirect-uri <uri>")
    .option("--manual-code <code>")
    .option("--manual-code-stdin", "read the manual authorization code from stdin")
    .option("--callback-timeout <duration>", "time to complete browser login", "3m")
    .option("--no-browser")
    .action(
      withErrors(async (opts, cmd) => {
        let token = opts.token as string | undefined;
        if (opts.tokenStdin) token = (await readStdin()).trim();
        const clientSecret = opts.clientSecret ?? process.env.RAINDROP_CLIENT_SECRET;
        if (!token && opts.clientId && clientSecret && opts.redirectUri) {
          const runtime = await resolveRuntime(rootOptions(cmd));
          const redirect = new URL(opts.redirectUri);
          secureUrl(opts.redirectUri);
          secureUrl(runtime.token_url);
          const oauthArgs = {
            runtime,
            clientId: opts.clientId,
            clientSecret,
            redirectUri: opts.redirectUri,
            cmd,
          };
          const manual = opts.manualCodeStdin ? (await readStdin()).trim() : opts.manualCode;
          if (manual) {
            await completeOAuthLogin({ ...oauthArgs, code: manual });
            return;
          }
          const url = secureUrl(runtime.auth_url);
          url.searchParams.set("client_id", opts.clientId);
          url.searchParams.set("redirect_uri", opts.redirectUri);
          url.searchParams.set("response_type", "code");
          if (isLoopback(redirect) && opts.browser !== false) {
            const state = randomBytes(32).toString("base64url");
            url.searchParams.set("state", state);
            const code = await waitForOAuthCode(
              redirect,
              state,
              parseDurationMs(opts.callbackTimeout, 900000),
              (signal) => openBrowser(String(url), signal),
            );
            await completeOAuthLogin({ ...oauthArgs, code });
            return;
          }
          await render(
            {
              result: true,
              authorization_url: String(url),
              hint: "Open authorization_url, then rerun with --manual-code-stdin",
            },
            String(url),
            rootOptions(cmd),
          );
          return;
        }
        if (!token)
          throw new CLIError({
            code: "token_required",
            message: "Provide --token/--token-stdin or OAuth client options",
            exitCode: ExitCode.Usage,
          });
        const profile = await storeToken(token, rootOptions(cmd).profile);
        await render({ result: true, profile }, `Logged in profile ${profile}`, rootOptions(cmd));
      }),
    );
  auth.command("status").action(
    withErrors(async (_opts, cmd) => {
      const resolved = await resolveToken(rootOptions(cmd).profile);
      await render(
        {
          result: true,
          authenticated: true,
          source: resolved.source,
          profile: resolved.profile,
        },
        `authenticated (${resolved.source})`,
        rootOptions(cmd),
      );
    }),
  );
  auth
    .command("logout")
    .option("--force")
    .action(
      withErrors(async (opts, cmd) => {
        requireForce(opts.force, "auth logout");
        const profile = await clearProfileToken(rootOptions(cmd).profile);
        await render({ result: true, profile }, `Logged out profile ${profile}`, rootOptions(cmd));
      }),
    );
  auth.command("refresh").action(
    withErrors(async (_opts, cmd) => {
      const runtime = await resolveRuntime(rootOptions(cmd));
      const tokens = await refreshProfile(
        runtime.profile,
        runtime.token_url,
        requestTimeout(rootOptions(cmd)),
      );
      await render(
        {
          result: true,
          profile: runtime.profile,
          token_type: tokens.token_type ?? "Bearer",
        },
        `refreshed ${runtime.profile}`,
        rootOptions(cmd),
      );
    }),
  );
}

function openBrowser(url: string, signal: AbortSignal): Promise<void> {
  const command =
    process.platform === "darwin"
      ? "open"
      : process.platform === "win32"
        ? "rundll32.exe"
        : "xdg-open";
  const args = process.platform === "win32" ? ["url.dll,FileProtocolHandler", url] : [url];
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !key.toUpperCase().startsWith("RAINDROP_")),
  );
  return new Promise((resolve, reject) => {
    execFile(command, args, { timeout: 15000, signal, env }, (error) =>
      error ? reject(new Error("Cannot open browser")) : resolve(),
    );
  });
}

export function waitForOAuthCode(
  redirectUri: URL,
  state: string,
  timeout: number,
  launch: (signal: AbortSignal) => Promise<void>,
): Promise<string> {
  if (
    !isLoopback(redirectUri) ||
    redirectUri.protocol !== "http:" ||
    !Number(redirectUri.port) ||
    redirectUri.search ||
    redirectUri.hash ||
    redirectUri.username ||
    redirectUri.password
  )
    throw new CLIError({
      code: "invalid_redirect",
      message: "Use an HTTP loopback callback with an explicit port and no query",
      exitCode: ExitCode.Usage,
    });
  return new Promise((resolve, reject) => {
    const launcher = new AbortController();
    let done = false;
    const finish = (failure: string, code?: string) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      launcher.abort();
      process.off("SIGINT", cancel);
      process.off("SIGTERM", cancel);
      server.close();
      server.closeAllConnections();
      if (code) resolve(code);
      else
        reject(
          new CLIError({
            code: failure,
            message: "OAuth login did not complete",
            hint: "Retry or use --no-browser and --manual-code-stdin",
            exitCode: ExitCode.Auth,
          }),
        );
    };
    const cancel = () => finish("oauth_cancelled");
    const server = createServer((req, res) => {
      const url = URL.parse(req.url ?? "/", redirectUri.origin);
      res.setHeader("Connection", "close");
      res.setHeader("Cache-Control", "no-store");
      if (
        done ||
        req.method !== "GET" ||
        req.headers.host !== redirectUri.host ||
        !url ||
        url.origin !== redirectUri.origin ||
        url.pathname !== redirectUri.pathname ||
        url.searchParams.getAll("state").length !== 1 ||
        url.searchParams.get("state") !== state
      ) {
        res.writeHead(400).end("Invalid callback");
        return;
      }
      const codes = url.searchParams.getAll("code");
      const code = !url.searchParams.has("error") && codes.length === 1 ? codes[0] : undefined;
      res.writeHead(code ? 200 : 400).end(code ? "Return to the CLI." : "Login failed.");
      finish("oauth_callback_failed", code);
    });
    const timer = setTimeout(() => finish("oauth_callback_timeout"), timeout);
    process.once("SIGINT", cancel);
    process.once("SIGTERM", cancel);
    server.on("error", () => finish("oauth_callback_failed"));
    server.listen(
      Number(redirectUri.port),
      redirectUri.hostname === "[::1]" ? "::1" : "127.0.0.1",
      () => {
        if (done) {
          server.close();
          return;
        }
        void launch(launcher.signal).catch(() => finish("browser_failed"));
      },
    );
  });
}
