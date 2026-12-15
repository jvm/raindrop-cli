# Output and Error Contract

## Success stdout

Default stdout is JSON. Human output is opt-in with `--human` where available.

Single-object responses preserve the Raindrop API response shape. Bounded list commands add pagination metadata where possible:

```json
{
  "result": true,
  "items": [],
  "page": 0,
  "perpage": 50,
  "count": 0,
  "truncated": false
}
```

## Pagination and streaming

`bookmark list`, `bookmark search` and `highlight list` start at `--page 0`. `--limit` is the page size (1–50, default 50 unless configured). A partial result includes `next_page`. Use `--all` to fetch the remaining pages, starting at the requested page. The JSON envelope then reports the starting page, the page size and the combined items. The API total can include earlier pages.

```bash
raindrop bookmark list --all --fields _id,title --compact
raindrop bookmark search "#api" --ndjson --all | jq -r '.link'
raindrop highlight list --fields text,color --human
```

`--fields` selects top-level item keys; missing keys are omitted. `--compact` removes JSON indentation. `--ndjson` writes one item per line without metadata, buffering one page at a time. An empty stream means no items. Check the process exit code: a later page can fail after earlier rows were written. Do not mix `--human` with JSON modes. File exports, shell completion, version and help have their own output formats.

`library duplicates` and `library broken` use the same page envelope. `library check` uses `counts` with `null` for unavailable fields. `library organize` returns a preview with `target` and `items`; `library apply` reports `applied` IDs. `import bookmarks` reports `planned`, `skipped` and, after saving, `created`. On partial writes, check `error.details` and exit code 6 before retrying.

MCP results depend on the advertised tool. `bookmark content` wraps its result in `content` and the two library checks in `findings`. Semantic search marks the page `source: "mcp"`; plain text results appear as `{"text":"..."}` rows. The presence of a tool is not proof of subscription access.

## Introspection

`--request-schema` describes positional arguments and command flags as properties, using names without leading dashes. Values are CLI strings, booleans for switches, or arrays for repeated inputs. `--response-schema` describes default JSON output; additional API fields are allowed. Neither flag requires authentication, placeholder arguments or a mutation. For example:

```bash
raindrop collection sharing invite --request-schema
raindrop bookmark list --response-schema
raindrop agent-context --command bookmark.bulk-delete
```

The command ID uses dots. `safety.mutates` includes potential local writes. `safety.requires_force` indicates confirmation for normal execution; `safety.dry_run` indicates preview support. `api.request` requires confirmation for DELETE. Check `--help` for conditional requirements and overwrite behavior.

`agent-context` lists `command_aliases` and `valid_values.system_collection_aliases`. For example `drop.search` resolves to `bookmark.search`. Schemas, command IDs and numeric system collection labels retain their original names.

`--dry-run` takes precedence over `--force`. Commands such as `highlight delete` may read current data to build a preview. `api request --dry-run` checks the destination without sending a request. It reports the method, origin, profile and authentication mode, not the path, query or body. Webhook delivery receipts also report only the origin because paths and queries can contain secrets.

## Errors stderr

Unknown commands, parser errors and action failures use structured JSON on stderr. Without diagnostics, a usage error produces no stdout and exits with code 2. `--debug` adds separate diagnostics to stderr.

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

Optional error fields include `request_id`, `status`, `valid_values`, `usage`, `details`, and `rate_limit`.

## Exit codes

| Code | Meaning                                    |
| ---: | ------------------------------------------ |
|    0 | Success                                    |
|    1 | API/network/file/protocol error            |
|    2 | Usage/validation error                     |
|    3 | Authentication/authorization error         |
|    4 | Rate-limited (HTTP 429)                    |
|    5 | Wait timeout                               |
|    6 | Partial success in explicit bulk operation |
