import { stripVTControlCharacters } from "node:util";

export type OutputMode = "json" | "human";

let colorEnabled = !process.env.NO_COLOR && process.stdout.isTTY;

export function setColorEnabled(enabled: boolean): void {
  colorEnabled = enabled;
}

export function isColorEnabled(): boolean {
  return colorEnabled;
}

export function writeJson(value: unknown, compact = false): void {
  process.stdout.write(`${JSON.stringify(value, null, compact ? 0 : 2)}\n`);
}

export function safeText(text: string): string {
  return stripVTControlCharacters(text).replace(/\p{Cc}/gu, " ");
}

export function writeOutput(
  value: unknown,
  human: string | undefined,
  mode: OutputMode,
  compact = false,
): void {
  if (mode === "human" && human)
    process.stdout.write(`${human.split("\n").map(safeText).join("\n")}\n`);
  else writeJson(value, compact);
}

export function table(
  rows: Array<Record<string, unknown>>,
  columns: string[],
  width = process.stdout.columns || 120,
): string {
  if (rows.length === 0) return "(none)";
  const cells = rows.map((row) =>
    columns.map((name) => safeText(String(Reflect.get(row, name) ?? ""))),
  );
  const budget = Math.max(columns.length, width - (columns.length - 1) * 2);
  const widths = columns.map((c, i) =>
    cells.reduce((n, row) => Math.max(n, Math.min(budget, row.at(i)?.length ?? 0)), c.length),
  );
  while (widths.reduce((sum, n) => sum + n, 0) > budget) {
    const largest = Math.max(...widths);
    widths.splice(widths.indexOf(largest), 1, largest - 1);
  }
  const padCol = (c: string, i: number) => {
    const size = widths.at(i) ?? c.length;
    return c.length > size ? `${c.slice(0, size - 1).toWellFormed()}…` : c.padEnd(size);
  };
  const line = columns.map(padCol).join("  ");
  const sep = widths.map((w) => "-".repeat(w)).join("  ");
  const body = cells.map((row) => row.map(padCol).join("  ")).join("\n");
  return `${line}\n${sep}\n${body}`;
}

export function keyval(obj: Record<string, unknown>, indent = ""): string {
  return Object.entries(obj)
    .filter(([, v]) => v !== undefined)
    .map(([k, v]) => {
      if (v && typeof v === "object" && !Array.isArray(v)) {
        return `${indent}${k}:\n${keyval(v as Record<string, unknown>, indent + "  ")}`;
      }
      return `${indent}${k}: ${formatVal(v)}`;
    })
    .join("\n");
}

function formatVal(v: unknown): string {
  if (v === null) return "null";
  if (v === undefined) return "";
  if (Array.isArray(v)) return v.length ? v.join(", ") : "(none)";
  return String(v);
}

/** Format a single-object human summary */
export function itemSummary(label: string, fields: Record<string, unknown>): string {
  const lines = Object.entries(fields)
    .filter(([, v]) => v !== undefined && v !== null && v !== "")
    .map(([k, v]) => {
      if (Array.isArray(v)) return `  ${k}: ${v.length ? v.join(", ") : "(none)"}`;
      return `  ${k}: ${v}`;
    });
  return `${label}\n${lines.join("\n")}`;
}
