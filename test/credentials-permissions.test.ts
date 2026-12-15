import {
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { execFileSync } from "node:child_process";
import {
  assertPrivateFile,
  fixPrivateFilePermissions,
  readCredentials,
  writeCredentials,
} from "../src/core/config.js";
import { runCli } from "./helpers/run-cli.js";

describe("credentials permissions", () => {
  it.skipIf(process.platform === "win32")(
    "replaces a symlink without modifying its target",
    async () => {
      const dir = await mkdtemp(join(tmpdir(), "rd-cred-"));
      try {
        vi.stubEnv("RAINDROP_CONFIG_DIR", dir);
        const target = join(dir, "unrelated");
        const destination = join(dir, "credentials.json");
        await writeFile(target, "untouched");
        const { mode } = await stat(target);
        await symlink(target, destination);

        await expect(readCredentials()).rejects.toMatchObject({
          code: "credentials_insecure_permissions",
        });
        await expect(fixPrivateFilePermissions(destination)).rejects.toMatchObject({
          code: "credentials_insecure_permissions",
        });
        await writeCredentials({ profiles: {} });

        const saved = await lstat(destination);
        expect(saved.isFile()).toBe(true);
        expect(saved.mode & 0o777).toBe(0o600);
        expect(await readFile(target, "utf8")).toBe("untouched");
        expect((await stat(target)).mode).toBe(mode);
      } finally {
        vi.unstubAllEnvs();
        await rm(dir, { recursive: true, force: true });
      }
    },
  );

  it.runIf(process.platform === "win32")(
    "checks and repairs Windows ACLs and fails closed if unavailable",
    async () => {
      const dir = await mkdtemp(join(tmpdir(), "rd-acl-"));
      try {
        vi.stubEnv("RAINDROP_CONFIG_DIR", dir);
        const path = join(dir, "credentials.json");
        await writeCredentials({ profiles: {} });
        await assertPrivateFile(path);
        execFileSync("icacls", [path, "/grant", "*S-1-1-0:R"]);
        await expect(readCredentials()).rejects.toMatchObject({
          code: "credentials_insecure_permissions",
        });
        await fixPrivateFilePermissions(path);
        await assertPrivateFile(path);
        vi.stubEnv("SystemRoot", dir);
        await expect(readCredentials()).rejects.toMatchObject({
          code: "credentials_insecure_permissions",
        });
      } finally {
        vi.unstubAllEnvs();
        await rm(dir, { recursive: true, force: true });
      }
    },
    30000,
  );

  it("preserves the previous file and removes the temporary file on failure", async () => {
    const dir = await mkdtemp(join(tmpdir(), "rd-cred-"));
    try {
      vi.stubEnv("RAINDROP_CONFIG_DIR", dir);
      const destination = join(dir, "credentials.json");
      await writeFile(destination, "previous", { mode: 0o600 });
      const invalid = {
        profiles: {},
        toJSON() {
          throw new Error("serialization failed");
        },
      };

      await expect(writeCredentials(invalid)).rejects.toThrow("serialization failed");

      expect(await readFile(destination, "utf8")).toBe("previous");
      expect(await readdir(dir)).toEqual(["credentials.json"]);
    } finally {
      vi.unstubAllEnvs();
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("stores credentials with 0600 permissions", async () => {
    const dir = await mkdtemp(join(tmpdir(), "rd-cred-"));
    try {
      const result = await runCli(["auth", "login", "--token", "my-secret-token"], {
        configDir: dir,
      });
      expect(result.code).toBe(0);

      // Verify file permissions
      if (process.platform !== "win32") {
        const s = await stat(join(dir, "credentials.json"));
        const mode = s.mode & 0o777;
        expect(mode).toBe(0o600);
      }

      // Verify credentials are stored
      const content = JSON.parse(await readFile(join(dir, "credentials.json"), "utf8"));
      expect(content.profiles.default.access_token).toBe("my-secret-token");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("refuses to use group/world-readable credentials", async () => {
    const dir = await mkdtemp(join(tmpdir(), "rd-cred-"));
    try {
      await mkdir(dir, { recursive: true });
      await writeFile(
        join(dir, "credentials.json"),
        JSON.stringify({
          profiles: { default: { access_token: "tok", token_type: "Bearer" } },
        }),
        "utf8",
      );
      // Make it world-readable
      if (process.platform !== "win32") {
        const { chmod } = await import("node:fs/promises");
        await chmod(join(dir, "credentials.json"), 0o644);
      }

      const result = await runCli(["auth", "status"], { configDir: dir });
      if (process.platform !== "win32") {
        expect(result.code).not.toBe(0);
        const err = JSON.parse(result.stderr);
        expect(err.error.code).toBe("credentials_insecure_permissions");
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("stores token in named profile", async () => {
    const dir = await mkdtemp(join(tmpdir(), "rd-cred-"));
    try {
      const result = await runCli(["--profile", "work", "auth", "login", "--token", "work-token"], {
        configDir: dir,
      });
      expect(result.code).toBe(0);
      const parsed = JSON.parse(result.stdout);
      expect(parsed.profile).toBe("work");

      const content = JSON.parse(await readFile(join(dir, "credentials.json"), "utf8"));
      expect(content.profiles.work.access_token).toBe("work-token");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("logout removes profile credentials", async () => {
    const dir = await mkdtemp(join(tmpdir(), "rd-cred-"));
    try {
      // Login
      const login = await runCli(["auth", "login", "--token", "tok"], {
        configDir: dir,
      });
      expect(login.code).toBe(0);
      // Logout
      const result = await runCli(["auth", "logout", "--force"], {
        configDir: dir,
      });
      expect(result.code).toBe(0);

      const content = JSON.parse(await readFile(join(dir, "credentials.json"), "utf8"));
      expect(content.profiles.default).toBeUndefined();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
