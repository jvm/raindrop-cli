import { randomUUID } from "node:crypto";
import type { LookupAddress } from "node:dns";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { readResponse } from "../src/core/body.js";
import { ApiClient, requestUrl } from "../src/core/client.js";
import { CLIError } from "../src/core/errors.js";
import { renderPages } from "../src/core/pages.js";
import { postWebhook, publicLookup } from "../src/core/webhook.js";

const lookup = vi.hoisted(() =>
  vi.fn<
    (host: string, options: object, done: (error: null, addresses: LookupAddress[]) => void) => void
  >(),
);
vi.mock("node:dns", () => ({ lookup }));
let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "rd-io-"));
  vi.stubEnv("RAINDROP_CONFIG_DIR", dir);
});
afterEach(async () => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  await rm(dir, { recursive: true, force: true });
});

it("does not allow plaintext off loopback, even for trusted internal webhooks", async () => {
  expect(() => requestUrl("http://example.invalid", { path: "/user" })).toThrow("HTTPS");
  expect(requestUrl("http://localhost:9000", { path: "/user" }).hostname).toBe("127.0.0.1");
  await expect(
    postWebhook("http://example.invalid", {}, { allowPrivate: true }),
  ).rejects.toMatchObject({ code: "invalid_url" });
});

it("checks every DNS answer before handing addresses to the socket", async () => {
  const answers: LookupAddress[] = [{ address: "8.8.8.8", family: 4 }];
  lookup.mockImplementation((_host, _options, done) => done(null, answers));
  const resolve = (all: boolean) =>
    new Promise((resolve, reject) => {
      publicLookup("example.invalid", { all }, (err, addresses) =>
        err ? reject(err) : resolve(addresses),
      );
    });
  await expect(resolve(false)).resolves.toEqual("8.8.8.8");
  await expect(resolve(true)).resolves.toEqual(answers);
  answers.push({ address: "::1", family: 6 });
  await expect(resolve(true)).rejects.toMatchObject({ code: "private_webhook_blocked" });
});

function download(body: ReadableStream<Uint8Array> | string, force = false) {
  vi.stubGlobal("fetch", async () => new Response(body));
  return new ApiClient().request({
    method: "GET",
    path: "/file",
    operationName: "test",
    skipAuth: true,
    outputFile: join(dir, "export"),
    force,
  });
}

function cacheDownload() {
  vi.stubEnv("RAINDROP_ACCESS_TOKEN", randomUUID());
  return new ApiClient().request({
    method: "GET",
    path: "/raindrop/123/cache",
    operationName: "bookmark.download",
    outputFile: join(dir, "cache"),
  });
}

it.each(["s3.amazonaws.com", "copies.s3.eu-west-1.amazonaws.com", "s3-us-west-2.amazonaws.com"])(
  "downloads a permanent copy from %s with a fresh, credential-free request",
  async (host) => {
    const location = `https://${host}/archive/copy?part=a%2Bb&version=2`;
    const first = new Response("redirect", { status: 307, headers: { location } });
    const requests: { url: string; init: RequestInit }[] = [];
    vi.stubGlobal("fetch", async (url: URL, init: RequestInit) => {
      requests.push({ url: url.href, init });
      return requests.length === 1 ? first : new Response("saved");
    });
    await expect(cacheDownload()).resolves.toMatchObject({ bytes: 5 });
    expect(await readFile(join(dir, "cache"), "utf8")).toBe("saved");
    expect(first.bodyUsed).toBe(true);
    expect(requests.length).toBe(2);
    const [api, copy] = requests;
    expect(api?.init.redirect).toBe("manual");
    expect(new Headers(api?.init.headers).has("authorization")).toBe(true);
    expect(copy?.url).toBe(location);
    expect(copy?.init.method).toBe("GET");
    expect(copy?.init.redirect).toBe("error");
    expect(copy?.init.credentials).toBe("omit");
    expect(copy?.init.referrerPolicy).toBe("no-referrer");
    expect([...new Headers(copy?.init.headers).keys()]).toEqual([]);
    expect(copy?.init.signal).toBeInstanceOf(AbortSignal);
    expect(copy?.init.signal).toBe(api?.init.signal);
  },
);

it.each([
  [302, "https://s3.amazonaws.com/file"],
  [307, ""],
  [307, "/file"],
  [307, "http://s3.amazonaws.com/file"],
  [307, "https://s3.amazonaws.com.invalid/file"],
  [307, "https://not-s3.amazonaws.com/file"],
  [307, "https://s3-website-us-east-1.amazonaws.com/file"],
  [307, "https://user@s3.amazonaws.com/file"],
  [307, "https://s3.amazonaws.com:8443/file"],
  [307, "https://s3.amazonaws.com/file#fragment"],
  [307, "https://127.0.0.1/file"],
  [307, "https://[::1]/file"],
] as const)("blocks unexpected permanent copy redirects (%i, %s)", async (status, location) => {
  let calls = 0;
  vi.stubGlobal("fetch", async () => {
    calls++;
    return new Response(null, { status, headers: { location } });
  });
  await expect(cacheDownload()).rejects.toMatchObject({ code: "download_redirect_blocked" });
  expect(calls).toBe(1);
  expect(await readdir(dir)).toEqual([]);
});

it.each([307, 401, 503, "network", "stream"] as const)(
  "does not retry, follow redirects or report signed URLs on a failed S3 request (%s)",
  async (failure) => {
    const location = `https://s3.amazonaws.com/archive/copy?signature=${randomUUID()}`;
    let calls = 0;
    vi.stubGlobal("fetch", async () => {
      if (++calls === 1) return new Response(null, { status: 307, headers: { location } });
      if (failure === "network") throw new Error(location);
      if (failure === "stream")
        return new Response(new ReadableStream({ start: (c) => c.error(new Error(location)) }));
      return Response.json({ location }, { status: failure, headers: { location } });
    });
    const error = await cacheDownload().catch((e: unknown) => e);
    if (!(error instanceof CLIError)) throw new Error("Expected a structured download error");
    expect(error.code).toBe("download_failed");
    expect(JSON.stringify(error.envelope()).includes(location)).toBe(false);
    expect(calls).toBe(2);
    expect(await readdir(dir)).toEqual([]);
  },
);

it("preserves a file that appears during streaming unless overwrite is explicit", async () => {
  let writer: ReadableStreamDefaultController<Uint8Array>;
  const pending = download(
    new ReadableStream({
      start(controller) {
        writer = controller;
      },
    }),
  );
  await vi.waitFor(async () =>
    expect((await readdir(dir)).some((name) => name.endsWith(".tmp"))).toBe(true),
  );
  const target = join(dir, "export");
  await writeFile(target, "concurrent");
  writer!.enqueue(Buffer.from("later"));
  writer!.close();
  await expect(pending).rejects.toMatchObject({ code: "output_exists" });
  expect(await readFile(target, "utf8")).toBe("concurrent");
  await download("replacement", true);
  expect(await readFile(target, "utf8")).toBe("replacement");
  expect(await readdir(dir)).toEqual(["export"]);
});

it("removes the temporary download when the stream fails", async () => {
  await expect(
    download(
      new ReadableStream({
        start(controller) {
          controller.error(new Error("interrupted"));
        },
      }),
    ),
  ).rejects.toThrow("interrupted");
  expect(await readdir(dir)).toEqual([]);
});

it("bounds both streamed response buffering and open-ended pagination", async () => {
  await expect(
    readResponse(new Response(new Uint8Array(16 * 1024 * 1024 + 1))),
  ).rejects.toMatchObject({ code: "size_limit" });
  const page = vi.fn(async (n: number) => ({ items: [{ _id: n }] }));
  await expect(renderPages({ page: 0, limit: 1, all: true }, page, [])).rejects.toMatchObject({
    code: "page_limit",
  });
  expect(page).toHaveBeenCalledTimes(1000);
});
