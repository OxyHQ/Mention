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

| Kind | Where | Files | Lines | What it is |
|---|---|---:|---:|---|
| Stopgap: the React target | `app/`, `components/`, `lib/`, `hooks/` (the `Mention` app target) | 306 | 24,731 | `.bloom` syntax over React Native: 261 of the 306 import TS by path (`allowTsImports`), 63 import `react-native`, 48 still pass `className:`. Metro compiles each to a React component; the app still ships Hermes, the JS bundle and Expo. |
| Pure | `Sources/<Module>` (`MentionCore`, `MentionTypes`, `MentionPost`, `MentionFeed`, `MentionProfile`, `MentionCards`, the islands, `MentionNative`, the stores) | 61 | 13,327 | No TS imports. The same source compiles to Kotlin (the islands and `MentionNative`, Android without React Native) and to the web target. |

The measures that count (coordinator, 2026-12-05), with their value on this branch:

| Measure | `origin/main` | this branch |
|---|---:|---:|
| Provisional `.bloom` (`app/`, `components/`, `lib/`, `hooks/`) | 299 | 306 |
| Non-test `.tsx` | 365 | 358 |
| Pure `Sources/` `.bloom` files | 61 (1 with a TS import) | 62 (0 with a TS import) |
| Pure screens and islands (`FeedIsland`, `PostDetailIsland`, `VideosIsland`/`VideosReel`, `ProfileIsland`, `NotificationsIsland`, `ProfileScreen`, `ConnectionsScreen`) | 8 | 8 |
| Real native routes of `MentionNative` (of 21) | 3 | 3 |

Batches 46 to 48 moved 7 `.tsx` to 7 provisional `.bloom` (net: `.tsx` -7, provisional +7): they were
made before this rule and are the last provisional ones without a stated reason. Section 5 says why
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

`packages/frontend`, files tracked by git, `.d.ts` left out. Tests are `__tests__`, `*.test.*`,
`test-support` and `__fixtures__`.

| Area | .bloom | .tsx | .ts | .js | test files | LOC (tsx+ts+js) |
|---|---:|---:|---:|---:|---:|---:|
| `app/` (routes) | 88 | 143 | 0 | 0 | 23 | 18,028 |
| `components/` | 211 | 205 | 115 | 0 | 275 | 54,518 |
| `hooks/` | 1 | 2 | 118 | 0 | 92 | 12,639 |
| `utils/` | 0 | 0 | 95 | 0 | 85 | 10,490 |
| `services/` | 0 | 0 | 46 | 0 | 41 | 7,376 |
| `lib/` | 3 | 1 | 87 | 0 | 51 | 6,407 |
| `stores/` | 0 | 0 | 26 | 0 | 38 | 6,005 |
| `db/` | 0 | 0 | 13 | 0 | 9 | 2,425 |
| `context/`, `assets/` | 0 | 7 | 0 | 0 | 3 | 448 |
| `constants/`, `types/`, `interfaces/`, `styles/` | 0 | 0 | 11 | 0 | 5 | 584 |
| `modules/` (Expo modules; Kotlin not counted) | 0 | 0 | 4 | 1 | 4 | 768 |
| `scripts/`, `worker/`, root config | 1 | 0 | 3 | 20 | 0 | 5,495 |
| `Sources/` (pure) | 61 | 0 | 0 | 0 | 0 | 0 |
| `test-support/`, `__tests__/`, `__fixtures__/` | 0 | 0 | 0 | 0 | 51 | 0 |
| **total** | **365** | **358** | **518** | **21** | **677** | **125,183** |

(677 test files: 348 `.tsx`, 310 `.ts`, 16 `.js`, one `.mjs` and two Bloom probes in `test-support/bloom`.)

By class (non-test source, 1,571 files with tests):

| Class | Files | LOC | Meaning |
|---|---:|---:|---|
| 1a UI: views | 258 | 65,048 | `.tsx` in `app/`, `components/`, `assets/`: migrable to `.bloom` now |
| 1b UI: route wrappers | 92 | 384 | 4-line `export { default } from './x.bloom'`; Expo Router discovers `.[tj]sx?` only. They go with the router, not by hand |
| 2 Logic: hooks | 120 | 12,639 | `use*` over react-query, zustand, i18next, `@oxy.so/*` |
| 2 Logic: utils, lib, services, db, stores, types, helpers beside views, context | 399 | 40,849 | Pure functions, API clients, SQLite, observable stores |
| 3 Native and Expo | see 4 | | |
| 4 Tooling: tests (`.ts`, `.tsx`, `.js`) | 674 | 116,562 | Jest (`react-test-renderer`), not shipped |
| 4 Tooling: config, scripts, Expo modules | 28 | 6,263 | Metro, Jest, `app.config.js`, tailwind, Cloudflare `worker/`, build scripts |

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
- `bloom-lang-dts` writes `X.d.bloom.ts` beside every `.bloom`, including under `__tests__`
  (`lib/logging/__tests__/bloomLogLines.d.bloom.ts`); in a checkout where `bun run typecheck` has run,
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
project): 47 migrated, 36 need review, 84 refused. The refusals: a `.d.ts` type it cannot resolve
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

| # | Gap | Minimal repro | Workaround and who feels it |
|---|---|---|---|
| G1 | A hyphenated prop is not a labeled argument. | `Text(role: "heading", "aria-level": 1) { x }` is B0104 | `..["aria-level": 1]` spread (one value type per dictionary). codemod refusals: `aria-level` 4, `aria-hidden` 2, `aria-invalid` 2 |
| G2 | The language has no heading level or `region` role on `Text`/stacks. | `RawText(x).role(.header)` draws `role="heading"` with no `aria-level`; no `.role(.region)` | Keep RN `Text`/`View` (TopicStatHeader, TopicContextCard). `prop:role` 5, `role` 4 |
| G3 | `Button` has no `href` + `target` and no `textStyle`. | `Button(Text("x")).link(url)` opens a new tab on web, but the JSX `Button` pair is what tests and wrapping labels use | Bloom JSX `Button(href:, target:, textStyle:)`. `button:href` 3, `button:target` 3 |
| G4 | `if let x = <TS-typed ternary>` compiles to a condition of `true` with no diagnostic. | `let value = state.status == "ready" ? state.value : none` then `if let value = value { value.title }` throws on `undefined` | `if value { … }` (truthiness) as `PostPodcastAttachment` does. Silent miscompile: should be B0xxx |
| G5 | A TS-typed value as a child draws nothing. | `Text(className: "x") { value.title }` renders `children: null` | `"\(value.title)"` |
| G6 | On a `Foreign` value `.count` compiles to `.count`, not `.length`. | `useQuery(...)` data then `data != none && data.count > 0` is always false | Annotate the type first: `let blocks: [PublishedFederationBlock]? = q.data`. Silent |
| G7 | `body` that is only a `for` is B0504, with no fragment form. | `var body: some View { for x in xs { Row(x) } }` | `Group { for … }` (draws nothing when empty, no extra box) |
| G8 | `Date.toLocaleString()` has no exact twin; parity checked in `en-US` only. | Homiio's date | `Date(iso, strategy: .iso8601).formatted(date: .numeric, time: .standard)`; other locales unverified |
| G9 | Missing stdlib for the native integrations (section 5, wave 5). | No `WebSocket`, `Permissions`, `Camera`, `Audio`, `Notifications`, `SQLite`, `SecureStore`, `ShareIntent`, `Location`, `Haptics`, `WebView`, `Lottie`, `LiveKit`, reachability in the pinned stdlib (it has Core, Math, Time, URL, JSON, HTTP, Storage, Pasteboard, Image, Video, Splash, Island, Concurrency, Regex, Logger, Localization, Navigation, Dialogs, Data, Documents) | `Bloom`'s new line (`claude/toolbar-rename`, PR #1692) already adds `Audio`, `Camera`, `Permissions`, `WebSocket`, `Media`, `Viewport`; not used here. Notifications, SQLite, SecureStore, ShareIntent, Location, WebView, Lottie and LiveKit are in neither |
| G10 | No TSX to `.bloom` step in the pinned toolchain (section 3). | `bloomc migrate --from 0.x x.tsx` is B0103 on the first `import` | The coordinator allowed Bloom `main`'s codemod as a tool (section 3.1); its output needs review |
| G11 | The Kotlin backend does not draw `Skeleton`, `SkeletonGroup`, `EmptyState`, `Sparkline`, `StatBar`, `Chip`, `CappedChipRow`. | `bloom-native emit … --module MentionNative` with the profile wired: 16 constructs not covered; on #2309's `MentionSearch`: 30 | The profile, its connections, Search and Explore stay web fallbacks in `MentionNative`. `docs/bloom-gaps/g11-kotlin-backend-nodes.md`, with the patch |
| G12 | `bloom migrate` (Bloom `main`) rewrites a react-query `useQuery`/`useMutation` into BloomData's `@Query`/`Mutation` and keeps calling `queryClient.invalidateQueries`. | `hidden-words.tsx`: the list would not refresh after adding a word (a different cache) | Never accept its output for a file that reads a query; port by hand with `useQuery({…})`, as `transparency` does |

## 5. The plan: files, class, what each needs, batch, risk

Rule (coordinator, 2026-12-05): put pure first. A batch that deletes TSX says how many provisional
`.bloom` and `.tsx` it removes; a provisional `.bloom` is written only where no pure path exists, and
its reason is here.

### 5.0 What already has a pure twin, and what each swap waits for

| Provisional or TSX (today) | Pure twin | Callers | Waits for |
|---|---|---|---|
| `components/ListCard.bloom`, `FeedCard.bloom`, `ProfileCard.tsx`, `StarterPackCard.tsx`, `SuggestedProfileCard.bloom` (988 lines) | `Sources/MentionCards` | ~30 files: the Profile tabs (#2358), Search (#2309), `lists.tsx`, `feeds/marketplace`, interstitials, WhoToFollow | #2358 and #2309 merging (three of the five callers' files go with them). Then an adapter: the pure cards take an `onPress` closure where the TSX pushes `/lists/<id>` by default, and lack two things the TSX has (press scale, the web's hover card on the byline) |
| `components/Feed/PostItem.tsx` (1,519), `feedRows.tsx` (687), `Feed.{native,web}.tsx`, `postMenuActions` | `MentionPost/PostItem`, `MentionFeed` (`FeedList`, `FeedRows`) | every feed, search, saved, post detail | A feed-wide adapter (likes, reposts, menu, translation, reader state, row-cost budget): its own series of PRs, H risk. Not a batch |
| `components/Post/Attachments/*` (Article, Link, Nested, Room, Poll, ExternalEmbed), `PostCommunityRow`, `ContentWarning` | `MentionPost/PostEmbed`, `PostReferenceCard`, `PostPollLive`, `PostCommerce`, `PostItem` | `PostAttachmentsRow` | The PostItem swap above: converting them to provisional `.bloom` first would be wasted work, so **batch 50 as first drafted is dropped** |
| `components/Profile/*`, `ProfileScreen*`, `ConnectionsScreen` | `MentionProfile` | the `[username]` routes | #2358 (W6) |
| Search, Explore, the rail's trends | `MentionSearch`, `MentionTrends` | `app/(app)/search`, `explore`, `RightBar` | #2309, #2307 |
| the content skeletons | `ContentSkeleton` TS-free | 128 importers | #2337 |
| Settings pages, `connected-ai`, `hidden-words`, `settingsPages.tsx` | none: no pure settings module | the settings modal | Provisional is the only path now. They read react-query, so by hand with `useQuery({…})` (G12), as `transparency` and `muted-lanes` were. Reason on file: no pure settings screen exists and BloomData is not wired to the app's `QueryClient` |

Real native routes (`MentionNative`, 3 of 21: home, videos, post): what opens each of the other
placeholders. Profile and connections: pure screens exist (`ProfileScreen`, `ConnectionsScreen`) and
the wiring is written (`docs/bloom-gaps/g11-native-profile-and-connections.patch`) but the Kotlin
backend lacks five nodes (G11). Search and Explore: #2309 plus the same nodes. Notifications, profile
tab, compose, saved, sign in: a native Oxy session client. Explore, watch, live rooms, channels,
feeds, lists, settings, trends, hashtag: no pure screen yet.

Risk is for a batch of its size: L (leaf, tests pin the copy), M (state, queries, platform forks),
H (hot path with a perf budget, or a contract other Oxy apps rely on).

| Area | Left | Class | Needs | Batch | Risk |
|---|---|---|---|---|---|
| `components/` leaves: TopicStatReports, StatsRow, PresenceIndicator, NotFoundPage, `common/AccountPickerSearchFeedback`, `ui/AccountAvatar{,Group}`, `Profile/ProfileUnavailable`, `videos/WatchPlayerSurface{,.web}` | ~20 `.tsx` | 1a | Link `asChild` + hover state; `.web` pairs share types with the base, so migrate both; Profile ones wait for #2358 | 49 | L-M |
| `components/Post/Attachments` (Article, Link, Nested, Room, Poll, CommerceCard) and `Post/PostCommunityRow`, `ContentWarning` (#2415) | 8 | 1a | feed row-cost harness (`test:perf`, "no headroom" in the poll fallback); `PostReferenceCard.bloom` is the pure twin | dropped (5.0) | H |
| `components/settings` rest: `connected-ai`, `hidden-words`, `BoostWithdrawalSettings` (after #2493), `MentionSettingsProvider`, then `settingsPages.tsx` (323) | 5 | 1a | react-query queries and mutations (`useQuery({…})` works); `@oxy.so/services` `useAuth` | 51 | M |
| `components/Feed/interstitials` (5), `FeedInterstitialSlot{,.web}`, `Feed/*` | 19 | 1a | web `VirtualList` vs FlashList fork (`Feed.native`, `Feed.web`), `useFeedCore` is TS | 52 (interstitials), later the Feed core with `MentionFeed` | M-H |
| `components/Profile` (24 tsx, 22 ts) | 46 | 1a/2 | #2358 replaces the TSX with `MentionProfile`; do not touch before it merges | none; verify after #2358 | H |
| `components/Compose` (9 tsx 7.7k LOC incl. ComposeScreen 3.6k), `Camera` (2 + 3 ts), `payments`, `Commerce`, `Jobs`, `deck`, `insights`, `notifications`, `feeds` (FeedBuilder 1.2k) | ~35 | 1a | camera (`expo-camera`, gap G9), `react-native-keyboard-controller`, `expo-location`; each is a screen with its own state | 53 onward, one screen per batch | M-H |
| `app/` real screens (51 tsx, 17.6k LOC) | 51 | 1a | `useLocalSearchParams`, `useRouter` (165 files use the router facade), list screens use `VirtualList`; the 88 `.bloom` routes already show the pattern | by feature: lists, starter-packs, memberships, jobs (7 files 2.3k), moderation, live-rooms, watch, activity, saved, lanes, search, videos | M-H |
| `app/` wrappers (92) and `_layout.tsx` (2) | 94 | 1b | Gone with the router: `Routable` enum + `NavigationStack` (`MentionNative` already declares the routes) | wave 6 | H |
| `hooks/` | 120 | 2 | react-query (`@Query`/`Mutation` in `bloom-data` 0.5.0, `QueryCache`), `@oxy.so/core` | wave 4, with the screen that uses each | M |
| `stores/` (26) | 26 | 2 | Pattern already on `main`: observable store in `Sources/<Module>` with a TS facade (`feedScrollStore`, `entityFollowStore`, `livePresenceStore`, `videoMuteStore`); ~8 more are open PRs | wave 4 | L-M |
| `utils/` (95), `lib/` (87), `services/` (46), `db/` (13), `constants`, `types`, `interfaces`, `styles` | 247 | 2 | Pure functions port 1:1 (`Linkify`, `TimeAgo`, `apiRows` did); API clients to `HTTPClient` (stdlib has `HTTP`); `db/` to a SQLite binding (G9); types to `MentionTypes` (generated) | wave 4 | L-M, db H |
| `context/` (5), `components/providers` (6), `AppProviders` | 11 | 2 | Provider tree becomes the App's environment keys; Oxy session via the native `ContentProvider` client | wave 5 | H |
| `modules/` (`mention-widgets`: 65 Kotlin files; `pip-transport`) | 5 ts + 1 js | 3 | Already native Kotlin; stays, loses its Expo module wrapper | wave 6 | M |
| Native/Expo integrations | see below | 3 | gap G9 per item | wave 5 | M-H |
| Tests (674), scripts, config, `worker/` | | 4 | Not shipped, do not count for the rule "no tsx in the compiled app". Jest suites follow their subject (a suite of a deleted TS module is rewritten against the `.bloom` module, as `*Bloom.test.ts` did); Playwright e2e (`packages/e2e`, 76 ts) drives the web build and stays | with each batch | L |

Native and Expo integrations, by files that import the library (non-test): `expo-notifications` 2 files
plus `app.config.js` (push token, opener, badge; FCM), `expo-camera` 3, `expo-sqlite` 5,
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
   and finally the boot (`app/_layout.tsx`, splash, push registration, share intent). This is where
   the APK check starts to pass; until then it fails on every line of section 1.

## 6. What the frontend takes from the other packages

`@mention/shared-types` is consumed through its built `dist` (stale `dist` makes
`bloom-lang-dts` fail on fields added since: rebuild with `bun run build` there) and
generated into `Sources/MentionTypes` for Bloom. `packages/sdk` (publishing) and `contracts` are
types and a client that the frontend reads through `@mention/shared-types` and `@oxy.so/mention-contracts`;
they stay TypeScript, and the frontend takes a Bloom client (`HTTPClient`) from the same OpenAPI
instead. No public API of another Oxy app changes in this plan.

## 7. Done in this stretch (branch `claude/bloom-migration-next`)

| Batch | Files | .tsx before to after |
|---|---|---|
| 46: topic context notices | `TopicContextCard`, `TopicContextNotices`, `TopicStatHeader` | components 212 to 209 |
| 47: reference cards | `HomiioCaseCard`, `VibbrEventCard` | 209 to 207 |
| 48: settings pages | `transparency`, `muted-lanes` | 207 to 205 |

| 49: the media proxy in pure Bloom | `MentionCore/MediaURLs.bloom`; `PostEmbed` and `utils/mediaUrls.ts` call it | pure Sources with a TS import 1 to 0; `.tsx` and provisional unchanged |

Frontend `.tsx`: 365 to 358 non-test files; provisional `.bloom` 299 to 306 (batches 46 to 48: -7 `.tsx`,
+7 provisional, made before the pure-first rule); pure `Sources/` files 61 to 62. Typecheck 0 errors,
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
