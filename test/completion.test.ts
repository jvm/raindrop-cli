import { execFileSync, spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { buildProgram } from "../src/cli.js";
import { completionScript } from "../src/core/completion.js";

const cases: [string, string][] = [
  ["bookmark list --all", "--ndjson"],
  ["--profile bookmark --json drop search list", "--semantic"],
  ["collection --profile list sharing invite 42 --email user@example.org", "--role"],
  ["bookmark update 42 --important true", "--dry-run"],
  ["bookmark add https://example.org --important", "--tag"],
  ["--profile=collection drops list --limit 2", "--fields"],
  ["bookmark list --", ""],
  ["bookmark list --limit", ""],
  ["bookmark update 42 -d", ""],
];

// Use native completion engines where installed. Bash and Zsh normally
// receive the word array and cursor index from their interactive editors.
const shells = [
  {
    name: "bash",
    exe: "bash",
    args: ["--noprofile", "--norc"],
    setup: "",
    complete: (line: string) => `COMP_WORDS=(raindrop ${line} '')
COMP_CWORD=$((\${#COMP_WORDS[@]} - 1))
_raindrop_complete
printf '%s\\n' "\${COMPREPLY[@]}"
echo END`,
  },
  {
    name: "zsh",
    exe: "zsh",
    args: ["-f"],
    setup: `compdef() { :; }
compadd() { shift; print -rl -- "$@"; }`,
    complete: (line: string) => `words=(raindrop ${line} '')
CURRENT=\${#words}
_raindrop_complete
echo END`,
  },
  {
    name: "fish",
    exe: "fish",
    args: ["--no-config"],
    setup: "",
    complete: (line: string) => `complete -C 'raindrop ${line} --'\necho END`,
  },
  {
    name: "powershell",
    exe: "pwsh",
    args: ["-NoLogo", "-NoProfile", "-NonInteractive", "-File"],
    setup: "$ErrorActionPreference = 'Stop'",
    complete: (line: string) => `$line = 'raindrop ${line} --'
(TabExpansion2 $line $line.Length).CompletionMatches.CompletionText
'END'`,
  },
];

for (const shell of shells) {
  const error: NodeJS.ErrnoException | undefined = spawnSync(shell.exe, ["--version"]).error;
  const missing =
    error?.code === "ENOENT" || (process.platform === "win32" && shell.exe !== "pwsh");
  it.skipIf(missing)(`completes after arguments and flags in ${shell.name}`, async () => {
    const dir = await mkdtemp(join(tmpdir(), "raindrop-completion-"));
    try {
      const file = join(dir, shell.name === "powershell" ? "test.ps1" : "test.sh");
      const script = completionScript(buildProgram(), shell.name);
      const queries = cases.map(([line]) => shell.complete(line)).join("\n");
      await writeFile(file, `${shell.setup}\n${script}\n${queries}\n`);
      const output = execFileSync(shell.exe, [...shell.args, file], { encoding: "utf8" });
      const results = output.trimEnd().split(/^END\r?$/m);
      expect(results).toHaveLength(cases.length + 1);
      for (const [i, [line, flag]] of cases.entries()) {
        const words = results.at(i)?.trim().split(/\s+/);
        if (flag) expect(words, line).toContain(flag);
        else expect(words, line).not.toContain("--help");
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
}
