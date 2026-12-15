import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { waitForOAuthCode } from "../src/commands/auth.js";
import {
  clearProfileToken,
  postTokenEndpoint,
  refreshProfile,
  storeOAuthTokens,
  storeToken,
} from "../src/core/auth.js";
import { readCredentials } from "../src/core/config.js";
import { createMockServer } from "./helpers/mock-server.js";

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "rd-auth-"));
  vi.stubEnv("RAINDROP_CONFIG_DIR", dir);
});
afterEach(async () => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  await rm(dir, { recursive: true, force: true });
});

const endpoint = "https://example.invalid/token";
function login(refresh?: string) {
  return storeOAuthTokens({
    profile: "test",
    clientId: "test",
    clientSecret: randomUUID(),
    tokens: { access_token: randomUUID(), ...(refresh ? { refresh_token: refresh } : {}) },
  });
}

it("preserves an omitted refresh token only on refresh, never across login", async () => {
  const original = randomUUID();
  await login(original);
  vi.stubGlobal("fetch", async () => Response.json({ access_token: randomUUID() }));
  await refreshProfile("test", endpoint, 1000);
  expect((await readCredentials()).profiles.test?.refresh_token === original).toBe(true);
  await login();
  expect(Boolean((await readCredentials()).profiles.test?.refresh_token)).toBe(false);
});

it.each(["logout", "replacement"])("discards a refresh that races with %s", async (action) => {
  await login(randomUUID());
  const started = Promise.withResolvers<void>();
  const response = Promise.withResolvers<Response>();
  vi.stubGlobal("fetch", () => {
    started.resolve();
    return response.promise;
  });
  const pending = refreshProfile("test", endpoint, 1000);
  await started.promise;
  if (action === "logout") await clearProfileToken("test");
  else await login(randomUUID());
  const revision = (await readCredentials()).profiles.test?.revision;
  response.resolve(Response.json({ access_token: randomUUID() }));
  await expect(pending).rejects.toMatchObject({ code: "credentials_changed" });
  expect((await readCredentials()).profiles.test?.revision).toBe(revision);
});

it("serializes concurrent profile writes without dropping a profile", async () => {
  await Promise.all(["a", "b", "c"].map((name) => storeToken(randomUUID(), name)));
  expect(Object.keys((await readCredentials()).profiles).sort()).toEqual(["a", "b", "c"]);
});

it("rejects plaintext endpoints before fetch and refuses invalid OAuth data", async () => {
  const exchange = vi.fn(async () => Response.json({ access_token: randomUUID(), expires_in: -1 }));
  vi.stubGlobal("fetch", exchange);
  await expect(
    postTokenEndpoint("http://example.invalid", {}, "refresh_failed"),
  ).rejects.toMatchObject({ code: "invalid_url" });
  expect(exchange.mock.calls.length).toBe(0);
  await expect(postTokenEndpoint(endpoint, {}, "refresh_failed")).rejects.toMatchObject({
    code: "refresh_failed",
  });
});

async function callback() {
  const server = await createMockServer();
  await server.close();
  return new URL("/callback", server.url);
}

it("listens before launching, ignores unrelated callbacks and accepts only matching state", async () => {
  const uri = await callback();
  const state = randomUUID();
  const code = randomUUID();
  const status: number[] = [];
  const received = await waitForOAuthCode(uri, state, 3000, async () => {
    const valid = `${uri}?state=${state}&code=${code}`;
    for (const [url, method] of [
      [valid, "POST"],
      [valid.replace("/callback", "/other"), "GET"],
      [valid.replace(state, "wrong"), "GET"],
      [`${valid}&state=${state}`, "GET"],
    ] as const) {
      status.push((await fetch(url, { method })).status);
    }
    await fetch(valid);
  });
  expect(status).toEqual([400, 400, 400, 400]);
  expect(received === code).toBe(true);
});

it("bounds the browser wait and removes cancellation handlers after failure", async () => {
  const uri = await callback();
  const before = process.listenerCount("SIGINT");
  await expect(waitForOAuthCode(uri, "test", 50, async () => {})).rejects.toMatchObject({
    code: "oauth_callback_timeout",
  });
  await expect(
    waitForOAuthCode(uri, "test", 1000, async () => {
      await fetch(`${uri}?state=test&code=a&code=b`);
    }),
  ).rejects.toMatchObject({ code: "oauth_callback_failed" });
  expect(process.listenerCount("SIGINT")).toBe(before);
});

it("cleans up the listener when the user cancels", async () => {
  const uri = await callback();
  const previous = process.listeners("SIGINT");
  let aborted = false;
  await expect(
    waitForOAuthCode(uri, "test", 1000, async (signal) => {
      signal.addEventListener("abort", () => {
        aborted = true;
      });
      // Invoke only the newly installed listener, never signal the test runner.
      const cancel = process.listeners("SIGINT").find((fn) => !previous.includes(fn));
      cancel?.("SIGINT");
    }),
  ).rejects.toMatchObject({ code: "oauth_cancelled" });
  expect(aborted).toBe(true);
  expect(process.listeners("SIGINT")).toEqual(previous);
});
