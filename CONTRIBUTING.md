# Contributing

Thanks for helping improve Raindrop CLI.

## Development setup

Use the pnpm version pinned in `package.json` and Node.js 24.15+ (24.x) or 26+ for development and release verification. The installed CLI supports Node.js `>=24`.

```bash
pnpm install
pnpm build
pnpm test
```

Useful checks:

```bash
pnpm lint
pnpm format
pnpm typecheck
pnpm test
pnpm verify-pack
```

## Generated files

Command specs and command docs are generated from `spec/commands.yaml`:

```bash
pnpm codegen
```

Do not hand-edit generated files unless you are intentionally changing the generator:

- `src/generated/command-specs.ts`
- `docs/commands.md`
- `skills/raindrop-cli/references/` (also mirrors `docs/auth.md` and `docs/output.md`)

Run `pnpm check:generated` to lint the specification and check for drift without rewriting files.

## Tests

Tests must use mocks or local helpers and must not require live Raindrop credentials.

Do not add live tokens, refresh tokens, client secrets, Authorization headers, or other secrets to fixtures, snapshots, examples, or logs.

## CLI contracts to preserve

Public changes should preserve these contracts unless the change is intentionally breaking:

- default stdout is JSON
- CLI-rendered errors are structured JSON on stderr
- exit codes are stable
- destructive operations require `--force`
- list operations are bounded and do not secretly paginate whole accounts
- human output is opt-in with `--human`
- only the `raindrop` binary is exposed

## Pull requests

Before opening a PR, run:

```bash
pnpm validate
pnpm verify-pack
```

For command changes, update `spec/commands.yaml`, run `pnpm codegen`, and include docs/examples updates where useful.

## CI and release maintenance

Static checks run once. Linux runs tests on Node 24 and 26; Vitest builds the CLI once in global setup. Linux, macOS and Windows smoke-test the installed tarball on Node 24. Security runs on every PR, on main, weekly and before publishing. Both audits use `pnpm-lock.yaml`; `pnpm audit:prod` checks the runtime tree and `pnpm audit:all` includes development tools.

`.github/main-ruleset.json` mirrors the GitHub ruleset for `main`. Require an up-to-date PR, all ten checks, resolved conversations and no new high or critical CodeQL findings. Keep check names and GitHub App IDs in sync. The sole maintainer reviews the diff and merges manually; no second approval is required. Revisit that rule when another maintainer has write access.

Greptile reviews once when a PR is ready, not on drafts or every push. For a second pass, comment `@coderabbitai review` on the PR when quota permits. Neither bot approves or gates merges. Address any open review threads before merging, even if a bot's check passed.

Before enabling releases, enforce the main ruleset and protect `v*` tags against unauthorized creation, updates and deletion. Require approval for the `npm` environment, restrict it to protected version tags and bind the npm trusted publisher to `jvm/raindrop-cli`, `release.yml` and that environment. Keep the dedicated test credential in the `live-smoke` environment only, restricted to protected `main`. Windows CI exercises credential ACLs as well as package installation.

1. On a clean release branch, `/release VERSION` prepares the version, changelog and generated references locally. Review the full diff and submit it through a PR. The helper does not commit or push.
2. After `jvm` merges the PR and CI, Security and CodeQL pass on the push to `main`, update local `main`. `/release tag VERSION` validates that clean checkout against the remote main tip and creates a local annotated tag. Check the target SHA and push destination independently, then push only that tag. The workflow requires a protected tag at the protected main tip and verifies the exact PR merge commit and merging account. The `npm` environment requires a separate deployment approval.
3. An unprivileged job packs once and runs `pnpm verify-pack raindrop-cli.tgz`. A separate job without checkout verifies the digest and publishes the tarball via OIDC. A read-only job compares published bytes and verifies Sigstore transparency, certificate identity, issuer and SLSA subject, workflow, tag and commit. Verification occurs **after npm publication**; failure stops the GitHub release, not npm. Investigate rather than republishing.

The final job attaches the same package and the generated `formula/raindrop-cli.rb`. Edit the `.rb.in` template, not the output. The `jvm/tap` formula updates independently from npm.

## Security issues

Please do not report vulnerabilities in public issues. See [SECURITY.md](SECURITY.md).
