import { Command } from "commander";
import { requestTimeout } from "../core/duration.js";
import { dirname } from "node:path";
import { writeFile, mkdir } from "../core/safe-io.js";
import { feedbackPath } from "../core/paths.js";
import { CLIError, ExitCode } from "../core/errors.js";
import { table } from "../core/output.js";
import { postWebhook } from "../core/webhook.js";
import { requireForce } from "../core/validators.js";
import { rootOptions, render, withErrors, readJsonl, appendJsonl } from "./shared.js";

export function registerFeedback(program: Command): void {
  const fb = program.command("feedback").description("Record local feedback");
  fb.argument("<message>").action(
    withErrors(async (message, _opts, cmd) => {
      if (!message.trim())
        throw new CLIError({
          code: "missing_argument",
          message: "Provide a feedback message",
          exitCode: ExitCode.Usage,
        });
      const entry = { ts: new Date().toISOString(), message };
      await appendJsonl(feedbackPath(), entry);
      await render({ result: true, entry }, `recorded feedback`, rootOptions(cmd));
    }),
  );
  fb.command("list").action(
    withErrors(async (_opts, cmd) => {
      const items = await readJsonl(feedbackPath());
      await render({ result: true, items }, table(items, ["ts", "message"]), rootOptions(cmd));
    }),
  );
  fb.command("clear")
    .option("--force")
    .action(
      withErrors(async (opts, cmd) => {
        requireForce(opts.force, "feedback clear");
        await truncateFile(feedbackPath());
        await render({ result: true }, "cleared feedback", rootOptions(cmd));
      }),
    );
  fb.command("send")
    .option("--endpoint <url>")
    .option("--allow-private-webhook")
    .option("--force")
    .action(
      withErrors(async (opts, cmd) => {
        const endpoint = opts.endpoint ?? process.env.RAINDROP_FEEDBACK_ENDPOINT;
        if (!endpoint)
          throw new CLIError({
            code: "endpoint_required",
            message: "Provide --endpoint or RAINDROP_FEEDBACK_ENDPOINT",
            hint: "raindrop feedback send --endpoint https://example.com/api/feedback",
            exitCode: ExitCode.Usage,
          });
        const items = await readJsonl(feedbackPath());
        const response = await postWebhook(
          endpoint,
          { source: "raindrop-cli", items },
          {
            allowPrivate: Boolean(opts.allowPrivateWebhook),
            timeout: requestTimeout(rootOptions(cmd)),
          },
        );
        if (opts.force) await truncateFile(feedbackPath());
        await render(
          { result: true, sent: items.length, webhook: response },
          `sent ${items.length} feedback item(s)`,
          rootOptions(cmd),
        );
      }),
    );
}

async function truncateFile(path: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  await writeFile(path, "", { mode: 0o600 });
}
