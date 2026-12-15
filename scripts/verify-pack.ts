import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { strict as assert } from "node:assert";
import pkg from "../package.json" with { type: "json" };

const exec = promisify(execFile);

function pnpm(cwd: string, ...args: string[]) {
  // Avoid launching a .cmd shim through a shell on Windows.
  const cli = process.env.npm_execpath;
  const useNode = cli && /\.[cm]?js$/i.test(cli);
  return exec(useNode ? process.execPath : (cli ?? "pnpm"), useNode ? [cli, ...args] : args, {
    cwd,
    env: { ...process.env, RAINDROP_TELEMETRY: "0", RAINDROP_CONFIG_DIR: join(cwd, ".smoke") },
  });
}

async function main() {
  const dir = await mkdtemp(join(tmpdir(), "raindrop-cli-pack-"));
  try {
    const tarball = process.argv[2] ? resolve(process.argv[2]) : join(dir, "package.tgz");
    if (!process.argv[2]) await pnpm(process.cwd(), "pack", "--out", tarball);
    const { stdout } = await exec("tar", ["-tzf", tarball]);
    const files = stdout.trim().split(/\r?\n/);
    const listing = await exec("tar", ["-tvzf", tarball]);
    assert(
      listing.stdout
        .trimEnd()
        .split(/\r?\n/)
        .every((line) => line.startsWith("-")),
      "Only regular files may be published",
    );
    assert.equal(new Set(files).size, files.length, "Duplicate package entries");
    assert(files.includes("package/dist/cli.js"));
    assert(files.includes("package/package.json"));
    const allowed = [
      /^package\/(?:package\.json|LICENSE|(?:README|SECURITY|CHANGELOG|CONTRIBUTING)\.md)$/,
      /^package\/dist\/(?:commands\/|core\/|generated\/)?[\w-]+\.(?:js(?:\.map)?|d\.ts)$/,
      /^package\/docs\/(?:agent-context\.schema\.json|(?:auth|commands|design|examples|output|troubleshooting)\.md)$/,
      /^package\/skills\/raindrop-cli\/(?:SKILL|references\/(?:auth|commands|output))\.md$/,
    ];
    for (const file of files) {
      assert(
        allowed.some((pattern) => pattern.test(file)),
        `Unexpected file: ${file}`,
      );
    }
    await writeFile(
      join(dir, "package.json"),
      JSON.stringify({
        name: "installation-test",
        private: true,
        packageManager: pkg.packageManager,
      }),
    );
    await pnpm(dir, "add", "--ignore-scripts", tarball);
    const run = async (...args: string[]) =>
      (await pnpm(dir, "exec", "raindrop", ...args)).stdout.trim();
    assert.equal(await run("--version"), pkg.version);
    assert.equal(JSON.parse(await run("agent-context")).version, pkg.version);
    assert.equal(
      JSON.parse(await run("bookmark", "get", "--request-schema")).command,
      "bookmark.get",
    );
    assert.match(await run("bookmark", "list", "--help"), /--ndjson/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

await main();
