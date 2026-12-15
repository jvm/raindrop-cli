import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createMockServer } from "./helpers/mock-server.js";

describe("live smoke policy", () => {
  it.each([
    [200, true],
    [200, false],
    [403, false],
  ] as const)("prints only fixed status for HTTP %i, valid=%s", async (status, valid) => {
    const server = await createMockServer();
    const dir = await mkdtemp(join(tmpdir(), "rd-smoke-"));
    try {
      server.addRoute({
        method: "GET",
        path: "/user",
        status,
        body: { result: true, user: { _id: valid ? 42 : null, name: randomUUID() } },
      });
      const outcome = await new Promise<boolean>((resolve) => {
        execFile(
          process.execPath,
          ["--import", "tsx", "test/smoke/live-smoke.ts"],
          {
            env: {
              PATH: process.env.PATH,
              RAINDROP_CONFIG_DIR: dir,
              RAINDROP_BASE_URL: server.url,
              RAINDROP_ACCESS_TOKEN: randomUUID(),
            },
          },
          (error, stdout, stderr) =>
            resolve(
              valid
                ? !error && stdout === "Smoke passed\n" && stderr === ""
                : error?.code === 1 && stdout === "" && stderr === "Smoke failed\n",
            ),
        );
      });
      expect(outcome).toBe(true);
      expect(server.requests.map(({ method, url }) => [method, url])).toEqual([["GET", "/user"]]);
    } finally {
      await server.close();
      await rm(dir, { recursive: true, force: true });
    }
  });
  it("does not permanently empty Trash", async () => {
    const text = await readFile("test/smoke/live-smoke.ts", "utf8");
    expect(text).not.toContain("/collection/-99");
    expect(text).not.toContain("empty-trash");
  });
});
