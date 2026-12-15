# Authentication

`raindrop` supports token-based authentication for local shells, scripts, CI, and agent workflows.

## Get a Raindrop token

Create or copy an access token from your Raindrop.io developer settings. Treat the token like a password.

Do not paste tokens into:

- GitHub issues or discussions
- test fixtures or snapshots
- shell history when avoidable
- CI logs
- screenshots or terminal recordings

## Recommended local login

Pass the token on stdin so it is not visible in process arguments:

```bash
printf '%s' "$RAINDROP_ACCESS_TOKEN" | raindrop auth login --token-stdin
raindrop auth status
raindrop user get
```

You can also pass a token directly for local testing, but stdin is preferred:

```bash
raindrop auth login --token <test-token>
```

## Environment-only authentication

For CI, containers, and short-lived automation, prefer the environment variable and avoid writing credentials to disk:

```bash
RAINDROP_ACCESS_TOKEN=... raindrop user get
```

`RAINDROP_ACCESS_TOKEN` has the highest authentication precedence. An unauthorized response does not trigger a retry with a different stored identity.

## HTTP safety

Use HTTPS for the API, authorization, token and webhook URLs. HTTP is accepted only for `127.0.0.1`, `[::1]` and `localhost` (mapped to IPv4 loopback). A local webhook also requires `--allow-private-webhook`. This option does not permit plaintext on a LAN. Use the final endpoint: API, token and webhook requests reject redirects by default.

The only exception is `bookmark download --variant cache`. For a [permanent copy](https://developer.raindrop.io/v1/raindrops/single#get-permanent-copy), the CLI accepts one HTTP 307 redirect to an HTTPS Amazon S3 REST endpoint. The second request shares the original timeout, sends no Raindrop credentials and rejects further redirects.

The configured API origin is trusted, including an explicit `--base-url`. Only override it for a server you control. A raw request to another origin requires both `--absolute-url` and `--no-auth`. The latter skips credential lookup, refresh and authentication. Never put secrets in URLs. Debug logs include the method, origin and operation but not paths or queries.

Use `--request-timeout 15s` to change the 30-second per-attempt limit. Ordinary reads retry HTTP 429 and server errors up to `max_retries` (default 3). Mutations, raw requests and the GET that starts a backup are not retried on those failures. Check the remote state before repeating an interrupted write.

## OAuth login

Provide the client secret through `RAINDROP_CLIENT_SECRET` from your secret manager, not a command argument. Register the exact redirect URI in your OAuth app:

```bash
raindrop auth login \
  --client-id <id> \
  --redirect-uri http://127.0.0.1:53682/callback
```

Automatic login accepts one matching loopback callback with the original `state`. It waits three minutes by default (`--callback-timeout`, maximum 15 minutes). This deadline is independent of `--request-timeout`. If the provider does not return state or you cannot open a browser, use `--no-browser` to print the authorization URL without starting a listener. Open that URL yourself, then rerun the same command with `--manual-code-stdin` and supply only the code from your own redirect via stdin. Never share the redirect URL. The [provider documentation](https://developer.raindrop.io/v1/authentication/token) does not document PKCE or state support.

Refresh manually when needed:

```bash
raindrop auth refresh
```

The CLI also supports automatic refresh paths for stored OAuth credentials when the API reports an expired token.

A fresh login replaces the stored grant. A refresh keeps an omitted refresh token only for the same grant. If the profile changed during a refresh, the CLI discards the response. Credential writes use a short-lived `credentials.json.lock` directory. After an interrupted process, check that no CLI process is using the store before removing an abandoned empty lock directory.

## Credential storage

Stored credentials live under the Raindrop config directory:

```bash
raindrop config path
```

On POSIX systems, the CLI stores credentials in:

```text
~/.config/raindrop/credentials.json
```

On POSIX, the credentials file must belong to the current user and grant no group or other permissions. New files use `0600`. On Windows, the CLI checks the owner and access rules. In addition to the current user, only Windows SYSTEM and the built-in Administrators group may have allow rules. The CLI refuses to read credentials if it cannot verify the permissions. Check and repair the credentials file with:

```bash
raindrop doctor
raindrop doctor --fix-permissions
```

New POSIX state directories and files request `0700` and `0600` respectively. These creation modes do not change existing entries or set Windows ACLs for ordinary state files. Check the permissions on any directories you reuse.

## Profiles

Profiles let you keep separate defaults and credentials:

```bash
raindrop profile save work --default-collection 123456 --output json
raindrop profile use work
raindrop profile get work
raindrop --profile work bookmark list --collection 0 --limit 10
```

Delete only the profile defaults. This does not change the active name or remove credentials. Use `raindrop --profile work auth logout --force` separately to remove stored credentials:

```bash
raindrop profile delete work --force
```

## Authentication precedence

Authentication is resolved in this order:

1. `RAINDROP_ACCESS_TOKEN`
2. selected profile credentials

Without a selected profile the CLI uses `default`. Missing credentials on a named profile do not fall back to another profile.

Runtime configuration follows this precedence: explicit flags, environment variables, active profile defaults, config file, then built-in defaults.

## Logout

Remove stored credentials for the selected profile:

```bash
raindrop auth logout --force
```

This does not revoke the token at Raindrop.io. Revoke or rotate tokens in Raindrop.io developer settings if a credential may have been exposed.
