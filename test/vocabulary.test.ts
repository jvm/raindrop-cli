import { readFile, readdir } from "node:fs/promises";
import { describe, expect, it } from "vitest";

const banned = [
  '.alias("ls")',
  '.alias("rm")',
  "--skip-confirmations",
  "--yes-really",
  "--per-page",
  "--page-size",
  "--format=json",
  "--output=json",
];

describe("vocabulary", () => {
  it("does not use banned CLI vocabulary", async () => {
    const files = (await readdir("src/commands")).map((name) => `src/commands/${name}`);
    for (const path of ["src/cli.ts", ...files]) {
      const source = await readFile(path, "utf8");
      for (const token of banned) expect(source).not.toContain(token);
    }
  });
});
