# Raindrop CLI

Agent-friendly and script-friendly CLI for [Raindrop.io](https://raindrop.io). The binary is `raindrop`, stdout is JSON by default, and CLI-rendered errors are structured JSON on stderr.

## Why this CLI?

`raindrop` is designed for automation first:

- JSON stdout by default for reliable scripting and agent use
- structured JSON errors on stderr with stable exit codes
- bounded list operations; no hidden full-account pagination
- destructive operations require `--force`
- credentials and authorization headers are redacted from debug paths
- `agent-context` exposes machine-readable command metadata
- raw API escape hatch with `raindrop api request`

## Installation

Requires Node.js `>=24`.

```bash
npm install -g @mocito/raindrop-cli
pnpm add -g @mocito/raindrop-cli
bun add -g @mocito/raindrop-cli
```

With Homebrew:

```bash
brew tap jvm/tap
brew install raindrop-cli
```

Run without installing:

```bash
npx @mocito/raindrop-cli --help
pnpm dlx @mocito/raindrop-cli --help
bunx @mocito/raindrop-cli --help
```

As a project dev dependency:

```bash
npm install -D @mocito/raindrop-cli
pnpm add -D @mocito/raindrop-cli
bun add -d @mocito/raindrop-cli
```

## Quickstart

```bash
printf '%s' "$RAINDROP_ACCESS_TOKEN" | raindrop auth login --token-stdin
raindrop user get
raindrop bookmark add https://developer.raindrop.io --tag api --tag docs
raindrop bookmark list --collection 0 --limit 50
raindrop collection list --human
raindrop export bookmarks 0 csv --output bookmarks.csv
```

## Authentication

For local use, store a token securely:

```bash
printf '%s' "$RAINDROP_ACCESS_TOKEN" | raindrop auth login --token-stdin
raindrop auth status
```

For CI and ephemeral environments, avoid writing credentials to disk and pass the token as an environment variable:

```bash
RAINDROP_ACCESS_TOKEN=... raindrop user get
```

See [docs/auth.md](docs/auth.md) for token setup, credential paths, precedence, and OAuth notes.

Use HTTPS endpoints. Plain HTTP is only supported for local development on loopback. Automatic OAuth login requires a matching `state`; if the provider does not return it, use `--no-browser` and `--manual-code-stdin`.

## Common workflows

Preview changes with `--dry-run` before confirming with `--force`. Confirmation is required for bulk bookmark changes, tag and collection merges, and job pruning as well as deletions. Import previews still send HTML and check URLs with Raindrop.

```bash
# Search bookmarks and print titles with jq
raindrop bookmark search "#api" --collection 0 --limit 10 | jq -r '.items[].title'

# Stream only the fields needed from every matching page
raindrop bookmark search "#api" --all --ndjson --fields _id,title,link

# Search across a collection and its children, or find recent untagged items
raindrop bookmark search "typescript" --collection 123 --nested --tag development
raindrop bookmark search --untagged --updated-since 2026-01-01

# Check library health and preview suggested moves and tags for the Inbox
raindrop library check
raindrop library organize --dry-run --human

# Inspect a command or preview a deletion without changing data
raindrop bookmark get --request-schema
raindrop bookmark delete 123 --dry-run

# Add a bookmark to a collection
raindrop bookmark add https://example.com --collection 42 --tag reference

# Export all non-trash bookmarks to CSV
raindrop export bookmarks 0 csv --output bookmarks.csv

# Diagnose local config, auth, and API connectivity
raindrop doctor
```

**Raindrop 7:** `drop` and `drops` are aliases for `bookmark`. Try `raindrop drop list --collection inbox`. `inbox` (Unsorted, `-1`) and `deleted` (Trash, `-99`) select the same collections as before. Command IDs and JSON labels stay unchanged.

See [examples](docs/examples.md) for notes, reminders, bulk changes, duplicate-aware imports, and how to review a plan before applying it.

## Optional read-only MCP

Ordinary commands use REST v1. Only the following commands contact [Raindrop MCP](https://help.raindrop.io/integrations/mcp#available-tools), using your existing token and the official endpoint:

```bash
raindrop mcp tools
raindrop bookmark search "articles about learning a new language" --semantic
raindrop bookmark content 123
raindrop library misplaced
raindrop library mistagged
```

Availability depends on your plan and the tools advertised by the server. Semantic search requires Pro. There is no automatic fallback to keyword search, no arbitrary tool execution and no MCP write support.

## Discover commands

Use `raindrop bookmark list --help` for examples, valid sort keys and global options. Get machine-readable flags, arguments and safety requirements with `raindrop agent-context --command bookmark.list --compact`.

Generate completion for your shell:

```bash
# Bash
source <(raindrop completion bash)

# Zsh (after compinit)
source <(raindrop completion zsh)

# Fish
raindrop completion fish | source

# PowerShell
raindrop completion powershell | Out-String | Invoke-Expression
```

## Install telemetry

`raindrop` sends a best-effort install/update ping once per installed version. Disable it with `RAINDROP_TELEMETRY=0`. Telemetry is also disabled automatically when `CI=true` or `GITHUB_ACTIONS=true`.

## Output contract

Success output is JSON by default. Use `--compact` for one line or `--human` for readable tables where available. `bookmark list`, `bookmark search` and `highlight list` fetch **one page** unless you opt into `--all`. Use `--fields` to select item keys or `--ndjson` to stream rows. Check the exit status even if some rows arrived.

Buffered inputs and responses are limited to 16 MiB each. Use file delivery for large downloads. `--all` stops at 1,000 pages or 64 MiB; use `--page` to resume. Split imports larger than 10,000 bookmarks or 32 folder levels.

Errors are structured JSON on stderr:

```json
{
  "error": {
    "code": "auth_missing",
    "message": "No Raindrop.io access token configured",
    "hint": "Run: raindrop auth login --token-stdin, or set RAINDROP_ACCESS_TOKEN",
    "status": 401
  }
}
```

See [docs/output.md](docs/output.md) for the full stdout/stderr contract and stable exit codes.

## Agent skill

This repository publishes a `skills.sh`/Agent Skills-compatible skill at [`skills/raindrop-cli/SKILL.md`](skills/raindrop-cli/SKILL.md):

```bash
npx skills add jvm/raindrop-cli --skill raindrop-cli
```

Validate the skill locally with:

```bash
pnpm run skill:validate
```

## Documentation

- [Authentication](docs/auth.md)
- [Command reference](docs/commands.md)
- [Examples](docs/examples.md)
- [Output and error contract](docs/output.md)
- [Troubleshooting](docs/troubleshooting.md)
- [Design notes](docs/design.md)
- [Agent context schema](docs/agent-context.schema.json)
- [Security policy](SECURITY.md)
- [Contributing](CONTRIBUTING.md)
- [Changelog](CHANGELOG.md)

## Development

This repository uses pnpm.

```bash
pnpm install
pnpm validate
pnpm build
pnpm test
pnpm test:watch
pnpm lint
pnpm format
pnpm format:check
pnpm typecheck
pnpm verify-pack
```

Generated command docs and specs come from `spec/commands.yaml`. Run `pnpm codegen` after editing that file.

Tests must use mocks or local helpers and must not require live Raindrop credentials.

## Security

Never include live Raindrop access tokens, refresh tokens, client secrets, or Authorization headers in issues, logs, tests, or snapshots. Report vulnerabilities privately as described in [SECURITY.md](SECURITY.md).

## License

MIT. See [LICENSE](LICENSE).
