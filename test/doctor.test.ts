import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { runCli } from "./helpers/run-cli.js";

describe("doctor", () => {
  it.skipIf(process.platform === "win32")("creates a private POSIX state directory", async () => {
    const root = await mkdtemp(join(tmpdir(), "rd-doctor-"));
    try {
      await runCli(["doctor"], { env: { XDG_STATE_HOME: root } });
      expect((await stat(join(root, "raindrop"))).mode & 0o777).toBe(0o700);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
  it("runs config parseable check", async () => {
    const result = await runCli(["doctor"]);
    expect(result.code).not.toBe(2); // not a usage error
    const parsed = JSON.parse(result.stdout);
    expect(parsed.checks).toBeDefined();
    const configCheck = parsed.checks.find((c: any) => c.name === "config_parseable");
    expect(configCheck).toBeDefined();
    expect(configCheck.ok).toBe(true);
  });

  it("detects missing auth", async () => {
    const result = await runCli(["doctor"]);
    const parsed = JSON.parse(result.stdout);
    const authCheck = parsed.checks.find((c: any) => c.name === "auth_token");
    expect(authCheck).toBeDefined();
    // Without token, auth should fail
    expect(authCheck.ok).toBe(false);
  });

  it("passes auth check with env token", async () => {
    const result = await runCli(["doctor"], {
      env: { RAINDROP_ACCESS_TOKEN: "fake-token", RAINDROP_BASE_URL: "http://127.0.0.1:1" },
    });
    const parsed = JSON.parse(result.stdout);
    const authCheck = parsed.checks.find((c: any) => c.name === "auth_token");
    expect(authCheck.ok).toBe(true);
    expect(authCheck.source).toBe("env");
  });

  it("checks state dir writable", async () => {
    const result = await runCli(["doctor"]);
    const parsed = JSON.parse(result.stdout);
    const stateCheck = parsed.checks.find((c: any) => c.name === "state_dir_writable");
    expect(stateCheck).toBeDefined();
    expect(stateCheck.ok).toBe(true);
  });

  it("checks api connectivity", async () => {
    const result = await runCli(["doctor"]);
    const parsed = JSON.parse(result.stdout);
    const connCheck = parsed.checks.find((c: any) => c.name === "api_connectivity");
    expect(connCheck).toBeDefined();
  });
});
