import { Command } from "commander";
import { parseDurationMs } from "../core/duration.js";
import { writeFile } from "../core/safe-io.js";
import { delay } from "../core/client.js";
import { jobsPath } from "../core/paths.js";
import { ExitCode } from "../core/errors.js";
import { table } from "../core/output.js";
import { backupFormats, validateEnum, requireForce } from "../core/validators.js";
import {
  rootOptions,
  pickList,
  render,
  withErrors,
  client,
  readJsonl,
  appendJsonl,
} from "./shared.js";

export function registerBackups(program: Command): void {
  const b = program.command("backup").description("Backup operations");
  b.command("list").action(
    withErrors(async (_opts, cmd) => {
      const r: any = await client(cmd).request({
        method: "GET",
        path: "/backups",
        operationName: "backup.list",
      });
      const items = pickList(r, "items", "backups");
      await render(
        r,
        table(
          items.map((x: any) => ({
            _id: x._id,
            created: x.created,
            size: x.size,
          })),
          ["_id", "created", "size"],
        ),
        rootOptions(cmd),
      );
    }),
  );
  b.command("generate")
    .option("--wait")
    .option("--timeout <duration>", "maximum wait for a new backup", "10m")
    .option("--poll-interval <duration>", "time between checks", "5s")
    .option("--resume", "resume the most recent in-progress backup job")
    .action(
      withErrors(async (opts, cmd) => {
        const waitMs = parseDurationMs(opts.timeout);
        const intervalMs = parseDurationMs(opts.pollInterval, 2_147_483_647);
        // Validate both before touching the ledger or triggering a job.
        const recentInProgress = await findInProgressJob("backup.generate", 15 * 60_000);
        const resuming = Boolean(opts.resume) && recentInProgress;
        if (!opts.resume && recentInProgress && opts.wait && process.stderr.isTTY === false) {
          await render(
            {
              result: false,
              hint: "An in-progress backup.generate job exists. Pass --resume to attach to it, or wait for the prior run to finish.",
              existing_job: recentInProgress,
            },
            "in-progress backup detected; pass --resume to attach",
            rootOptions(cmd),
          );
          process.exitCode = ExitCode.Failure;
          return;
        }
        const jobId =
          resuming && recentInProgress ? String(recentInProgress.id) : `backup-${Date.now()}`;
        let baselineId = resuming && recentInProgress ? recentInProgress.baseline_id : undefined;
        if (!resuming) {
          // Record the pre-existing latest backup id before triggering generation
          // so --wait can detect the new one rather than any pre-existing one.
          const initial = await client(cmd).request({
            method: "GET",
            path: "/backups",
            query: { perpage: 1 },
            operationName: "backup.list",
          });
          const items = pickList(initial, "items", "backups");
          baselineId = items[0]?._id ?? items[0]?.id;
        }
        const started = resuming
          ? recentInProgress
          : await client(cmd).request({
              method: "GET",
              path: "/backup",
              operationName: "backup.generate",
              retryable: false,
            });
        if (!resuming) {
          await appendJsonl(jobsPath(), {
            id: jobId,
            kind: "backup.generate",
            status: "started",
            started_at: new Date().toISOString(),
            baseline_id: baselineId,
          });
        }
        if (!opts.wait)
          return render(
            { result: true, job_id: jobId, response: started },
            "Backup generation started",
            rootOptions(cmd),
          );
        const deadline = Date.now() + waitMs;
        let last: unknown = started;
        while (Date.now() < deadline) {
          await delay(Math.min(intervalMs, deadline - Date.now()));
          if (Date.now() >= deadline) break;
          last = await client(cmd).request({
            method: "GET",
            path: "/backups",
            query: { perpage: 1 },
            operationName: "backup.list",
          });
          const items = pickList(last, "items", "backups");
          const newest = items[0]?._id ?? items[0]?.id;
          const hasNewBackup =
            newest != null && String(newest) !== "" && String(newest) !== String(baselineId);
          if (hasNewBackup) {
            await appendJsonl(jobsPath(), {
              id: jobId,
              kind: "backup.generate",
              status: "completed",
              completed_at: new Date().toISOString(),
            });
            return render(
              {
                result: true,
                job_id: jobId,
                waited: true,
                backup_id: newest,
                items,
                last,
              },
              "Backup generation complete",
              rootOptions(cmd),
            );
          }
        }
        await appendJsonl(jobsPath(), {
          id: jobId,
          kind: "backup.generate",
          status: "timeout",
          completed_at: new Date().toISOString(),
        });
        process.exitCode = ExitCode.WaitTimeout;
        await render(
          { result: false, timeout: true, last },
          "Backup generation timed out",
          rootOptions(cmd),
        );
      }),
    );
  b.command("download")
    .argument("<backup-id>")
    .argument("<format>")
    .requiredOption("--output <path>")
    .option("--force")
    .action(
      withErrors(async (id, format, opts, cmd) => {
        validateEnum(
          format,
          backupFormats,
          "format",
          "raindrop backup download 123 csv --output backup.csv",
        );
        await render(
          await client(cmd).request({
            method: "GET",
            path: `/backup/${encodeURIComponent(id)}.${format}`,
            outputFile: opts.output,
            force: opts.force,
            operationName: "backup.download",
          }),
          "Downloaded backup",
          rootOptions(cmd),
        );
      }),
    );
}

export function registerJobs(program: Command): void {
  const j = program.command("jobs").description("Local async job ledger");
  j.command("list").action(
    withErrors(async (_opts, cmd) => {
      const items = await readJsonl(jobsPath());
      await render(
        { result: true, items },
        table(items, ["id", "kind", "status", "started_at"]),
        rootOptions(cmd),
      );
    }),
  );
  j.command("get")
    .argument("<job-id>")
    .action(
      withErrors(async (id, _opts, cmd) => {
        const item = (await readJsonl(jobsPath())).findLast(
          (job: any) => String(job.id) === String(id),
        );
        await render(
          { result: Boolean(item), job_id: id, item: item ?? null },
          item ? `Job ${id}: ${item.status}` : `Job ${id} not found`,
          rootOptions(cmd),
        );
      }),
    );
  j.command("prune")
    .option("--force")
    .option("--older-than <duration>", "remove jobs older than this age", "30d")
    .option("--dry-run")
    .action(
      withErrors(async (opts, cmd) => {
        if (!opts.dryRun) requireForce(opts.force, "jobs prune");
        const cutoff = Date.now() - parseDurationMs(opts.olderThan);
        const items = await readJsonl(jobsPath());
        const kept = items.filter((job) => {
          const date = Date.parse(job.completed_at ?? job.started_at ?? job.ts);
          return !Number.isFinite(date) || date >= cutoff;
        });
        if (!opts.dryRun && items.length !== kept.length) {
          await writeFile(
            jobsPath(),
            kept.map((job) => JSON.stringify(job)).join("\n") + (kept.length ? "\n" : ""),
            { mode: 0o600 },
          );
        }
        await render(
          {
            result: true,
            ...(opts.dryRun ? { dry_run: true } : {}),
            pruned: items.length - kept.length,
            older_than: opts.olderThan,
          },
          `${opts.dryRun ? "Would prune" : "Pruned"} ${items.length - kept.length} job entries`,
          rootOptions(cmd),
        );
      }),
    );
}

async function findInProgressJob(
  kind: string,
  withinMs: number,
): Promise<Record<string, unknown> | undefined> {
  const items = await readJsonl(jobsPath());
  const latest = new Map<string, any>();
  for (const item of items) {
    if (!item || item.kind !== kind || !item.id) continue;
    latest.set(String(item.id), item);
  }
  const cutoff = Date.now() - withinMs;
  for (const job of [...latest.values()].reverse()) {
    if (job.status !== "started") continue;
    const startedAt = Date.parse(job.started_at ?? "");
    if (!Number.isFinite(startedAt) || startedAt < cutoff) continue;
    return job;
  }
  return undefined;
}
