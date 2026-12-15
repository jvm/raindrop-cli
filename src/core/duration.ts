import { CLIError, ExitCode } from "./errors.js";

const units = new Map([
  ["ms", 1],
  ["s", 1000],
  ["m", 60_000],
  ["h", 3_600_000],
  ["d", 86_400_000],
]);

export function parseDurationMs(value: string, maximum = Number.MAX_SAFE_INTEGER): number {
  const match = /^(\d+)(ms|s|m|h|d)?$/.exec(value);
  const ms = Number(match?.[1]) * (units.get(match?.[2] ?? "ms") ?? 1);
  if (!Number.isSafeInteger(ms) || ms < 1 || ms > maximum)
    throw new CLIError({
      code: "invalid_duration",
      message: `Invalid duration: ${value}`,
      hint: "Use a positive duration such as 30s, 10m or 1h",
      exitCode: ExitCode.Usage,
    });
  return ms;
}

export function requestTimeout(flags: { requestTimeout?: unknown }): number {
  return parseDurationMs(String(flags.requestTimeout ?? "30s"), 2_147_483_647);
}
