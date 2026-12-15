import { CLIError, ExitCode } from "./errors.js";
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { activeProfileName, readCredentials, updateCredentials } from "./config.js";
import { readResponse } from "./body.js";
import { secureUrl } from "./transport.js";
import { getProfile, setProfile, deleteProfile } from "./profiles-map.js";

export type OAuthTokens = {
  access_token: string;
  refresh_token?: string;
  token_type?: string;
  expires_in?: number;
  expires_at?: string;
};

export async function resolveToken(
  profile?: string,
): Promise<{ token: string; source: string; profile?: string }> {
  if (process.env.RAINDROP_ACCESS_TOKEN)
    return { token: process.env.RAINDROP_ACCESS_TOKEN, source: "env" };
  const name = await activeProfileName(profile);
  const creds = await readCredentials();
  const selected = getProfile(creds, name);
  if (selected?.access_token)
    return {
      token: selected.access_token,
      source: "credentials",
      profile: name,
    };
  throw new CLIError({
    code: "auth_missing",
    message: "No Raindrop.io access token configured",
    hint: "Run: raindrop auth login --token-stdin, or set RAINDROP_ACCESS_TOKEN",
    status: 401,
    exitCode: ExitCode.Auth,
  });
}

export async function storeToken(token: string, profile?: string): Promise<string> {
  const name = await activeProfileName(profile);
  await updateCredentials((creds) =>
    setProfile(creds, name, {
      revision: randomUUID(),
      access_token: token,
      token_type: "Bearer",
    }),
  );
  return name;
}

export async function clearProfileToken(profile?: string): Promise<string> {
  const name = await activeProfileName(profile);
  await updateCredentials((creds) => deleteProfile(creds, name));
  return name;
}

export async function maybeProactiveRefresh(
  profile: string,
  tokenUrl: string,
  skewSeconds = 60,
  timeout = 30_000,
): Promise<void> {
  if (process.env.RAINDROP_ACCESS_TOKEN) return;
  const creds = await readCredentials();
  const current = getProfile(creds, profile);
  if (!current?.expires_at || !current.refresh_token) return;
  const expiresAt = Date.parse(current.expires_at);
  if (!Number.isFinite(expiresAt)) return;
  if (expiresAt - Date.now() > skewSeconds * 1000) return;
  await refreshStoredToken(profile, tokenUrl, timeout);
}

export async function postTokenEndpoint(
  tokenUrl: string,
  body: Record<string, string>,
  failureCode: "oauth_exchange_failed" | "refresh_failed",
  timeout = 30_000,
): Promise<OAuthTokens> {
  const response = await fetch(secureUrl(tokenUrl), {
    signal: AbortSignal.timeout(timeout),
    redirect: "error",
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!response.ok)
    throw new CLIError({
      code: failureCode,
      message: `OAuth ${failureCode === "refresh_failed" ? "refresh" : "token exchange"} failed with HTTP ${response.status}`,
      status: response.status,
      exitCode: ExitCode.Auth,
    });
  const data = JSON.parse((await readResponse(response)).toString("utf8")) as OAuthTokens;
  if (
    !data ||
    typeof data.access_token !== "string" ||
    !data.access_token.trim() ||
    [data.refresh_token, data.token_type].some(
      (v) => v !== undefined && (typeof v !== "string" || !v.trim()),
    ) ||
    (data.expires_in !== undefined &&
      (!Number.isSafeInteger(data.expires_in) || data.expires_in <= 0 || data.expires_in > 8e12)) ||
    (data.expires_at !== undefined &&
      (typeof data.expires_at !== "string" || !Number.isFinite(Date.parse(data.expires_at))))
  )
    throw new CLIError({
      code: failureCode,
      message: "Invalid OAuth token response",
      exitCode: ExitCode.Auth,
    });
  return data;
}

function expiry(tokens: OAuthTokens) {
  return tokens.expires_in
    ? new Date(Date.now() + tokens.expires_in * 1000).toISOString()
    : tokens.expires_at;
}

export async function storeOAuthTokens(args: {
  tokens: OAuthTokens;
  profile?: string | undefined;
  clientId: string;
  clientSecret: string;
  redirectUri?: string | undefined;
}): Promise<string> {
  const profile = await activeProfileName(args.profile);
  const expiresAt = expiry(args.tokens);
  const refreshToken = args.tokens.refresh_token;
  await updateCredentials((creds) =>
    setProfile(creds, profile, {
      revision: randomUUID(),
      access_token: args.tokens.access_token,
      ...(refreshToken ? { refresh_token: refreshToken } : {}),
      token_type: args.tokens.token_type ?? "Bearer",
      ...(expiresAt ? { expires_at: expiresAt } : {}),
      client_id: args.clientId,
      client_secret: args.clientSecret,
      ...(args.redirectUri ? { redirect_uri: args.redirectUri } : {}),
    }),
  );
  return profile;
}

export async function refreshStoredToken(
  profile: string,
  tokenUrl: string,
  timeout = 30_000,
): Promise<string | undefined> {
  try {
    return (await refreshProfile(profile, tokenUrl, timeout)).access_token;
  } catch (error) {
    if (error instanceof CLIError && ["refresh_unavailable", "refresh_failed"].includes(error.code))
      return undefined;
    throw error;
  }
}

export async function refreshProfile(profile: string, tokenUrl: string, timeout: number) {
  const current = getProfile(await readCredentials(), profile);
  if (!current?.refresh_token || !current.client_id || !current.client_secret)
    throw new CLIError({
      code: "refresh_unavailable",
      message: "Selected profile has no refresh token/client credentials",
      exitCode: ExitCode.Auth,
    });
  const tokens = await postTokenEndpoint(
    tokenUrl,
    {
      grant_type: "refresh_token",
      refresh_token: current.refresh_token,
      client_id: current.client_id,
      client_secret: current.client_secret,
    },
    "refresh_failed",
    timeout,
  );
  const expiresAt = expiry(tokens);
  await updateCredentials((creds) => {
    if (!isDeepStrictEqual(current, getProfile(creds, profile)))
      throw new CLIError({
        code: "credentials_changed",
        message: "Profile changed during refresh; discarded response",
        exitCode: ExitCode.Auth,
      });
    const updated = { ...current, revision: randomUUID(), access_token: tokens.access_token };
    if (tokens.refresh_token) updated.refresh_token = tokens.refresh_token;
    if (tokens.token_type) updated.token_type = tokens.token_type;
    if (expiresAt) updated.expires_at = expiresAt;
    else delete updated.expires_at;
    setProfile(creds, profile, updated);
  });
  return tokens;
}
