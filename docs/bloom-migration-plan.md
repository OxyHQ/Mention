# Mention frontend to Bloom: migration plan

Owner's goal: Mention's frontend is authored only in `.bloom` (Bloom's own language, drawn with
BloomUI) and compiled to native code and the web, with no hand-written TSX, JS or React in the app.
Acceptance test: the built Android app contains no JS bundle and no React Native, Hermes or Expo
runtime (`unzip -l` shows no `assets/index.android.bundle`, `libhermesvm.so`, `libreactnative.so`,
`libjsi.so`, `libfbjni.so`, `libexpo-*.so`, `libreact_codegen_*.so`, `libappmodules.so`). Android and
web first; iOS and OxyOS later.

This document is the inventory, the method, the Bloom gaps and the order of batches. Numbers were
measured on `origin/main` 850eac344 and on this branch after batches 46 to 48 (section 7). The
frontend is `packages/frontend`; the backend, `contracts`, `shared-types` and the MCP server are
server-side TypeScript and are not migrated (section 6 says what the frontend takes from them).

## 1. Where the migration stands

There are two kinds of `.bloom` file in the frontend, and only one of them gets to the acceptance
test.

| Kind                      | Where                                                                                                                                                        | Files |  Lines | What it is                                                                                                                                                                                                                                  |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----: | -----: | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Stopgap: the React target | `app/`, `components/`, `lib/`, `hooks/` (the `Mention` app target)                                                                                           |   306 | 24,731 | `.bloom` syntax over React Native: 261 of the 306 import TS by path (`allowTsImports`), 63 import `react-native`, 48 still pass `className:`. Metro compiles each to a React component; the app still ships Hermes, the JS bundle and Expo. |
| Pure                      | `Sources/<Module>` (`MentionCore`, `MentionTypes`, `MentionPost`, `MentionFeed`, `MentionProfile`, `MentionCards`, the islands, `MentionNative`, the stores) |    61 | 13,327 | No TS imports. The same source compiles to Kotlin (the islands and `MentionNative`, Android without React Native) and to the web target.                                                                                                    |

The measures that count (coordinator, 2026-12-05), with their value on this branch:

| Measure                                                                                                                                                                |           `origin/main` |             this branch |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------: | ----------------------: |
| Provisional `.bloom` (`app/`, `components/`, `lib/`, `hooks/`)                                                                                                         |                     299 |                     309 |
| Non-test `.tsx`                                                                                                                                                        |                     365 |                     355 |
| Pure `Sources/` `.bloom` files                                                                                                                                         | 61 (1 with a TS import) | 62 (0 with a TS import) |
| Pure screens and islands (`FeedIsland`, `PostDetailIsland`, `VideosIsland`/`VideosReel`, `ProfileIsland`, `NotificationsIsland`, `ProfileScreen`, `ConnectionsScreen`) |                       8 |                       8 |
| Real native routes of `MentionNative` (of 21)                                                                                                                          |                       3 |                       3 |

Batches 46 to 48 moved 7 `.tsx` to 7 provisional `.bloom` (net: `.tsx` -7, provisional +7): they were
made before this rule and are the last provisional ones without a stated reason. Batch 50 moved 2 more
(`.tsx` -2, provisional +2), each marked provisional-por-react-query (section 5.1), and batch 51 one
(`settingsPages`, `.tsx` -1, provisional +1). Section 5 says why
the rest of the provisional lane is mostly closed, and what opens the native routes.

So "files moved to `.bloom`" is not the measure of the goal. A converted `components/X.bloom` is
React until the screen that draws it is replaced by a pure module and the native host reaches it.
Today `MentionNative` (`Sources/MentionNative/App.bloom`) declares 21 routes: 3 are real native
screens (home, videos, post), 5 are signed-out placeholders (notifications, profile tab, compose,
saved, sign in) and 13 open `mention.org` through `ComingScreen`. Where a pure module
already exists next to a stopgap (`Sources/MentionCards/ListCard.bloom` and `components/ListCard.bloom`,
`FeedCard`, `ProfileCard`/`SuggestedProfileCard`, `PostItem`, `ProfileScreen`), the stopgap is the
one to delete once its callers take the pure one through an adapter. Section 5 orders the work so
batches shrink that duplication instead of growing it.

## 2. Measured inventory

`packages/frontend`, files tracked by git, d.ts files left out. Tests are `__tests__`, `*.test.*`,
`test-support` and `__fixtures__`.

| Area                                             |  .bloom |    .tsx |     .ts |    .js | test files | LOC (tsx+ts+js) |
| ------------------------------------------------ | ------: | ------: | ------: | -----: | ---------: | --------------: |
| `app/` (routes)                                  |      88 |     143 |       0 |      0 |         23 |          18,028 |
| `components/`                                    |     211 |     205 |     115 |      0 |        275 |          54,518 |
| `hooks/`                                         |       1 |       2 |     118 |      0 |         92 |          12,639 |
| `utils/`                                         |       0 |       0 |      95 |      0 |         85 |          10,490 |
| `services/`                                      |       0 |       0 |      46 |      0 |         41 |           7,376 |
| `lib/`                                           |       3 |       1 |      87 |      0 |         51 |           6,407 |
| `stores/`                                        |       0 |       0 |      26 |      0 |         38 |           6,005 |
| `db/`                                            |       0 |       0 |      13 |      0 |          9 |           2,425 |
| `context/`, `assets/`                            |       0 |       7 |       0 |      0 |          3 |             448 |
| `constants/`, `types/`, `interfaces/`, `styles/` |       0 |       0 |      11 |      0 |          5 |             584 |
| `modules/` (Expo modules; Kotlin not counted)    |       0 |       0 |       4 |      1 |          4 |             768 |
| `scripts/`, `worker/`, root config               |       1 |       0 |       3 |     20 |          0 |           5,495 |
| `Sources/` (pure)                                |      61 |       0 |       0 |      0 |          0 |               0 |
| `test-support/`, `__tests__/`, `__fixtures__/`   |       0 |       0 |       0 |      0 |         51 |               0 |
| **total**                                        | **365** | **358** | **518** | **21** |    **677** |     **125,183** |

(677 test files: 348 `.tsx`, 310 `.ts`, 16 `.js`, one `.mjs` and two Bloom probes in `test-support/bloom`.)

By class (non-test source, 1,571 files with tests):

| Class                                                                           | Files |     LOC | Meaning                                                                                                                   |
| ------------------------------------------------------------------------------- | ----: | ------: | ------------------------------------------------------------------------------------------------------------------------- |
| 1a UI: views                                                                    |   258 |  65,048 | `.tsx` in `app/`, `components/`, `assets/`: migrable to `.bloom` now                                                      |
| 1b UI: route wrappers                                                           |    92 |     384 | 4-line `export { default } from './x.bloom'`; Expo Router discovers `.[tj]sx?` only. They go with the router, not by hand |
| 2 Logic: hooks                                                                  |   120 |  12,639 | `use*` over react-query, zustand, i18next, `@oxy.so/*`                                                                    |
| 2 Logic: utils, lib, services, db, stores, types, helpers beside views, context |   399 |  40,849 | Pure functions, API clients, SQLite, observable stores                                                                    |
| 3 Native and Expo                                                               | see 4 |         |                                                                                                                           |
| 4 Tooling: tests (`.ts`, `.tsx`, `.js`)                                         |   674 | 116,562 | Jest (`react-test-renderer`), not shipped                                                                                 |
| 4 Tooling: config, scripts, Expo modules                                        |    28 |   6,263 | Metro, Jest, `main:packages/frontend/app.config.js`, tailwind, Cloudflare `worker/`, build scripts                        |

Frontend-wide dependency weight, counted in files that import the thing (tests, scripts excluded):
`@oxy.so/core` 256, `@oxy.so/services` 228, i18next 200, `@/lib/navigation/router` 165, react-query
148, `expo-router` 116, zustand 23, `expo-video` 19, `expo-image` 13, `@peable.to/sdk` 12,
reanimated 11, async-storage 10. These five (Oxy core and services, i18n, query, router) are the
real work, not the screens: Kotlin and Swift cannot call TypeScript (Bloom ADR 0004).

The `app/` `.tsx` split: 92 route wrappers (384 lines) and 51 real screens (17,644 lines). The
largest are `(tabs)/videos` 2,201, `search/index` 1,557, `(tabs)/activity` 909, `feeds/[id]` 849,
`lists/[id]` 576, `memberships/[id]` 583, `feeds` 619, `live-rooms/[id]` 549, `jobs/index` 495.

## 3. How a batch is done (the method on `main`)

Each batch is one commit/PR: "components batch N, X and Y in Bloom's own language". The steps, as
the history and the PR bodies of #2341, #2428 and #2445 show them:

1. Pick `.tsx` files that no open PR touches (section 8) and whose importers are few.
2. Port to `.bloom` in the same directory: `public struct X: View`, props as `let`/`var … = none`,
   TS imports by path (migration mode), hooks as `let`s, `@State` for `useState`/`useRef`. A language
   node (`VStack`, `HStack`, `RawText(...).margin(...)`) where Bloom's codemod proves the NativeWind
   classes land exactly; React Native's `View(className:)`, `Pressable`, `Text` and Bloom's own JSX
   components (`Button(href:)`, `GroupedSection`) where the language cannot say what the TSX said
   (section 4). Copy through `String(localized:)` (same keys; follows i18next's language).
3. Delete the `.tsx`. Importers: `import { X } from '…/X.bloom'` and `toElement(X({ … }), key)`;
   a `.bloom` importer drops its same-module import (B0901).
4. Tests: the suite builds the view with `toElement(X({ … }))`; a test that mocks the module mocks the
   `.bloom` path with a stub that returns a language node (`Embed(null)`), since the importer now
   calls a function. A test that flipped a mock and re-rendered the same element needs a reactive
   mock: a Bloom view draws again only for its own inputs. Unmount every tree and clear its
   `QueryClient` in `afterEach`: one new suite that did not made a random later suite fail with
   `window.dispatchEvent is not a function` (all its tests green), three runs in three.
5. Gate: `bloomc check --allow-ts-imports --project .` (no new error; the 8 `#if os()` platform
   errors are the baseline), `bloomc fmt --check` on the touched files only, `bun run typecheck`
   (`bloom-lang-dts` then `tsc`), Biome on the changed TS, the suites of the area, `test:perf` when
   a feed row is touched, and the `validate:*` gates. CI adds `test:coverage`, `coverage:check` (one
   baseline file per source file; never hand-edit it) and the web build.

Toolchain limits found while doing this (they matter for who runs batches next):

- The pinned compiler (1.22.0, Bloom 24.4.0, language 2.14.0) has `bloomc migrate --from 0.x` only
  (language 0.x to 1.x). The TS-to-`.bloom` step the PR bodies call "JS codemod, then `bloom migrate`"
  lives in the unpublished `crates/migrate` of Bloom's `main`, and the NativeWind codemod
  (`packages/bloom-language-codemod`) runs from a Bloom checkout and needs `recast`. Here the ports
  were written by hand, using the codemod's output only as the table of proven class-to-modifier
  chains (`bun …/cli.ts packages/frontend --out …`: 365 files read, 173 changed, 80.7% of 2,512
  elements convert exactly; the rest stay JSX for the reasons in section 4).
- `Mention/node_modules` on the main checkout is stale (Bloom 23.13.1, compiler 1.10.0, bloom-data
  0.1.2; 17 packages in all sit behind `bun.lock`: the Bloom stack, `@oxy.so/core`, `services`,
  `contracts`, the SDKs). A worktree needs an overlay of the locked versions from the bun cache; no
  `bun install` is involved.
- `bloom-lang-dts` writes an X.d.bloom.ts file beside every `.bloom`, including under `__tests__`
  (lib/logging/**tests**/bloomLogLines.d.bloom.ts, generated and gitignored); in a checkout where `bun run typecheck` has run,
  Jest collects it and reports "must contain at least one test". Gitignored, so CI never sees it;
  delete it before a full local run.

### 3.1 The TSX to `.bloom` tools from Bloom `main`, and their limits

Allowed as tools (their output is `.bloom` that stays in Mention; nothing of them enters the repo).
Built from a separate worktree of `OxyHQ/Bloom` at `origin/main` (ce354145c), outside the Bloom
checkout, with Bloom's cargo and Node 24:

```bash
B=/Users/nate/Developer/OxyHQ/.android-build/bloom-toolchain
git -C /Users/nate/Developer/OxyHQ/Bloom worktree add --detach $B/mention-codemod-src origin/main
cp -Rc $B/origin-main-target $B/mention-codemod-target        # same commit: only bloomc itself rebuilds
export CARGO_HOME=$B/cargo RUSTUP_HOME=$B/rustup PATH=$B/cargo/bin:$B/node24/bin:$PATH \
       CARGO_TARGET_DIR=$B/mention-codemod-target
(cd $B/mention-codemod-src/packages/bloom-language-compiler && cargo build -p bloomc --bin bloomc)  # 20 s
# 1. NativeWind/JSX to language chains (writes converted files under --out; add --write for in place)
NODE_PATH=<dir with recast, ast-types, tiny-invariant>:<worktree>/node_modules \
  bun $B/mention-codemod-src/packages/bloom-language-codemod/src/cli.ts packages/frontend --out /tmp/out
# 2. embedded-language .tsx to .bloom, importers and tests rewritten to toElement
cp /tmp/out/files/<file>.tsx packages/frontend/<file>.tsx
$B/mention-codemod-target/debug/bloomc migrate --report|--write <file>.tsx
# 3. the native backend, to check a pure module draws on Kotlin without Gradle
$B/mention-codemod-target/debug/bloom-native emit --target kotlin-compose packages/frontend \
  --module MentionNative --std JSON,Core,HTTP --android-project /tmp/kt --app-id org.mention.app.dev
```

(`recast`, `ast-types` and `tiny-invariant` are read from the bun cache through a `NODE_PATH`
directory of symlinks; nothing is installed. The target directory and the worktree are deleted at
the end of a stretch.)

What it did on this tree (167 files the codemod changed; `bloomc migrate --report` against the
project): 47 migrated, 36 need review, 84 refused. The refusals: a d.ts type it cannot resolve
(`B0201`/`B0205`, 22 files), `QueryOptions` and `TanStackQuery` bindings (react-query has no Bloom
binding), `screen()` inside a route wrapper, statements in a view body, `export … from`, `typeof`,
dynamic `import()`, props typed by `Required`/intersections, `<div>` hosts. Hazards in what it
accepts, found by running five files through it and reading the result:

- it turns `useQuery`/`useMutation` into BloomData's `@Query`/`Mutation` (a cache of its own) while the
  `.bloom` still calls react-query's `invalidateQueries` (G12): a list would not refresh;
- it turns `Platform.OS === 'android'` into `#if os(Android)`: right for a per-platform build, wrong
  for a Jest suite that flips `Platform.OS` (the test must compile for that platform instead);
- it writes tokens that the pinned language lacks (`.flex(.one)`, B0502) and `.slice`/`.length` on a
  `Foreign` value (G6);
- a route file stays a 4-line `.tsx` wrapper, so the `.tsx` count does not fall for a route.

So it is a scaffold, not a migration. It is worth running for a file with no query, no platform
switch and no importer in an open PR, and every result is read, compiled with the pinned compiler,
type-checked and tested.

## 4. Gaps in Bloom (pinned 24.4.0 / compiler 1.22.0), with a minimal repro

None of these blocks a batch (each has the workaround used); each keeps a `.tsx` or an RN primitive
alive until it is closed in Bloom.

| #   | Gap                                                                                                                                                                    | Minimal repro                                                                                                                                                                                                                                                                                                                                                                     | Workaround and who feels it                                                                                                                                                                                                                                  |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| G1  | A hyphenated prop is not a labeled argument.                                                                                                                           | `Text(role: "heading", "aria-level": 1) { x }` is B0104                                                                                                                                                                                                                                                                                                                           | `..["aria-level": 1]` spread (one value type per dictionary). codemod refusals: `aria-level` 4, `aria-hidden` 2, `aria-invalid` 2                                                                                                                            |
| G2  | The language has no heading level or `region` role on `Text`/stacks.                                                                                                   | `RawText(x).role(.header)` draws `role="heading"` with no `aria-level`; no `.role(.region)`                                                                                                                                                                                                                                                                                       | Keep RN `Text`/`View` (TopicStatHeader, TopicContextCard). `prop:role` 5, `role` 4                                                                                                                                                                           |
| G3  | `Button` has no `href` + `target` and no `textStyle`.                                                                                                                  | `Button(Text("x")).link(url)` opens a new tab on web, but the JSX `Button` pair is what tests and wrapping labels use                                                                                                                                                                                                                                                             | Bloom JSX `Button(href:, target:, textStyle:)`. `button:href` 3, `button:target` 3                                                                                                                                                                           |
| G4  | `if let x = <TS-typed ternary>` compiles to a condition of `true` with no diagnostic.                                                                                  | `let value = state.status == "ready" ? state.value : none` then `if let value = value { value.title }` throws on `undefined`                                                                                                                                                                                                                                                      | `if value { … }` (truthiness) as `PostPodcastAttachment` does. Silent miscompile: should be B0xxx                                                                                                                                                            |
| G5  | A TS-typed value as a child draws nothing.                                                                                                                             | `Text(className: "x") { value.title }` renders `children: null`                                                                                                                                                                                                                                                                                                                   | `"\(value.title)"`                                                                                                                                                                                                                                           |
| G6  | On a `Foreign` value `.count` compiles to `.count`, not `.length`.                                                                                                     | `useQuery(...)` data then `data != none && data.count > 0` is always false                                                                                                                                                                                                                                                                                                        | Annotate the type first: `let blocks: [PublishedFederationBlock]? = q.data`. Silent                                                                                                                                                                          |
| G7  | `body` that is only a `for` is B0504, with no fragment form.                                                                                                           | `var body: some View { for x in xs { Row(x) } }`                                                                                                                                                                                                                                                                                                                                  | `Group { for … }` (draws nothing when empty, no extra box)                                                                                                                                                                                                   |
| G8  | `Date.toLocaleString()` has no exact twin; parity checked in `en-US` only.                                                                                             | Homiio's date                                                                                                                                                                                                                                                                                                                                                                     | `Date(iso, strategy: .iso8601).formatted(date: .numeric, time: .standard)`; other locales unverified                                                                                                                                                         |
| G9  | Missing stdlib for the native integrations (section 5, wave 5).                                                                                                        | No `WebSocket`, `Permissions`, `Camera`, `Audio`, `Notifications`, `SQLite`, `SecureStore`, `ShareIntent`, `Location`, `Haptics`, `WebView`, `Lottie`, `LiveKit`, reachability in the pinned stdlib (it has Core, Math, Time, URL, JSON, HTTP, Storage, Pasteboard, Image, Video, Splash, Island, Concurrency, Regex, Logger, Localization, Navigation, Dialogs, Data, Documents) | `Bloom`'s new line (`claude/toolbar-rename`, PR #1692) already adds `Audio`, `Camera`, `Permissions`, `WebSocket`, `Media`, `Viewport`; not used here. Notifications, SQLite, SecureStore, ShareIntent, Location, WebView, Lottie and LiveKit are in neither |
| G10 | No TSX to `.bloom` step in the pinned toolchain (section 3).                                                                                                           | `bloomc migrate --from 0.x x.tsx` is B0103 on the first `import`                                                                                                                                                                                                                                                                                                                  | The coordinator allowed Bloom `main`'s codemod as a tool (section 3.1); its output needs review                                                                                                                                                              |
| G11 | The Kotlin backend does not draw `Skeleton`, `SkeletonGroup`, `EmptyState`, `Sparkline`, `StatBar`, `Chip`, `CappedChipRow`.                                           | `bloom-native emit … --module MentionNative` with the profile wired: 16 constructs not covered; on #2309's `MentionSearch`: 30                                                                                                                                                                                                                                                    | The profile, its connections, Search and Explore stay web fallbacks in `MentionNative`. `docs/bloom-gaps/g11-kotlin-backend-nodes.md`, with the patch                                                                                                        |
| G12 | `bloom migrate` (Bloom `main`) rewrites a react-query `useQuery`/`useMutation` into BloomData's `@Query`/`Mutation` and keeps calling `queryClient.invalidateQueries`. | `main:packages/frontend/components/settings/pages/privacy/hidden-words.tsx`: the list would not refresh after adding a word (a different cache)                                                                                                                                                                                                                                   | Never accept its output for a file that reads a query; port by hand with `useQuery({…})`, as `transparency` does                                                                                                                                             |
| G14 | No lazy boundary: `lazy(() => import())` + `Suspense`, and a chunk the `deferredSources` gate can name.                                                                | `MentionSettingsProvider`: `migrate` refuses it (`import:dynamic`)                                                                                                                                                                                                                                                                                                                | Stay TypeScript. `docs/bloom-gaps/g14-lazy-loading.md`                                                                                                                                                                                                       |
| G13 | `HTTPClient` carries fixed headers: no authorizer for a token that expires, no on-401 retry.                                                                           | `HTTPClient(...).adding(header: "Authorization", value: bearer)` is stale once the bearer is refreshed; `profileClient` is an `EnvironmentKey<HTTPClient>`                                                                                                                                                                                                                        | Section 9.4 (3): an authorizer `() async -> String?` and an on-401 hook `() async -> Bool` (what `OxySession` offers), or the interim of re-providing the client on each token change                                                                        |

## 5. The plan: files, class, what each needs, batch, risk

Rule (coordinator, 2026-12-05): put pure first. A batch that deletes TSX says how many provisional
`.bloom` and `.tsx` it removes; a provisional `.bloom` is written only where no pure path exists, and
its reason is here.

### 5.0 What already has a pure twin, and what each swap waits for

| Provisional or TSX (today)                                                                                                                                                                            | Pure twin                                                                                | Callers                                                                                                                                            | Waits for                                                                                                                                                                                                                                                           |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `components/ListCard.bloom`, `FeedCard.bloom`, `main:packages/frontend/components/ProfileCard.tsx`, `main:packages/frontend/components/StarterPackCard.tsx`, `SuggestedProfileCard.bloom` (988 lines) | `Sources/MentionCards`                                                                   | ~30 files: the Profile tabs (#2358), Search (#2309), `main:packages/frontend/app/(app)/lists.tsx`, `feeds/marketplace`, interstitials, WhoToFollow | #2358 and #2309 merging (three of the five callers' files go with them). Then an adapter: the pure cards take an `onPress` closure where the TSX pushes `/lists/<id>` by default, and lack two things the TSX has (press scale, the web's hover card on the byline) |
| `main:packages/frontend/components/Feed/PostItem.tsx` (1,519), `main:packages/frontend/components/Feed/feedRows.tsx` (687), `Feed.{native,web}.tsx`, `postMenuActions`                                | `MentionPost/PostItem`, `MentionFeed` (`FeedList`, `FeedRows`)                           | every feed, search, saved, post detail                                                                                                             | A feed-wide adapter (likes, reposts, menu, translation, reader state, row-cost budget): its own series of PRs, H risk. Not a batch                                                                                                                                  |
| `components/Post/Attachments/*` (Article, Link, Nested, Room, Poll, ExternalEmbed), `PostCommunityRow`, `ContentWarning`                                                                              | `MentionPost/PostEmbed`, `PostReferenceCard`, `PostPollLive`, `PostCommerce`, `PostItem` | `PostAttachmentsRow`                                                                                                                               | The PostItem swap above: converting them to provisional `.bloom` first would be wasted work, so **batch 50 as first drafted is dropped**                                                                                                                            |
| `components/Profile/*`, `ProfileScreen*`, `ConnectionsScreen`                                                                                                                                         | `MentionProfile`                                                                         | the `[username]` routes                                                                                                                            | #2358 (W6)                                                                                                                                                                                                                                                          |
| Search, Explore, the rail's trends                                                                                                                                                                    | `MentionSearch`, `MentionTrends`                                                         | `app/(app)/search`, `explore`, `RightBar`                                                                                                          | #2309, #2307                                                                                                                                                                                                                                                        |
| the content skeletons                                                                                                                                                                                 | `ContentSkeleton` TS-free                                                                | 128 importers                                                                                                                                      | #2337                                                                                                                                                                                                                                                               |
| Settings pages (`transparency`, `muted-lanes`, `connected-ai`, `hidden-words` done), `MentionSettingsProvider`, `main:packages/frontend/components/settings/settingsPages.tsx`                        | none: no pure settings module                                                            | the settings modal                                                                                                                                 | Provisional is the only path now (section 5.1)                                                                                                                                                                                                                      |

### 5.1 Provisional by react-query: the settings pages

Reason on file for every provisional `.bloom` that reads or changes server state: **provisional-por-react-query**.
The app's data layer is TanStack Query (148 files); `invalidateQueries`, `setQueryData` and the persisted
cache all belong to its one `QueryClient`. Bloom's `@Query`/`Mutation` (BloomData 0.5.0) keep a cache of
their own, so a `.bloom` that swaps one in while the rest of the app invalidates the other goes stale
(G12). Until a single cache exists, these pages call `useQuery({…})`/`useMutation({…})` from TanStack,
by hand.

| Page                                            | Batch        | Notes                                                                                                                                                                                                                                                                                                                                                                                                              |
| ----------------------------------------------- | ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `fediverse/transparency`, `privacy/muted-lanes` | 48           | muted-lanes has its own suite now                                                                                                                                                                                                                                                                                                                                                                                  |
| `connected-ai`, `privacy/hidden-words`          | 50           | the revoke and the add/remove keep invalidating through the `QueryClient`; two suites assert the list is read again                                                                                                                                                                                                                                                                                                |
| `MentionSettingsProvider`                       | stays `.tsx` | not react-query: a `lazy()` chunk (the dialog and its pages load on the first open) behind `Suspense`; the language has no lazy boundary (`migrate` refuses `import()`). Gap **G14**, `docs/bloom-gaps/g14-lazy-loading.md`; the 38 `Lazy*`/`*Loader` files wait on it too                                                                                                                                         |
| `settingsPages`                                 | 51: `.bloom` | now `settingsPages.bloom`, a hook returning the pages and the nav groups (Bloom's `toElement` at the TS boundary is the compiler's). Provisional by `useTranslation` (the titles follow the Language page) and because the settings modal is TypeScript. The gate entry in `main:packages/frontend/bundle-budgets.json` names the substitute source (section 7). Its new suite checks routes, pages and rows agree |

**When a clean `@Query`/BloomData exists** (one cache the app owns: the `QueryClient`'s keys visible to it,
or the app on BloomData end to end, with `invalidateQueries` becoming `QueryCache.shared.invalidate`):
each of the four pages becomes a `@Query` + `Mutation` view with no TS import left (their `muteWordsService`,
`lanesService`, `oxyServices.apps.connected` calls are `HTTPClient` and OxyCore calls), and joins the pure
modules; the invalidations `invalidateSafetyFilters` and `noteLaneListsChanged` are stores that already have
Bloom twins in flight. The suites that assert "the list is read again after a change" are the acceptance
test of that swap: they must pass unchanged.

Real native routes (`MentionNative`, 3 of 21: home, videos, post): what opens each of the other
placeholders. Profile and connections: pure screens exist (`ProfileScreen`, `ConnectionsScreen`) and
the wiring is written (`docs/bloom-gaps/g11-native-profile-and-connections.patch`) but the Kotlin
backend lacks five nodes (G11). Search and Explore: #2309 plus the same nodes. Notifications, profile
tab, compose, saved, sign in: a native Oxy session client. Explore, watch, live rooms, channels,
feeds, lists, settings, trends, hashtag: no pure screen yet.

Risk is for a batch of its size: L (leaf, tests pin the copy), M (state, queries, platform forks),
H (hot path with a perf budget, or a contract other Oxy apps rely on).

| Area                                                                                                                                                                                                                  | Left        | Class | Needs                                                                                                                                                                                                                                                                           | Batch                                                                                                                                     | Risk      |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------- | ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- | --------- |
| `components/` leaves: TopicStatReports, StatsRow, PresenceIndicator, NotFoundPage, `common/AccountPickerSearchFeedback`, `ui/AccountAvatar{,Group}`, `Profile/ProfileUnavailable`, `videos/WatchPlayerSurface{,.web}` | ~20 `.tsx`  | 1a    | Link `asChild` + hover state; `.web` pairs share types with the base, so migrate both; Profile ones wait for #2358                                                                                                                                                              | 49                                                                                                                                        | L-M       |
| `components/Post/Attachments` (Article, Link, Nested, Room, Poll, CommerceCard) and `Post/PostCommunityRow`, `ContentWarning` (#2415)                                                                                 | 8           | 1a    | feed row-cost harness (`test:perf`, "no headroom" in the poll fallback); `PostReferenceCard.bloom` is the pure twin                                                                                                                                                             | dropped (5.0)                                                                                                                             | H         |
| `components/settings` rest: `connected-ai`, `hidden-words`, `BoostWithdrawalSettings` (after #2493), `MentionSettingsProvider`, then `main:packages/frontend/components/settings/settingsPages.tsx` (323)             | 5           | 1a    | react-query queries and mutations (`useQuery({…})` works); `@oxy.so/services` `useAuth`                                                                                                                                                                                         | 51                                                                                                                                        | M         |
| `components/Feed/interstitials` (5), `FeedInterstitialSlot{,.web}`, `Feed/*`                                                                                                                                          | 19          | 1a    | web `VirtualList` vs FlashList fork (`Feed.native`, `Feed.web`), `useFeedCore` is TS                                                                                                                                                                                            | 52 (interstitials), later the Feed core with `MentionFeed`                                                                                | M-H       |
| `components/Profile` (24 tsx, 22 ts)                                                                                                                                                                                  | 46          | 1a/2  | #2358 replaces the TSX with `MentionProfile`; do not touch before it merges                                                                                                                                                                                                     | none; verify after #2358                                                                                                                  | H         |
| `components/Compose` (9 tsx 7.7k LOC incl. ComposeScreen 3.6k), `Camera` (2 + 3 ts), `payments`, `Commerce`, `Jobs`, `deck`, `insights`, `notifications`, `feeds` (FeedBuilder 1.2k)                                  | ~35         | 1a    | camera (`expo-camera`, gap G9), `react-native-keyboard-controller`, `expo-location`; each is a screen with its own state                                                                                                                                                        | 53 onward, one screen per batch                                                                                                           | M-H       |
| `app/` real screens (51 tsx, 17.6k LOC)                                                                                                                                                                               | 51          | 1a    | `useLocalSearchParams`, `useRouter` (165 files use the router facade), list screens use `VirtualList`; the 88 `.bloom` routes already show the pattern                                                                                                                          | by feature: lists, starter-packs, memberships, jobs (7 files 2.3k), moderation, live-rooms, watch, activity, saved, lanes, search, videos | M-H       |
| `app/` wrappers (92) and `main:packages/frontend/app/(app)/_layout.tsx` (2)                                                                                                                                           | 94          | 1b    | Gone with the router: `Routable` enum + `NavigationStack` (`MentionNative` already declares the routes)                                                                                                                                                                         | wave 6                                                                                                                                    | H         |
| `hooks/`                                                                                                                                                                                                              | 120         | 2     | react-query (`@Query`/`Mutation` in `bloom-data` 0.5.0, `QueryCache`), `@oxy.so/core`                                                                                                                                                                                           | wave 4, with the screen that uses each                                                                                                    | M         |
| `stores/` (26)                                                                                                                                                                                                        | 26          | 2     | Pattern already on `main`: observable store in `Sources/<Module>` with a TS facade (`feedScrollStore`, `entityFollowStore`, `livePresenceStore`, `videoMuteStore`); ~8 more are open PRs                                                                                        | wave 4                                                                                                                                    | L-M       |
| `utils/` (95), `lib/` (87), `services/` (46), `db/` (13), `constants`, `types`, `interfaces`, `styles`                                                                                                                | 247         | 2     | Pure functions port 1:1 (`Linkify`, `TimeAgo`, `apiRows` did); API clients to `HTTPClient` (stdlib has `HTTP`); `db/` to a SQLite binding (G9); types to `MentionTypes` (generated)                                                                                             | wave 4                                                                                                                                    | L-M, db H |
| `context/` (5), `components/providers` (6), `AppProviders`                                                                                                                                                            | 11          | 2     | Provider tree becomes the App's environment keys; Oxy session via the native `ContentProvider` client                                                                                                                                                                           | wave 5                                                                                                                                    | H         |
| `modules/` (`mention-widgets`: 65 Kotlin files; `pip-transport`)                                                                                                                                                      | 5 ts + 1 js | 3     | Already native Kotlin; stays, loses its Expo module wrapper                                                                                                                                                                                                                     | wave 6                                                                                                                                    | M         |
| Native/Expo integrations                                                                                                                                                                                              | see below   | 3     | gap G9 per item                                                                                                                                                                                                                                                                 | wave 5                                                                                                                                    | M-H       |
| Tests (674), scripts, config, `worker/`                                                                                                                                                                               |             | 4     | Not shipped, do not count for the rule "no tsx in the compiled app". Jest suites follow their subject (a suite of a deleted TS module is rewritten against the `.bloom` module, as `*Bloom.test.ts` did); Playwright e2e (`packages/e2e`, 76 ts) drives the web build and stays | with each batch                                                                                                                           | L         |

Native and Expo integrations, by files that import the library (non-test): `expo-notifications` 2 files
plus `main:packages/frontend/app.config.js` (push token, opener, badge; FCM), `expo-camera` 3, `expo-sqlite` 5,
`expo-share-intent` 2, `@oxy.so/expo-splash` 2 (Bloom has `Splash`), `expo-web-browser` 2,
`expo-location` 2, `expo-document-picker` 3 (Bloom has `DocumentPickerNative`), `expo-file-system` 3,
`expo-audio` 2, `livekit` 3, `react-native-webview` 2 (the external embed player),
`react-native-keyboard-controller` 2, `socket.io-client` 4, `@react-native-community/netinfo` 1,
Lottie 3, `expo-clipboard` 5 (Bloom has `Pasteboard`), `expo-video` 19 and `expo-image` 13 (Bloom has
`Video` and `Image`; the islands already use them), `react-native-svg` 3. Deep links come from
`Package.bloom` `schemes`; the Oxy session is `so.oxy.permission.IDENTITY` and `DEVICE_SESSION`,
already in `Package.bloom`.

### Order of batches (value, then risk)

1. **Leaves with no state** (batches 46 to 49): cards, notices, rows whose tests pin copy.
2. **Settings pages and other single-purpose screens** (51): they have tests, no virtual list, and
   each page is a `useQuery` plus rows.
3. **Lists and feeds** (52, 53): interstitials, then the Feed core against `MentionFeed`/`FeedIsland`.
   Delete a stopgap when its pure twin has an adapter, not before.
4. **Screens with state**: one per batch (composer, camera, jobs, memberships, lists, starter packs).
5. **Logic**, screen by screen: hooks and stores a migrated screen reads move to `Sources/` with it;
   `@oxy.so/core`, `@oxy.so/services`, react-query and i18next need their Bloom replacements
   (OxyCore, BloomData, `String(localized:)`) before the bulk of `hooks/`, `services/` and `utils/`
   can leave TypeScript.
6. **Integrations** (G9), then **navigation and shell**: `Routable`, `NavigationStack`, the providers,
   and finally the boot (`main:packages/frontend/app/_layout.tsx`, splash, push registration, share intent). This is where
   the APK check starts to pass; until then it fails on every line of section 1.

## 6. What the frontend takes from the other packages

`@mention/shared-types` is consumed through its built `dist` (stale `dist` makes
`bloom-lang-dts` fail on fields added since: rebuild with `bun run build` there) and
generated into `Sources/MentionTypes` for Bloom. `packages/sdk` (publishing) and `contracts` are
types and a client that the frontend reads through `@mention/shared-types` and `@oxy.so/mention-contracts`;
they stay TypeScript, and the frontend takes a Bloom client (`HTTPClient`) from the same OpenAPI
instead. No public API of another Oxy app changes in this plan.

## 7. Done in this stretch (branch `claude/bloom-migration-next`)

| Batch                     | Files                                                        | .tsx before to after  |
| ------------------------- | ------------------------------------------------------------ | --------------------- |
| 46: topic context notices | `TopicContextCard`, `TopicContextNotices`, `TopicStatHeader` | components 212 to 209 |
| 47: reference cards       | `HomiioCaseCard`, `VibbrEventCard`                           | 209 to 207            |
| 48: settings pages        | `transparency`, `muted-lanes`                                | 207 to 205            |

| 49: the media proxy in pure Bloom | `MentionCore/MediaURLs.bloom`; `PostEmbed` and `main:packages/frontend/utils/mediaUrls.ts` call it | pure Sources with a TS import 1 to 0; `.tsx` and provisional unchanged |
| 50: Connected AI and Muted words | `connected-ai`, `hidden-words`, by hand, react-query kept | `.tsx` -2, provisional +2 (provisional-por-react-query) |
| 51: the settings pages hook | `main:packages/frontend/components/settings/settingsPages.tsx` to `.bloom`; `main:packages/frontend/bundle-budgets.json` names the substitute | `.tsx` -1, provisional +1 |

Frontend `.tsx`: 365 to 356 non-test files; provisional `.bloom` 299 to 309 (batches 46 to 48: -7 `.tsx`,
+7 provisional, made before the pure-first rule; batch 50: -2, +2; batch 51: -1, +1); pure `Sources/` files 61 to 62. Typecheck 0 errors,
`bloomc check` unchanged, validate gates pass, perf 15/15, `bloom-native emit` of `MentionNative` passes
(29 files). Tried and not kept: five files through Bloom `main`'s `migrate` (section 3.1) and the native
profile wiring (G11).

## 8. Open pull requests that touch the same files

49 open PRs, 40 on the frontend; 16 of them delete 37 `.ts`/`.tsx` files. Before a batch, list the
files the open PRs touch and leave those alone (importers are a short rebase):

- batches 10, 15, 17 to 24, 39, 41, 45: `showRepostMenu`, `ContentWarning`, `PostCorrectionNotice`,
  `AppRootErrorBoundary`, `WelcomeRedirectGate`, `DeckHomeEntry`, `TopicPicker`, `EventEditor`,
  `RightBar`, `CaptureReview`, `LessLikeThisSection`, the four privacy and notification settings
  pages (`blocked`, `muted-accounts`, `restricted`, `subscriptions`), `InsightsDashboard`,
  `UnpublishedSheet`, `ComposeToolbar`, `VideoPreviewGrid`, `SuggestedUsers`, `LiveFeatureRuntime`,
  `BoostControls`, `PostAttachmentEvent`, `CommunityNoteCard`, `PostErrorBoundary`.
- #2358 (the `[username]` routes draw `MentionProfile`; nine profile `.tsx` go) and #2410: the whole
  `components/Profile` tree.
- About a dozen "is a `.bloom` store, read by Android too" PRs (settings, reader state, live rooms,
  safety filters, thread preferences, external embeds, lane edits, feed rule signal, engagement
  writes) and #2309 (native Search and Explore), #2307 (rail trends), #2337 (TS-free content
  skeletons).

## 9. The native Oxy session client for Mention (a plan; nothing here is built)

Five of the placeholders of `MentionNative` wait for it: notifications, the profile tab (`you`), compose,
saved and sign in, and every write the pure screens already have closures for (follow, like, repost,
the viewer's own profile with Edit profile and Insights). The Gemies native app solved the same problem
in November; Mention should take that solution, not write another.

### 9.1 What needs a signed-in reader

| Mention surface                            | What it calls                                                                      | Today in `MentionNative`                                                               |
| ------------------------------------------ | ---------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| `notifications` (Activity)                 | `GET /notifications`, mark read, the realtime socket                               | `SignedOutScreen`; `NotificationsIsland` exists (pure) and takes rows                  |
| `you` and the own profile                  | `ProfileScreen(viewerId:, viewerUsername:, controls:, moreMenu:)`, `GET /users/me` | `SignedOutScreen`                                                                      |
| `compose`                                  | `POST /posts`, drafts, scheduled posts, media upload to Oxy assets                 | `SignedOutScreen`                                                                      |
| `saved`                                    | `GET /posts/saved`, save and unsave                                                | `SignedOutScreen`                                                                      |
| follow, like, repost, translate on any row | writes on Mention's API                                                            | the closures are no-ops                                                                |
| `signIn`                                   | "Sign in with Oxy"                                                                 | `SignedOutScreen` ("Signing in comes to this app soon"); the banner's button pushes it |

The contract with the backend is what the React Native app already has: `main:packages/frontend/lib/oxyServices.ts` builds
`oxyServices.createLinkedClient({ baseURL: API_URL })`, so every call to `api.mention.org` carries the
**Oxy access token as the bearer**, refreshed through the Oxy session, with one retry after a 401
(`main:packages/frontend/utils/api.ts` `authenticatedClient`). Nothing on the backend changes: the native client sends the same
bearer.

### 9.2 How Gemies solved it

(`Gemies/.worktrees/gemies-native/packages/native`, docs/native-migration.md (in that checkout) "Sesión de Oxy"; oxy's
branch `claude/oxy-bloom-native`.)

- **Oxy side, three Bloom packages, written once and compiled to TypeScript, Kotlin and Swift.**
  `OxyCore` (`oxy/packages/core/bloom`: the session, token lane, credentials, 401 policy, sign-in, linked
  client; **already on oxy `main`**), `OxyDeviceSession` (a module of the same package: the device session
  broker, Commons' identity, the shared-mirroring store, sign-out; **only on `claude/oxy-bloom-native`**)
  and `OxyHost` (`oxy/packages/core/bloom-android`: `OxyNativeHost` plus 82 lines of Kotlin behind an
  `extern native`: the `ContentProvider` port, the Keystore credential store, the HTTP wire; **only on the
  branch**). `OxyAccountUI`'s `AccountFlow` (`services/bloom`, on `main`) cannot be imported beside OxyCore
  yet (both declare the sign-in types, `B0807`: oxy's G11).
- **The shared device session.** The two signature permissions `so.oxy.permission.IDENTITY` and
  `so.oxy.permission.DEVICE_SESSION`, and six `<queries>` providers
  (`so.oxy.commons[.dev].identity`, `so.oxy.commons[.dev].devicesession`, `so.oxy.accounts[.dev].devicesession`),
  let the app read Commons' identity and join the session the other Oxy apps hold. Cold boot is the
  app's own Keystore credential, else the device's; it never signs in by itself.
  "Sign in with Oxy" is Commons proving the device's identity over the provider, with no Commons screen.
- **The app's side is one small module, `Session`** (230 lines + two backends): an `@Observable` store
  `Session.shared` with `phase` (`.resolving`/`.signedOut`/`.signedIn(id)`), `profile`, `pending`,
  `commonsMissing`, `error` and three verbs (`start`, `signIn`, `signOut`), the names of `AccountFlow`;
  `SessionBackend.native.bloom` over `OxyNativeHost` on Android and `SessionBackend.bloom` (nobody) on the
  web and in tests, with `nativeExclude` on the stub. Authenticated calls are `fetch/post/put/patch/remove`
  over OxyHost's `authenticatedSend` with the 401 refresh (`host.session.credentials.refreshAccessToken("response-401")`),
  and a `GET /users/me` for the profile row. The root view runs `.task { await Session.shared.start() }`.
- **Results and limits, theirs:** APK +33 KiB; `bloom check`, `bloom test` and the purity check green;
  on an emulator without Commons the `commonsMissing` path reads as designed. **Not tested:** a real
  `ContentResolver` against Commons, the signature check, a Keystore with a real credential, `api.oxy.so`
  from the emulator, the signed-in screens. The Pixel was not opened so as not to adopt the owner's account.

### 9.3 What Mention reuses as it is

- **`OxyCore`, `OxyDeviceSession`, `OxyHost` by path**: the same packages, the same `OxyNativeHost`, the same
  contract (the device-session providers and the Oxy API at `https://api.oxy.so`). Nothing about Mention
  is in them: the app id `org.mention.app` is an ecosystem id, so the providers accept it as they accept
  Gemies'. No change to a contract other Oxy products rely on (ask before changing one).
- **The permissions**: `Package.bloom` already lists both `so.oxy.permission.*` in `permissions:`.
- **The `Session` store pattern**, nearly byte for byte: Mention's `MentionSession` is Gemies' `Session` with
  Mention's API base (`mentionAPIBase`) in place of `GEMIES_API_URL` and without the preview mode.
- **`authenticatedSend`** for writes and `host.session.authorization()` for reads: the bearer is what
  Mention's linked client sends today.

### 9.4 What differs for Mention, and what is missing

1. **Bloom version.** Mention's pinned compiler (1.22.0, Bloom 24.4.0) rejects the manifest keys the
   session needs: `App has no argument queries:` (checked on `Package.bloom`; `declaredPermissions:`
   is the same family and was not tried). Gemies builds on Bloom 24.5.0 and the `claude/toolbar-rename` line. The
   native host needs that line (the Bloom agent's `claude/mention-gaps`, PR #1692) and
   `OxyPlatform`'s `extern native` (the `.native` target) in the Gradle layer laid over `Native/compose`.
2. **oxy `main` has no `OxyDeviceSession` or `OxyHost` yet.** They live on `claude/oxy-bloom-native`.
   Mention imports them by path, as Gemies does: `.package("OxyCore", path: "../../../oxy/packages/core/bloom")`
   and `OxyHost` likewise. From `packages/frontend` that resolves to `OxyHQ/oxy` in the main checkout and
   breaks in a git worktree (`.worktrees/x/packages/frontend`): Gemies' gap 74, same workaround (a build
   copy whose two paths are absolute). CI needs `oxy` cloned beside `Mention`.
3. **`profileClient` is a static `HTTPClient`.** `HTTPClient` carries fixed headers, and the access token
   expires and is refreshed. The pure screens read `@Environment(\.profileClient)` (ProfileScreen,
   ConnectionsScreen, ProfileLinks) and `FeedSource.api`; a host cannot hand them a client whose bearer
   stays fresh, nor retry after a 401. Gemies avoided it by calling closures (`AuthedAPI`) and rebuilding
   a client per call. For Mention there are two ways: **(a) a Bloom stdlib change** (preferred, a new gap,
   **G13**): `HTTPClient` takes an authorizer (`() async -> String?`) and an on-401 hook
   (`() async -> Bool`), which is exactly `OxySession.authorization()` and `refreshAccessToken("response-401")`;
   or **(b) interim**: the app root re-provides `profileClient` (and the feed's client) each time the
   session's bearer changes, and each screen's load goes through a helper that retries once. (b) leaves a
   window where a long-lived paging screen holds an expired bearer.
4. **Response envelopes.** OxyHost's `authPayload` unwraps a `{ data }` envelope (Oxy's and Gemies'); Mention's
   feed answers enveloped (`/feed/mtn`: `answer.data`); other endpoints may not (to check per source). `MentionSession` calls
   `HTTPClient.send` with the session's header, not `authenticatedGet`, and lets each source decode.
5. **Push and sockets.** Notifications also need FCM registration (`RegisterPushToken`, `expo-notifications`)
   and the realtime socket (`socket.io-client`, 4 files); neither exists in Bloom's stdlib (G9: `WebSocket`
   is in the new line; Notifications/FCM in neither). The first native notifications screen can poll.
6. **Media upload for compose** goes to Oxy's assets API with the same session (OxyCore has the token,
   not the upload client) and needs `Image`/`Documents` pickers (the stdlib has `Documents`).
7. **The ecosystem signature.** `declaredPermissions:` can only be installed beside Commons when the build is
   signed with the ecosystem key; Gemies left it out of its test id for that reason. Mention's dev copy
   `org.mention.app.dev` is in the same position: test without `declaredPermissions`, add it with the real
   id and key (a `--store` build then needs `BLOOM_ANDROID_CERT_SHA256`).

### 9.5 Steps (none executed)

| #   | Step                                                                                                                                                                                                                                                                                                         | Where           | Waits for                                 |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------- | ----------------------------------------- |
| S0  | Decide G13 (an authorizing `HTTPClient`) or accept the interim (b)                                                                                                                                                                                                                                           | Bloom           | the Bloom agent                           |
| S1  | Get `OxyDeviceSession` and `OxyHost` onto oxy `main` (or keep the path dependency on `claude/oxy-bloom-native`)                                                                                                                                                                                              | oxy             | the owner's decision; no contract changes |
| S2  | Move Mention's `Package.bloom` to the Bloom line that has `queries:`; add the six providers; keep `declaredPermissions` out of the dev id                                                                                                                                                                    | Mention         | `claude/mention-gaps` and #1692           |
| S3  | A `MentionSession` module (`Sources/MentionSession`, `SessionBackend.native.bloom` over `OxyNativeHost`, a stub for web/tests, `nativeExclude`) with `start/signIn/signOut/authorization/refresh` and `/users/me`; tests like Gemies' (the stub path)                                                        | Mention         | S2                                        |
| S4  | Wire `MentionNative/App.bloom`: `.task { await MentionSession.shared.start() }`, the session client in `profileClient` and the feed's client, `Route.signIn` runs `signIn()` and shows `commonsMissing`                                                                                                      | Mention         | S3, S0                                    |
| S5  | Screens, one per batch, in this order: the own profile (`you`: `ProfileScreen` with `viewerId` and `controls`, needs the G11 nodes), notifications (`NotificationsIsland` fed by an authed source, polling), saved, then the writes on feed rows (follow, like, repost), compose last (drafts, media upload) | Mention         | S4, G11, G9                               |
| S6  | Push registration (FCM) and the realtime socket                                                                                                                                                                                                                                                              | Mention + Bloom | G9                                        |

Verification, as Gemies did and no further without the owner's say: `bloom-native emit` of the host, an
emulator **without** Commons (the `commonsMissing` path, no provider found in logcat, no crash), the stub
suites on the DOM target. A real `ContentResolver` against Commons and any call with an account need the
owner's go-ahead: the session adopts the account the device holds.
