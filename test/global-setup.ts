// Vitest globalSetup — runs once, before any test files. We build the
// CLI bundle so integration tests can invoke `node dist/cli.js`
// directly. Without this, tests using `runCli` would shell out to
// `pnpm tsx src/cli.ts` which costs ~2s per spawn (pnpm resolve +
// tsx load + TypeScript transpile) and makes multi-spawn tests like
// `feedback.test.ts > clears feedback with --force` (3 sequential
// spawns) flaky under parallel load.
import { execFileSync } from "node:child_process";

export async function setup() {
  // pnpm is a .cmd shim on Windows. Run its JS entry point without a shell.
  const cli = process.env.npm_execpath;
  if (cli && /\.[cm]?js$/i.test(cli)) {
    execFileSync(process.execPath, [cli, "build"], { stdio: "inherit" });
  } else {
    execFileSync("pnpm", ["build"], { stdio: "inherit" });
  }
}
