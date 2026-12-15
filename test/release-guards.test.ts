import { execFileSync, spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";

it("keeps checkout, installation and the GitHub release out of the npm publisher", async () => {
  const workflow = await readFile(".github/workflows/release.yml", "utf8");
  const publisher = workflow.split("\n  publish:\n")[1]?.split("\n  verify:\n")[0];
  expect(workflow).toContain("github.ref_protected");
  expect(workflow).toContain("mergedBy { login ... on User { databaseId } }");
  expect(workflow).not.toContain("reviewDecision");
  expect(workflow).toContain("needs: [security, reviewed]");
  expect(workflow).toContain("needs: [build, verify]");
  expect(workflow.match(/: write\b/g)).toHaveLength(2);
  expect(publisher).toContain("environment: npm");
  expect(publisher).toContain("id-token: write");
  expect(publisher).toContain("needs.build.outputs.digest");
  expect(publisher).toContain("npm publish ./raindrop-cli.tgz --ignore-scripts");
  expect(publisher).not.toMatch(/checkout|pnpm|contents: write/);
});

it("keeps optional reviewers out of the mandatory solo-maintainer checks", async () => {
  const { rules } = JSON.parse(await readFile(".github/main-ruleset.json", "utf8"));
  const parameters = (type: string) =>
    rules.find((rule: { type: string }) => rule.type === type).parameters;
  expect(parameters("pull_request")).toMatchObject({
    required_approving_review_count: 0,
    require_last_push_approval: false,
    required_review_thread_resolution: true,
  });
  const checks = parameters("required_status_checks");
  expect(checks.strict_required_status_checks_policy).toBe(true);
  expect(checks.required_status_checks).toHaveLength(10);
  for (const check of checks.required_status_checks) expect(check.integration_id).toBe(15368);
  expect(parameters("code_scanning").code_scanning_tools).toMatchObject([
    { tool: "CodeQL", security_alerts_threshold: "high_or_higher" },
  ]);
});

it.skipIf(spawnSync("jq", ["--version"]).status !== 0)(
  "accepts only the exact owner-merged main PR in the release workflow",
  async () => {
    const workflow = await readFile(".github/workflows/release.yml", "utf8");
    const filter = workflow.match(/jq -e --arg sha "\$GITHUB_SHA" '(any\([^']+)'/)?.[1];
    if (!filter) throw new Error("Missing release PR predicate");
    const pr = {
      merged: true,
      baseRepository: { nameWithOwner: "jvm/raindrop-cli" },
      baseRefName: "main",
      mergeCommit: { oid: "release" },
      mergedBy: { login: "jvm", databaseId: 60543 },
    };
    const accepts = (overrides: Partial<typeof pr>) => {
      const associatedPullRequests = { nodes: [{ ...pr, ...overrides }] };
      const input = JSON.stringify({
        data: { repository: { object: { associatedPullRequests } } },
      });
      return spawnSync("jq", ["-e", "--arg", "sha", "release", filter], { input }).status === 0;
    };
    expect(accepts({})).toBe(true);
    expect(accepts({ merged: false })).toBe(false);
    expect(accepts({ baseRepository: { nameWithOwner: "fork/raindrop-cli" } })).toBe(false);
    expect(accepts({ baseRefName: "other" })).toBe(false);
    expect(accepts({ mergeCommit: { oid: "other" } })).toBe(false);
    expect(accepts({ mergedBy: { login: "jvm", databaseId: 1 } })).toBe(false);
    expect(accepts({ mergedBy: { login: "other", databaseId: 60543 } })).toBe(false);
  },
);

it.skipIf(process.platform === "win32")(
  "separates reversible preparation from validated main-only local tagging",
  async () => {
    const dir = await mkdtemp(join(tmpdir(), "rd-release-"));
    const cwd = join(dir, "repo");
    const gitBin = execFileSync("which", ["git"], { encoding: "utf8" }).trim();
    const env = {
      HOME: dir,
      PATH: `${dir}:${process.env.PATH}`,
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_ALLOW_PROTOCOL: "none",
      GIT_BIN: gitBin,
    };
    const git = (...args: string[]) =>
      execFileSync(gitBin, args, { cwd, env, encoding: "utf8" }).trim();
    const release = (args: string, mode = "ok") =>
      execFileSync(
        process.execPath,
        [
          "--import",
          "tsx",
          "--input-type=module",
          "-e",
          `
      import extension from "./.pi/extensions/release/index.ts";
      process.chdir(process.argv[1]);
      let command;
      extension({registerCommand: (_, c) => command = c});
      const ui = {
        notify: (message,level) => console.log(level, message),
        editor: (_, draft) => draft,
        confirm: title => !title.startsWith("Keep") && !title.startsWith("Create"),
      };
      await command.handler(process.argv[2],{ui});
    `,
          cwd,
          args,
        ],
        { env: { ...env, MODE: mode }, encoding: "utf8", timeout: 10000 },
      );
    try {
      await mkdir(cwd);
      await writeFile(
        join(dir, "git"),
        `#!/bin/sh
case "$1" in
  ls-remote) printf '%s\\trefs/heads/main\\n' "$("$GIT_BIN" rev-parse HEAD)" ;;
  push|fetch) exit 1 ;;
  *) exec "$GIT_BIN" "$@" ;;
esac
`,
        { mode: 0o700 },
      );
      await writeFile(
        join(dir, "pnpm"),
        `#!/bin/sh
case "$1" in
  codegen) mkdir -p docs && echo generated >docs/commands.md ;;
  validate)
    if [ "$MODE" = dirty ]; then touch surprise; fi
    if [ "$MODE" = changed ]; then git commit --allow-empty -qm "Advance fixture"; fi
    test "$MODE" != fail ;;
  *) exit 1 ;;
esac
`,
        { mode: 0o700 },
      );
      await writeFile(
        join(cwd, "package.json"),
        JSON.stringify({ name: "@mocito/raindrop-cli", version: "1.0.0" }),
      );
      await writeFile(join(cwd, "CHANGELOG.md"), "## [Unreleased]\n\n- Change\n");
      git("init", "-q", "-b", "main");
      git("config", "user.name", "Test");
      git("config", "user.email", "test@example.invalid");
      git("remote", "add", "origin", "https://github.com/jvm/raindrop-cli.git");
      git("add", ".");
      git("commit", "-qm", "Initial fixture");
      const start = git("rev-parse", "HEAD");
      expect(release("1.0.1 --yes", "fail")).toContain("validate failed");
      expect(git("status", "--porcelain")).toBe("");
      expect(release("1.0.1")).toContain("files restored");
      expect(git("status", "--porcelain")).toBe("");
      expect(release("1.0.1 --yes")).toContain("Prepared v1.0.1");
      expect(git("rev-parse", "HEAD")).toBe(start);
      expect(release("tag 1.0.1 --yes")).toContain("clean checkout");
      git("add", ".");
      git("commit", "-qm", "Review fixture");
      git("switch", "-qc", "feature");
      expect(release("tag 1.0.1 --yes")).toContain("main only");
      git("switch", "-q", "main");
      expect(release("tag 1.0.2 --yes")).toContain("exact package version");
      git("remote", "set-url", "--push", "origin", "https://example.invalid/fixture.git");
      expect(release("tag 1.0.1 --yes")).toContain("Unexpected origin");
      git("remote", "set-url", "--push", "origin", "https://github.com/jvm/raindrop-cli.git");
      expect(release("tag 1.0.1 --yes", "changed")).toContain("HEAD changed");
      expect(release("tag 1.0.1 --yes", "fail")).toContain("error");
      release("tag 1.0.1");
      expect(git("tag", "--list")).toBe("");
      expect(release("tag 1.0.1 --yes")).toContain("Created v1.0.1 locally");
      expect(git("rev-parse", "v1.0.1^{}")).toBe(git("rev-parse", "HEAD"));
      expect(release("tag 1.0.1 --yes", "dirty")).toContain("clean checkout");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  },
  60000,
);
