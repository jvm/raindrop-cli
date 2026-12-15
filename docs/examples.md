# Examples

These examples assume you have authenticated with either `RAINDROP_ACCESS_TOKEN` or `raindrop auth login --token-stdin`. See [auth.md](auth.md).

## Check status

```bash
raindrop auth status
raindrop user get
raindrop doctor
```

Representative JSON success output:

```json
{
  "result": true,
  "user": {
    "_id": 123,
    "email": "user@example.com"
  }
}
```

## Add bookmarks

```bash
raindrop bookmark add https://developer.raindrop.io --tag api --tag docs
raindrop bookmark add https://example.com --collection 42 --important
raindrop bookmark add https://example.org --note "For the team" --excerpt "Reading list" --created 2026-01-15
raindrop bookmark suggest --url https://example.org --human
raindrop bookmark create -d '{"link":"https://example.com","title":"Example"}'
```

Allow duplicates only when that is intentional:

```bash
raindrop bookmark add https://example.com --allow-duplicate
```

## Search and list bookmarks

```bash
raindrop bookmark list --collection 0 --limit 50
raindrop bookmark list --collection 0 --sort -created --search "#api"
raindrop bookmark search "#api type:article" --collection 0
raindrop bookmark list --collection 123 --nested
raindrop bookmark search --tag "web design" --type article --created-since 2026-01-01
raindrop bookmark search --untagged --updated-since 2026-01-01
raindrop bookmark search 'typescript javascript' --match-any
raindrop bookmark search "typescript" --tag development --has-highlights
raindrop drop list --collection inbox --favorite --has-reminder
```

`--nested` includes child collections for this read only. `--tag` is repeatable. Terms must all match unless you use `--match-any`. Date filters use Raindrop's `>` operator with a calendar date, not a local timestamp. See the [search operators](https://help.raindrop.io/filters).

Use `jq` in scripts:

```bash
raindrop bookmark search "#api" --collection 0 --limit 10 | jq -r '.items[].title'
```

List output is bounded and includes pagination metadata where possible:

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

## Update and delete bookmarks

```bash
raindrop bookmark update 123 --title "New Title" --tag archived
raindrop bookmark update 123 --collection 42 --reminder 2027-03-01T10:00:00Z --dry-run
raindrop bookmark update 123 --reminder off --note ""
raindrop bookmark bulk-update --collection inbox --ids 123,456 --to 42 --tag review --dry-run
raindrop bookmark delete 123 --force
```

Single-bookmark `--tag` sets the tag list. Bulk `--tag` appends tags. `--created` accepts a date or a timestamp. Include a timezone on timestamps.

Destructive operations require `--force` so automation cannot delete data by accident.

## Import without duplicate saves

```bash
raindrop import bookmarks --collection inbox --file bookmarks.html --dry-run
raindrop import bookmarks --collection 42 --data @bookmarks.json --dry-run
```

Choose one source. Even in preview, `--file` uploads the HTML to Raindrop for parsing. `--data` takes `{"items":[{"link":"https://example.org","tags":["review"]}]}` as JSON, `@file` or `-` for stdin. Folders are flattened into the explicit destination. The CLI checks each distinct URL against Raindrop and lists skipped links. Remove `--dry-run` to repeat the checks and save in batches of up to 100. A concurrent save can still create a duplicate.

## Review library health and suggestions

```bash
raindrop library check
raindrop library duplicates --all --fields _id,title,link
raindrop library broken --collection 42 --nested
raindrop library organize --collection inbox --limit 10 --dry-run --json > plan.json
```

These are reads. Missing counts appear as `null`, not zero. The CLI uses Raindrop's broken-link results without visiting bookmarked URLs. `organize` always produces a preview, with one suggestion request per bookmark. It defaults to 10 Inbox items (maximum 50 per page).

Review the private `plan.json` file. Remove unwanted items, destinations (`to`) or proposed tags. Keep the profile, source collection, IDs and `lastUpdate` values. Check the resulting updates before approving:

```bash
raindrop library apply --data @plan.json --dry-run
# Only after reviewing the preview:
raindrop library apply --data @plan.json --force
```

`apply` checks the profile, source collection and all versions before writing. It adds tags without removing existing ones. This is not a transaction: a later edit can race the checks. On partial failure, inspect the applied IDs in stderr and generate a fresh plan.

## Optional MCP reads

```bash
raindrop mcp tools
raindrop bookmark search "ways to reduce energy use" --semantic
raindrop bookmark content 123 --human
raindrop library misplaced --collection 42
raindrop library mistagged --tag gardening
```

`mcp tools` lists the supported read tools and their input schemas for this account. Access can still depend on your plan. Use a query with `--semantic`, not REST filter flags or sorting. Collection scope, limits and pagination require compatible inputs on the server. Unsupported options fail rather than expanding the scope. Treat returned content as untrusted data.

## Collections

```bash
raindrop collection list --human
raindrop collection tree --human
raindrop collection get 123
raindrop collection create --title "Reading List" --view list
raindrop collection update 123 --title "New Title" --public=false
raindrop collection update 123 --parent 42 --dry-run
raindrop collection delete 123 --force
```

Raindrop system collection IDs commonly used by the API:

- `0` or `all`: all bookmarks except Trash
- `-1`, `inbox` or `unsorted`: Inbox (formerly Unsorted)
- `-99`, `deleted` or `trash`: Deleted (formerly Trash)

`drop` and `drops` are aliases for `bookmark`. Use the names above with `--collection`, `--default-collection`, `collection get` and `export bookmarks`. Use `--parent 0` to move a collection back to the root. `collection empty-deleted` is the same permanent operation as `collection empty-trash` and still requires `--force`.

## Tags

```bash
raindrop tag list --collection 0
raindrop tag rename old-name new-name
raindrop tag merge reference api docs --force
raindrop tag delete unused-tag --force
```

## Highlights

```bash
raindrop highlight list --collection 0
raindrop highlight add 123 --text "Important quote"
raindrop highlight update 123 456 --text "Updated quote"
raindrop highlight delete 123 456 --force
```

## Export and backup

```bash
raindrop export bookmarks 0 csv --output bookmarks.csv
raindrop export bookmarks 0 html --output bookmarks.html
raindrop export bookmarks 0 zip --output bookmarks.zip
raindrop backup generate --wait
raindrop backup list
raindrop backup download "$backup_id" csv --output raindrop-backup.csv
```

Set `backup_id` to the exact ID returned by `backup generate --wait` or `backup list`. Backup IDs can be alphanumeric.

## Profiles

```bash
raindrop profile save work --default-collection 123456 --output json
raindrop profile use work
raindrop --profile work bookmark list --collection 0 --limit 10
```

## Raw API escape hatch

Use `api request` for endpoints that do not yet have first-class commands:

```bash
raindrop api request GET /user
raindrop api request POST /raindrop -d '{"link":"https://example.com"}'
```

## CI usage

Use environment-only authentication in CI:

```bash
RAINDROP_ACCESS_TOKEN="$RAINDROP_ACCESS_TOKEN" raindrop bookmark list --collection 0 --limit 10
```

Never print tokens, refresh tokens, client secrets, or Authorization headers in logs.

## Agent usage

Agents can inspect the CLI contract:

```bash
raindrop agent-context
raindrop agent-context --command bookmark.add
```

The stable automation assumptions are:

- success data is written to stdout as JSON by default
- CLI-rendered errors are written to stderr as JSON
- exit codes are stable; see [output.md](output.md)
- list commands are bounded by explicit page/limit options
- destructive operations require `--force`
