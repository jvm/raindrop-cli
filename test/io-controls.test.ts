import type { LookupAddress } from "node:dns";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { readResponse } from "../src/core/body.js";
import { ApiClient, requestUrl } from "../src/core/client.js";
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
