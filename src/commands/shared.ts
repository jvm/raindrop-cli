import { Command } from "commander";
import { openAsBlob } from "node:fs";
import { dirname } from "node:path";
import { appendFile, mkdir } from "../core/safe-io.js";
import { checkSize, readText } from "../core/body.js";
import { ApiClient } from "../core/client.js";
import { resolveRuntime } from "../core/config.js";
import { toCLIError } from "../core/errors.js";
import { writeOutput } from "../core/output.js";

type Handler<T extends unknown[] = unknown[]> = (...args: T) => Promise<void>;

export function rootOptions(cmd?: Command): any {
  return cmd?.optsWithGlobals?.() ?? {};
}

export function pickList(r: any, ...aliases: readonly string[]): any[] {
  for (const key of aliases) {
    const value = r && typeof r === "object" ? Reflect.get(r, key) : undefined;
    if (Array.isArray(value)) return value;
  }
  return [];
}

export function pickItem(r: any, ...aliases: readonly string[]): any {
  for (const key of aliases) {
    const value = r && typeof r === "object" ? Reflect.get(r, key) : undefined;
    if (value !== undefined) return value;
  }
  return r;
}

export function pickModified(response: any): number | undefined {
  for (const key of ["modified", "modifiedCount", "matchedCount"] as const) {
    const value = response && typeof response === "object" ? Reflect.get(response, key) : undefined;
    if (typeof value === "number") return value;
  }
  return undefined;
}

export async function render(value: unknown, human: string | undefined, opts: any): Promise<void> {
  const outputMode = (await resolveRuntime(opts)).output;
  writeOutput(value, human, outputMode, opts.compact);
}

export function withErrors<T extends unknown[]>(fn: Handler<T>): Handler<T> {
  return async (...args: T) => {
    try {
      await fn(...args);
    } catch (error) {
      const e = toCLIError(error);
      process.stderr.write(`${JSON.stringify(e.envelope(), null, 2)}\n`);
      process.exitCode = e.exitCode;
    }
  };
}

export function client(cmd?: Command): ApiClient {
  return new ApiClient(rootOptions(cmd));
}

export async function fileForm(path: string, fieldName: string): Promise<FormData> {
  const form = new FormData();
  const file = await openAsBlob(path, { type: "application/octet-stream" });
  if (fieldName === "import") checkSize(file.size);
  form.set(fieldName, file, path.split(/[\\/]/).pop() ?? "upload");
  return form;
}

export async function readJsonl(path: string): Promise<any[]> {
  const text = await readText(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return "";
    throw error;
  });
  return text.trim()
    ? text
        .trim()
        .split(/\n/)
        .map((line) => JSON.parse(line))
    : [];
}

export async function appendJsonl(path: string, value: unknown): Promise<void> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  await appendFile(path, `${JSON.stringify(value)}\n`, { mode: 0o600 });
}

export function collect(value: string, previous: string[] = []): string[] {
  previous.push(value);
  return previous;
}
