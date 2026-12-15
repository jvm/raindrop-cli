import { createReadStream } from "./safe-io.js";
import { CLIError, ExitCode } from "./errors.js";

const MAX_BYTES = 16 * 1024 * 1024;
export function checkSize(bytes: number, limit = MAX_BYTES): void {
  if (bytes > limit)
    throw new CLIError({
      code: "size_limit",
      message: `Buffered data exceeds ${limit} bytes`,
      hint: "Use file delivery for large downloads or split the request",
    });
}

async function collect(input: AsyncIterable<Uint8Array | string>): Promise<Buffer<ArrayBuffer>> {
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of input) {
    const data = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
    bytes += data.byteLength;
    checkSize(bytes);
    chunks.push(Buffer.from(data));
  }
  return Buffer.concat(chunks);
}

export async function readResponse(response: Response) {
  return response.body ? collect(response.body) : Buffer.alloc(0);
}

export async function readStdin(): Promise<string> {
  return (await collect(process.stdin)).toString("utf8");
}

export async function readText(path: string) {
  return (await collect(createReadStream(path))).toString("utf8");
}

export async function parseData(input?: string): Promise<Record<string, unknown>> {
  if (!input) return {};
  let text: string;
  if (input === "-") text = await readStdin();
  else if (input.startsWith("@")) text = await readText(input.slice(1));
  else text = input;
  checkSize(Buffer.byteLength(text));
  try {
    const parsed = JSON.parse(text) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
      throw new Error("JSON body must be an object");
    return parsed as Record<string, unknown>;
  } catch {
    throw new CLIError({
      code: "invalid_json",
      message: "Invalid JSON data: expected an object",
      exitCode: ExitCode.Usage,
    });
  }
}

export function mergeBody(
  base: Record<string, unknown>,
  overrides: Record<string, unknown | undefined>,
): Record<string, unknown> {
  const result = { ...base };
  for (const [key, value] of Object.entries(overrides))
    if (value !== undefined) Reflect.set(result, key, value);
  return result;
}
