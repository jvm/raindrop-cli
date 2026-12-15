import { describe, expect, it } from "vitest";
import { buildProgram } from "../src/cli.js";
import { commandId, schemaFor, walkCommands } from "../src/core/interface.js";
import { commandSpecs } from "../src/generated/command-specs.js";
import { table } from "../src/core/output.js";
import { runCli } from "./helpers/run-cli.js";

describe("command discovery", () => {
  it("covers every executable command and rejects invalid input before actions", async () => {
    const specs = new Map(commandSpecs.map((s) => [s.name, s]));
    const program = buildProgram();
    for (const cmd of walkCommands(program)) {
      const id = commandId(cmd);
      if (!id || (cmd.commands.length && id !== "feedback")) continue;
      const spec = specs.get(id);
      expect(spec?.summary, id).toBe(cmd.description());
      expect(cmd.helpInformation(), id).toContain("--request-schema");
      for (const opt of cmd.options) expect(opt.description, `${id} ${opt.long}`).toBeTruthy();
      for (const kind of ["request", "response"] as const) {
        expect(schemaFor(cmd, kind)).toMatchObject({ command: id, kind });
      }
      await expect(cmd.parseAsync(["--not-a-real-option"], { from: "user" })).rejects.toMatchObject(
        { exitCode: 1 },
      );
      specs.delete(id);
    }
    expect([...specs.keys()]).toEqual([]);
  });

  it.each([
    [["bookmarks"], "unknown_command"],
    [["feedback"], "missing_argument"],
    [["bookmark", "get"], "missing_argument"],
    [["bookmark", "list", "--limt"], "unknown_option"],
    [["bookmark", "bulk-delete"], "missing_option"],
    [["bookmark", "list", "--limit"], "missing_option_value"],
    [["user", "get", "extra"], "excess_arguments"],
  ] as const)("returns one structured usage error for %s", async (argv, code) => {
    const result = await runCli([...argv]);
    expect(result.code).toBe(2);
    expect(result.stdout).toBe("");
    const { error } = JSON.parse(result.stderr);
    expect(error.code).toBe(code);
    if (code === "unknown_command") expect(error.hint).toContain("bookmark");
  });

  it("inspects required arguments and options without executing a mutation", async () => {
    const request = await runCli(["collection", "sharing", "invite", "--request-schema"]);
    expect(request.code).toBe(0);
    expect(JSON.parse(request.stdout)).toMatchObject({
      command: "collection.sharing.invite",
      schema: {
        required: ["collection-id", "role"],
        properties: { role: { enum: ["member", "viewer"] } },
      },
    });
    const response = await runCli(["bookmark", "search", "--response-schema"]);
    expect(JSON.parse(response.stdout).schema.properties.items.type).toBe("array");
  });

  it("describes safety and previews confirmed operations even when --force is present", async () => {
    const context = await runCli([
      "agent-context",
      "--command",
      "bookmark.bulk-delete",
      "--compact",
    ]);
    expect(context.stdout.trim().split("\n")).toHaveLength(1);
    expect(JSON.parse(context.stdout).commands["bookmark.bulk-delete"]).toMatchObject({
      required_flags: ["--collection", "--ids"],
      safety: { mutates: true, dry_run: true, requires_force: true },
    });
    const preview = await runCli([
      "bookmark",
      "bulk-delete",
      "--collection",
      "42",
      "--ids",
      "2,3",
      "--force",
      "--dry-run",
    ]);
    expect(JSON.parse(preview.stdout)).toMatchObject({
      dry_run: true,
      target: { collection: "42", ids: "2,3" },
    });
  });

  it("includes examples, constraints, and global options in nested help", async () => {
    const help = await runCli(["bookmark", "list", "--help"]);
    expect(help.code).toBe(0);
    for (const text of ["--profile", "1–50", "-created", "Examples:", "--ndjson"])
      expect(help.stdout).toContain(text);
  });

  it.each([
    ["bookmark", "bulk-delete", "--collection", "0", "--ids", "1"],
    ["bookmark", "bulk-delete", "--collection", "42", "--ids", "1,"],
    ["collection", "delete-many", "1", "oops"],
    ["profile", "delete", "__proto__"],
  ])("rejects invalid destructive previews for %s %s", async (...args) => {
    const result = await runCli([...args, "--dry-run"]);
    expect(result.code).toBe(2);
    expect(result.stdout).toBe("");
  });

  it("removes controls and bounds table widths", () => {
    const result = table(
      [{ title: "\x1b[31mred\x1b[0m\nline", link: "x".repeat(200) }],
      ["title", "link"],
      30,
    );
    expect(result).toContain("red line");
    expect(result).not.toContain("\x1b");
    expect(result).toContain("…");
    expect(result.split("\n").every((row) => row.length <= 30)).toBe(true);
  });

  it.each([
    ["bash", "COMP_CWORD"],
    ["zsh", "compadd"],
    ["fish", "commandline"],
    ["powershell", "StartsWith($wordToComplete)"],
  ])("generates nested %s completion", async (shell, native) => {
    const result = await runCli(["completion", shell]);
    expect(result.stdout).toContain(native);
    expect(result.stdout).toContain("collection sharing");
    expect(result.stdout).toContain("--ndjson");
  });
});
