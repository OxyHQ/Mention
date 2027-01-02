# Development

Mention uses Expo Router for the [frontend](../packages/frontend/README.md) and Bun for its workspace commands. Run these from the repository root unless the command changes directory.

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

## Running the Expo client

Use the Bun and Node versions pinned by the repository. Install from the root once, then start Metro from the frontend. A URL in the browser can point at a static preview or a different checkout. Check `/status` for `packager-status:running` and confirm the listener's working directory before debugging Fast Refresh.

```sh
bun install --frozen-lockfile
bun run typecheck:frontend
bun run test:frontend
cd packages/frontend
bunx expo start --localhost --port 4350
```

Press `w` for web. For a physical Android development build, run `adb -s <serial> reverse tcp:4350 tcp:4350` and open `http://127.0.0.1:4350` in the **development client**. The production app and an exported website cannot subscribe to this server. Rebuild the development client when a native dependency changes.

### Editing Bloom and Mention together

The default resolver uses published packages. To exercise a local change to a shared component, set the following in the frontend directory **before** starting Metro. Use an available port and an absolute path to the worktree with its own dependencies installed.

```sh
export OXY_LOCAL_CHECKOUT_SOURCES=1
export OXY_LOCAL_CHECKOUT_ORIGIN=http://localhost:4350
export OXY_LOCAL_BLOOM_SOURCE=/absolute/path/to/Bloom
bunx expo start --localhost --port 4350
```

The optional `OXY_LOCAL_SERVICES_SOURCE` and `OXY_LOCAL_CORE_SOURCE` point to package directories. Rebuild Core's ESM output after editing Core. Hot changes to an existing React component should arrive without navigation. Restart Metro for a new package export or a dependency change. The opt-in resolver rejects CI, production and non-loopback origins. Never commit checkout paths or publish an export that uses them.

Test the sidebar expanded, collapsed and at the automatic breakpoint. Open Watch, inspect the active glyph and background, then leave it and check the original theme, panel selection and scroll position. Also check profile trust details, a signed-out CTA, stories and the desktop download QR. Use the normal resolver for the release checks.

### Verify Home and Watch

- At phone and desktop widths, tap the Home mark, reload, scroll and return to
  the top. Check the header and guest footer over a bright image and a dark
  image. Use Tab and Enter on both policy links. The
  [Home browser tests](../packages/e2e/tests/home-header.spec.ts) use an
  isolated feed and a candidate web export.
- In Watch, start a landscape video and test fullscreen, Back, settings and
  track selection. On Android repeat with the collapse control. Check that
  rotation restores the screen, its insets and playback position. Try a short
  window with the sign-up banner present. On desktop scroll a playing video
  past the viewport in a single jump, then repeat with the video paused.
- Test Fast Refresh separately from a full runtime reload. For the Android
  preview, follow [the native stack regression test](../patches/README.md#react-native-screens-4310).
  The debug launcher is available from the device shake menu.

### Verify panels, source feeds and market details

- The guest download prompt is a viewport control in `AppShell.corner`. Bloom
  sizes it. Pass only `content`, with no reserved height. Keep the QR out of
  `RightBar` and its scroll content. [The corner test](../packages/e2e/tests/home-context-panel.spec.ts)
  checks the final link, pinned search field and prompt with the right rail
  overlapped and with enough margin to clear it.
- [Welcome](../packages/e2e/tests/welcome-panels.spec.ts) takes the widget slot in
  a wide window. Collapse to one panel and restore the width without losing
  the step. In Deck, keep the navigation and scroll state of each panel separate.
- Use the current [topic link builder](../packages/frontend/components/TopicContext/topicStatHref.ts)
  for `/t/:name/stats/:statId`. The URL keeps the selected topic name. The API
  topic identifier can differ. Prefer the statistic's own feed descriptor. If
  absent, [source timelines](../packages/frontend/services/topicSourceFeed.ts)
  may supply authored posts from the listed accounts when a
  [metric rule](../packages/frontend/services/statCoverage.ts) exists.
  Qualify the place and metric before rendering. A broad trend is never a
  substitute. Test a wrong author, the right author discussing another indicator,
  no matching post, failed load and [navigation back](../packages/e2e/tests/topic-context.spec.ts).
- [FairCoin](../packages/e2e/tests/faircoin.spec.ts) uses the shared cashtag
  parser and Bloom's `PriceChart`. Test `/search?q=%24FAIR`, each time range,
  keyboard and touch inspection, a single data point and the unavailable state.
  History is independent of the quote. Never invent points for missing data.
- On a signed-in test fixture, [hold Send](../packages/e2e/tests/quick-send.spec.ts)
  to choose a recipient. The handoff creates a draft for review. With
  [stories](../packages/e2e/tests/story-playback.spec.ts), check interruption,
  back and reduced motion. Use local fixtures for uploads.

### Verify Allo on the web

Mention's `/chat` layout mounts one `AlloChatProvider` from `@oxy.so/allo-sdk/react`
inside the existing Oxy session. Allo owns the inbox, conversation, contact panel,
recipient picker and channel UI. Keep the provider above the child route slot.
New host actions go through `useOpenInAllo` and the SDK link builders. Desktop
panels use the window router for chat, keeping draft text out of Deck sync.

1. Install from the monorepo root and start Metro normally. At startup,
   `packages/frontend/metro.config.js` uses `@oxy.so/allo-sdk/copy-worker` to
   verify the chat worker and copy it into the generated web assets. Android
   uses only the URL helpers and retains the app link and store fallback.
2. Open Home and a profile on a cold load. Neither should request the Allo
   workspace or start a chat device. Open `/chat` signed out, verify that the
   Allo invitation can return to Mention, then test a signed-out deep link.
3. Use an approved first-party origin and test account for authenticated checks.
   Localhost cannot register an Allo device against production. Never forward
   credentials through the URL. Confirm that a draft with `%26` and `+` survives
   the handoff exactly once and that a second account receives a blank draft.
4. Run `node --test scripts/shell-worker.test.mjs` at the repo root. A missing
   engine must return 404. A present engine is a same-origin JavaScript response
   with `no-store`. The chat tests also cover anchors, external targets and Deck.

Metro's granular web split keeps the engine and screens out of the initial
entry. The entry loads Expo Router before the three shared layouts so that
NativeWind has a complete text input during a cold start. Test both
`layout-preload.spec.ts` and `deferred-chunks.spec.ts` when changing startup.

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
