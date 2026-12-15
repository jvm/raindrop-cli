import { Command } from "commander";
import { requestTimeout } from "../core/duration.js";
import { CLIError, ExitCode } from "../core/errors.js";
import { postWebhook } from "../core/webhook.js";
import {
  assertRegularFile,
  exportFormats,
  collectionArg,
  validateEnum,
} from "../core/validators.js";
import { rootOptions, render, withErrors, client, fileForm } from "./shared.js";
import { registerBookmarkImport } from "./import-bookmarks.js";

export function registerImport(program: Command): void {
  const i = program.command("import").description("Import helpers");
  registerBookmarkImport(i);
  i.command("parse-url")
    .argument("<url>")
    .action(
      withErrors(async (url, _opts, cmd) =>
        render(
          await client(cmd).request({
            method: "GET",
            path: "/import/url/parse",
            query: { url },
            operationName: "import.parseUrl",
          }),
          "Parsed URL",
          rootOptions(cmd),
        ),
      ),
    );
  i.command("exists")
    .argument("<urls...>")
    .action(
      withErrors(async (urls, _opts, cmd) => {
        const response = (await client(cmd).request({
          method: "POST",
          path: "/import/url/exists",
          body: { urls },
          operationName: "import.exists",
        })) as Record<string, unknown>;
        await render({ ...response, result: true }, "URL existence check", rootOptions(cmd));
      }),
    );
  i.command("parse-file")
    .requiredOption("--file <path>")
    .action(
      withErrors(async (opts, cmd) => {
        await assertRegularFile(opts.file);
        await render(
          await client(cmd).request({
            method: "POST",
            path: "/import/file",
            multipart: await fileForm(opts.file, "import"),
            operationName: "import.parseFile",
          }),
          "Parsed file",
          rootOptions(cmd),
        );
      }),
    );
}

export function registerExport(program: Command): void {
  const e = program.command("export").description("Export bookmarks");
  e.command("bookmarks")
    .argument("<collection>")
    .argument("<format>")
    .option("--search <query>")
    .option("--output <path>")
    .option("--deliver <sink>")
    .option("--allow-private-webhook")
    .option("--force")
    .action(
      withErrors(async (collection, format, opts, cmd) => {
        validateEnum(
          format,
          exportFormats,
          "format",
          "raindrop export bookmarks 0 csv --output bookmarks.csv",
        );
        if (opts.output && opts.deliver)
          throw new CLIError({
            code: "delivery_conflict",
            message: "--output and --deliver are mutually exclusive",
            exitCode: ExitCode.Usage,
          });
        const sink = parseSink(opts.deliver ?? (opts.output ? `file:${opts.output}` : undefined));
        const exportPath = `/raindrops/${collectionArg(collection, "collection")}/export.${format}`;
        if (sink.kind !== "file") {
          const raw = await client(cmd).request({
            method: "GET",
            path: exportPath,
            query: { search: opts.search },
            operationName: "export.bookmarks",
            raw: format === "zip" ? "binary" : "text",
          });
          if (sink.kind === "stdout") {
            process.stdout.write(raw instanceof ArrayBuffer ? Buffer.from(raw) : String(raw));
            return;
          }
          await render(
            {
              result: true,
              delivered_to: `webhook:${new URL(sink.url).origin}`,
              webhook: await postWebhook(sink.url, raw, {
                allowPrivate: Boolean(opts.allowPrivateWebhook),
                timeout: requestTimeout(rootOptions(cmd)),
              }),
            },
            "Sent to webhook",
            rootOptions(cmd),
          );
          return;
        }
        await render(
          await client(cmd).request({
            method: "GET",
            path: exportPath,
            query: { search: opts.search },
            outputFile: sink.path,
            force: opts.force,
            operationName: "export.bookmarks",
          }),
          "Exported",
          rootOptions(cmd),
        );
      }),
    );
}

type Sink = { kind: "stdout" } | { kind: "file"; path: string } | { kind: "webhook"; url: string };

function parseSink(s: string | undefined): Sink {
  if (!s || s === "stdout") return { kind: "stdout" };
  if (s.startsWith("file:")) return { kind: "file", path: s.slice(5) };
  if (s.startsWith("webhook:")) return { kind: "webhook", url: s.slice(8) };
  throw new CLIError({
    code: "invalid_delivery",
    message: "Unsupported delivery sink",
    validValues: ["stdout", "file:<path>", "webhook:<url>"],
    exitCode: ExitCode.Usage,
  });
}
