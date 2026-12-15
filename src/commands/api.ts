import { Command } from "commander";
import { requestUrl, type HttpMethod } from "../core/client.js";
import { resolveRuntime } from "../core/config.js";
import { CLIError, ExitCode } from "../core/errors.js";
import { parseData } from "../core/body.js";
import { requireForce, validateEnum } from "../core/validators.js";
import { rootOptions, render, withErrors, client, collect } from "./shared.js";

export function registerApi(program: Command): void {
  program
    .command("api")
    .description("Raw API access")
    .command("request")
    .argument("<method>")
    .argument("<path>")
    .option("--query <kv>", "query", collect, [])
    .option("-d, --data <json>")
    .option("--absolute-url")
    .option("--no-auth")
    .option("--force")
    .option("--dry-run")
    .action(
      withErrors(async (method, path, opts, cmd) => {
        const m = validateEnum(
          String(method).toUpperCase(),
          ["GET", "POST", "PUT", "DELETE"],
          "method",
          "raindrop api request GET /user",
        ) as HttpMethod;
        if (m === "DELETE" && !opts.dryRun) requireForce(opts.force, "api request DELETE");
        if (/^https?:/i.test(path) && !opts.absoluteUrl)
          throw new CLIError({
            code: "absolute_url_requires_flag",
            message: "Absolute URLs require --absolute-url",
            exitCode: ExitCode.Usage,
          });
        const query = new Map<string, string>();
        for (const pair of opts.query ?? []) {
          const [k, ...rest] = String(pair).split("=");
          if (k) query.set(k, rest.join("="));
        }
        const request = {
          method: m,
          path,
          query: Object.fromEntries(query),
          body: opts.data ? await parseData(opts.data) : undefined,
          absoluteUrl: opts.absoluteUrl,
          skipAuth: opts.auth === false,
          retryable: false,
          operationName: "api.request",
        };
        if (opts.dryRun) {
          const runtime = await resolveRuntime(rootOptions(cmd));
          const { origin } = requestUrl(runtime.base_url, request);
          const target = { method: m, origin, auth: !request.skipAuth, profile: runtime.profile };
          return render(
            { result: true, dry_run: true, command: "api.request", target },
            `Dry run: ${JSON.stringify(target)}`,
            rootOptions(cmd),
          );
        }
        await render(await client(cmd).request(request), undefined, rootOptions(cmd));
      }),
    );
}
