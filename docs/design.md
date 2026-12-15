# Design

`src/cli.ts` registers the command groups under `src/commands/`. `src/core/` contains the HTTP client, validators, pagination, output and command discovery. `spec/commands.yaml` supplies summaries and examples for help, the agent context and generated references. The Commander tree supplies flags and argument requirements.

## Contracts

- Stdout is JSON by default.
- CLI-rendered errors are structured JSON on stderr.
- Human output is opt-in with `--human`.
- Destructive operations, merges, job pruning and bookmark bulk commands require `--force` to apply. Preview first with `--dry-run`. Bookmark import preview still sends HTML and URL checks to the configured API.
- Buffered API responses, JSON inputs, HTML imports and local JSONL reads are limited to 16 MiB each. Use file delivery for large exports. Paginated lists stop with an error after 1,000 pages or 64 MiB of JSON, including streamed output. Already emitted NDJSON is not rolled back. Imports allow 32 folder levels and 10,000 bookmarks.
- Paginated operations request one page unless the caller specifies `--all`. Use `--ndjson` to avoid accumulating all pages in memory.
- `--output` is sugar for `--deliver=file:<path>` and is mutually exclusive with `--deliver`.
- File delivery without `--force` requires hard-link support on the destination filesystem. If the destination appears during a transfer, delivery fails without replacing it. Only use `--force` when replacement is intended.

## Auth precedence

1. `RAINDROP_ACCESS_TOKEN`
2. Selected profile credentials

`default` is selected only when no other profile is active.

## Runtime precedence

1. Explicit flags
2. Environment variables
3. Active profile defaults
4. Config file
5. Built-in defaults

## API mapping

The CLI uses Raindrop.io REST endpoints under `https://api.raindrop.io/rest/v1` and preserves raw JSON fields in machine output. Human output reads only stable common fields.

The [Raindrop 7 web beta](https://blog.raindrop.io/v7/) uses Drops, Inbox and Deleted. CLI aliases resolve to the original command IDs and system collection IDs. Keep `--sort -sort` while the public [v1 list contract](https://developer.raindrop.io/v1/raindrops/multiple) supports it. Collection trees use roots and children, not `user.groups`. `test/v7-compat.test.ts` checks these assumptions.

The optional [MCP integration](https://help.raindrop.io/integrations/mcp) uses Streamable HTTP at `https://api.raindrop.io/rest/v2/ai/mcp`, not a general REST v2 API. Only explicit MCP commands load the SDK. They discover tools each time, allow only four read operations and reject incompatible scopes. The transport does not follow redirects, forward credentials to another endpoint, or accept a custom API or token URL. A read-only client does not reduce the permissions of the underlying token.
