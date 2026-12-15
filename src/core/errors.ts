export const ExitCode = {
  Success: 0,
  Failure: 1,
  Usage: 2,
  Auth: 3,
  RateLimited: 4,
  WaitTimeout: 5,
  Partial: 6,
} as const;

export type ExitCodeValue = (typeof ExitCode)[keyof typeof ExitCode];

export type ErrorEnvelope = {
  error: {
    code: string;
    message: string;
    hint?: string;
    status?: number;
    valid_values?: string[];
    usage?: string;
    details?: unknown;
    request_id?: string;
    rate_limit?: Record<string, string | number>;
  };
};

export class CLIError extends Error {
  readonly code: string;
  readonly exitCode: ExitCodeValue;
  readonly hint: string | undefined;
  readonly status: number | undefined;
  readonly validValues: string[] | undefined;
  readonly usage: string | undefined;
  readonly details: unknown;
  readonly requestId: string | undefined;
  readonly rateLimit: Record<string, string | number> | undefined;

  constructor(input: {
    code: string;
    message: string;
    exitCode?: ExitCodeValue;
    hint?: string;
    status?: number;
    validValues?: string[];
    usage?: string;
    details?: unknown;
    requestId?: string;
    rateLimit?: Record<string, string | number>;
  }) {
    super(input.message);
    this.name = "CLIError";
    this.code = input.code;
    this.exitCode = input.exitCode ?? ExitCode.Failure;
    this.hint = input.hint;
    this.status = input.status;
    this.validValues = input.validValues;
    this.usage = input.usage;
    this.details = input.details;
    this.requestId = input.requestId;
    this.rateLimit = input.rateLimit;
  }

  envelope(): ErrorEnvelope {
    return {
      error: {
        code: this.code,
        message: this.message,
        ...(this.hint ? { hint: this.hint } : {}),
        ...(this.status ? { status: this.status } : {}),
        ...(this.validValues ? { valid_values: this.validValues } : {}),
        ...(this.usage ? { usage: this.usage } : {}),
        ...(this.requestId ? { request_id: this.requestId } : {}),
        ...(this.rateLimit ? { rate_limit: this.rateLimit } : {}),
        ...(this.details !== undefined ? { details: this.details } : {}),
      },
    };
  }
}

export function redactText(text: string, credential?: string): string {
  const clean = text.replace(/Bearer\s+\S+/gi, "[redacted]");
  return credential ? clean.replaceAll(credential, "[redacted]") : clean;
}

export function redact(value: unknown, credential?: string): unknown {
  if (Array.isArray(value)) return value.map((item) => redact(item, credential));
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, val]) => [
        key,
        /token|secret|password|authorization|api[_-]?key|cookie/i.test(key)
          ? "[redacted]"
          : redact(val, credential),
      ]),
    );
  }
  return typeof value === "string" ? redactText(value, credential) : value;
}

export function toCLIError(error: unknown): CLIError {
  if (error instanceof CLIError) return error;
  if (error instanceof Error) {
    if (error.name === "TimeoutError" || error.name === "AbortError")
      return new CLIError({
        code: "request_timeout",
        message: "HTTP request timed out",
        hint: "Increase --request-timeout if needed. Check mutation status before retrying.",
      });
    if (error instanceof SyntaxError)
      return new CLIError({ code: "invalid_json", message: "Invalid JSON input or response" });
    if ("code" in error && error.code === "ERR_INVALID_URL")
      return new CLIError({
        code: "invalid_url",
        message: "Invalid URL",
        exitCode: ExitCode.Usage,
      });
    return new CLIError({
      code: "unexpected_error",
      message: redactText(error.message),
      details: redact(error),
    });
  }
  return new CLIError({ code: "unexpected_error", message: String(error) });
}
