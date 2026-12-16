# Development

Commands, dependency management, worktrees, and build/test gotchas for
working in this repository day to day. The app is Bloom (`packages/frontend`,
see its README).

## Commands

```bash
bun run dev / dev:backend / dev:mcp / dev:mcp:http
bun run build            # shared-types + backend + mcp
bun run lint / format / typecheck / test / check / clean
bun run lint:fix            # Biome's safe fixes
```

- **Biome formats and lints every package** (`biome.jsonc` at the root, extending `@oxy.so/doctor/biome`; `bun run lint` in CI).
- **Run backend tests from the package root** (`cd packages/backend && bun run test`) — from the repo root they pick up stale `.dist` copies and report false failures.
- **The backend suite is moving from Vitest to `bun test`, a batch at a time.** A `*.test.ts` that imports from `'bun:test'` is run by `bun test` (`bun run test:bun`, via `packages/backend/runBunTests.ts`) and excluded from Vitest (`bun run test:vitest`); `packages/backend/testRunnerSplit.ts` is the one rule both read, and `bun run test` runs both. Pass a file filter to the runner that owns the file — an argument appended to `bun run test` lands on `test:bun` only. In a migrated file, `vi.mock` becomes `mock.module`, which is NOT hoisted: register it before importing the module under test (dynamic `import()` after it). `packages/backend/src/__tests__/bunSetup.ts` is `setup.ts`'s counterpart (the same Redis/logger/pino mocks); files needing a private database (`packages/backend/src/__tests__/isolatedDatabaseFiles.ts`) stay on Vitest until it ports that block. Coverage floors are still judged on the Vitest half only.
- **Rebuild `shared-types` before believing a red typecheck or build.** It is consumed through its BUILT `dist`, so after a rebase every other package compiles against the previous build and reports newly-landed symbols as missing (`TS2305`) in files you never touched.
- **A `doctor` failure SIGINTs the rest of `check:workspace`** — the killed siblings are not broken and which ones die varies per run. Re-run the survivors individually (`validate:workflows`, `validate:lockfile`, `validate:i18n`, `audit:security`) before believing any of them failed.
- **The backend and MCP run on Bun, not Node**, typed `["node","bun"]`; `@types/bun` is catalogued at an exact version on `packageManager`'s major.minor, no newer than it (DefinitelyTyped trails Bun releases), and doctor fails on drift. Every `setup-bun` step reads `packageManager` through `bun-version-file`, and every `FROM oven/bun:<tag>` names one exact bun on `packageManager`'s major.minor, no newer than it (the images move in their own deploy change; `validate:bun-pins`). The frontend stays Node-typed.
- **Do not try to replace a dependency with a Bun built-in here.** `Bun.YAML` loses duplicate-key detection (breaks `scripts/validate-workflows.mjs`). `Bun.redis` has no `multi`/`exec`/`watch`. `bun test` does not replace Jest (frontend); the backend's move off Vitest is above. The global virtual store is unreachable under `linker = "hoisted"`, which Metro requires.

## Using a Bloom release

The frontend has its own Bun project in `packages/frontend/toolchain`. Its exact dependency
`@oxy.so/bloom-language-compiler` supplies the CLI, BloomUI, BloomSocial and the platform runtimes.
That lock is independent of the root Bun workspace. The catalogued `@oxy.so/bloom` JavaScript
package has a different purpose and version. The SDK paths in `bloom.json` still require their
sibling checkouts.

```bash
cd packages/frontend
bun install --cwd toolchain --frozen-lockfile --ignore-scripts
bun run bloom check --platform web
bun run bloom test
bun run bloom build android --check-only
```

The Bloom release update workflow proposes the new version and lock together. To reproduce an
update locally, set the dependency in `toolchain/package.json` to the exact published version and
run `bun install --cwd toolchain --ignore-scripts` from the frontend. Verify the locked install,
the app tests, the web build and the Android checks before merging. To roll back, restore both
files from the last good release in one change.

The shared server on 4350 uses the published CLI with `--release` and hot reload. Its updater
prepares the locked install before restarting and records the active version in `dev4350.stamp`
beside the server log. For a local preview on your own port run `bun run bloom dev web --release`.
This connects to real production data.

## Bumping an Oxy SDK package (`bun add` reports success and changes nothing)

- **Shared versions live ONLY in `workspaces.catalog` in the root `package.json`.** A bump is one catalog edit plus `bun install`. Manifests and the root `overrides` name the package as `"catalog:"`.
- **`bun add`/`bun update` are the wrong tools** — an override beats a workspace range, so they print success and leave the old version in `node_modules` and `bun.lock`. Doctor rejects a manifest or override re-pinning a catalogued package to a literal range, and rejects `@oxy.so/bloom` in the root `dependencies`.
- Packages with a single consumer and an exact pin (`@crowdsource.you/core*`, `@oxy.so/federation`, `@oxy.so/protocol`) are deliberately NOT catalogued.
- **After bumping, check no NESTED copy of the old version survived** — an incremental install preserves a recorded edge by nesting it, and every gate stays green while a dependent loads the old major. `grep -oE '"[^"]*<pkg>": \["<pkg>@[0-9.]+' bun.lock | sort -u` must print exactly one line; delete the stale nested keys and reinstall rather than regenerating the lockfile.
- `bun update` also writes touched packages into the ROOT `dependencies` — check `git diff package.json` after running it.
- **Assert the installed version after any bump** (`node -e "…/package.json').version"`) before running any gate.
- **Do NOT regenerate `bun.lock` from scratch.** `.github/scripts/verify-lockfile.sh origin/main` prints the minimal correct delta, and compares the COMMITTED lockfile.
- `validate:lockfile` check 4 is the only gate that catches a catalogued bump landing a major its dependents reject; deliberate cases live in `ACCEPTED_OVERRIDE_RANGE_VIOLATIONS`.

## This checkout: worktrees and stub servers

- **Never `git stash` here.** ~70 linked worktrees share one repository stash stack, a committed worktree stashes nothing (exit 0, no entry), and `pop` then takes another session's work into your tree. Compare against another commit with a separate detached worktree or `git show <commit>:<path>`. If it happened: a CONFLICTED pop does not drop the entry — restore your files, then VERIFY the entry survived.
- **A stub server must bind a RANDOM high port** — never `4110`, which every frontend dev server here targets — and its teardown must be VERIFIED (`pgrep -f`, `ss -ltnp`), never trusted to `pkill`'s exit status.

## CodeQL

A finding on your PR reports what the DIFF introduces, not what the repo accepts — **count the same rule on `main` first** (`gh api --paginate repos/OxyHQ/Mention/code-scanning/alerts`). Convention: a route-level limiter for feeds, expensive aggregations and spam-surface writes; plain CRUD rides the app-wide `createOxyRateLimit` (a closure in `app.ts`), which the query cannot see.

- **`router.use(...limiters)` with an empty array throws at import.** The `isProduction ? [x] : []` idiom is only safe in the PER-ROUTE position — which is also the only position CodeQL inspects.
- **`rateLimitPrefixUniqueness.test.ts` resolves prefixes by reading SOURCE**, so write each `RedisStore` prefix as a literal, never through a factory.

## One-shot scripts

**Scripts in `src/scripts/` MUST close every resource they opened and
`process.exit()`** (`closeAdminScriptResources()` in
`scripts/lib/adminScriptLifecycle.ts`), or the Fargate one-shot task runs
forever.
