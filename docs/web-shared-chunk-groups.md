# Proposal: shared web chunks by sharing group (Expo serializer)

Status: proposal. Nothing here is patched locally; filing it upstream with Expo is the
owner's decision. Measurements: `build:analyze` with bun 1.4.4, Expo SDK 58
(`@expo/metro-config` 58.0.21), 2026-12-04.

## The problem

Expo's web export makes every route file an async chunk. The legacy chunking strategy
(`@expo/metro-config` `createLegacyChunkingStrategy.extractCommonChunk`) moves
every module that two or more async chunks contain into one `__common` chunk, and the entry
requires it, so `index.html` loads it as a startup `<script>`. An `import()` maps to exactly
one file, so the strategy has nowhere else to put shared code: a module two rarely visited
pages share costs every reader on every page.

Mention works around this by hand: a module stays out of startup only when one `import()`
is its single way in (see "Initial JavaScript after #1216" and "Shared screens behind one
boundary each" in [PERFORMANCE_BUDGETS.md](PERFORMANCE_BUDGETS.md)). That holds only while
nothing else imports the module, and it breaks silently when a second feature starts using
the same helper.

Example, OxyHQ/Mention#2334 (the settings routes in `.bloom`): +6,964 B of startup gzip
against main 25ad06d1e (2,034,109 B), split as:

| Modules added to `__common`                                                  | Why they are there                                                                                                     | Marginal gzip                   |
| ---------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- | ------------------------------- |
| Bloom Data `query`, `query-observer`, `query-hooks`, `realtime`; `useLatest` | kept by the tree-shaken `@oxy.so/bloom-data` and `bloom-language/core` barrels, which the always-loaded layouts import | 5,721                           |
| std `Concurrency`, `JSON`, `Logger`                                          | shared by `/events/[id]` (std `Data`) and the settings modal                                                           | ~1,000 (with the next two rows) |
| std `Regex`                                                                  | shared by `/hashtag/[tag]`, `/mention` and `AccountInfoScreen`                                                         |                                 |
| `bloom-language/router/route-params`                                         | kept by the router barrel, which only route chunks import                                                              |                                 |

One `import()` boundary in front of the three routes was measured: 2,041,413 B, 340 B
worse than without it, because every module above still has a second way in.

## Granular mode is not the answer

`experiments.chunking.mode: 'granular'` (same tree, main 25ad06d1e) produces 1,692 JS files
instead of 1,291 and fails `web-font-preload` (the font URL leaves the startup JavaScript).
What a cold load fetches, gzip:

| Route   | Legacy (files) | Granular (files) | Change   |
| ------- | -------------- | ---------------- | -------- |
| `/`     | 2,083,900 (8)  | 2,118,729 (247)  | +34,829  |
| hashtag | 2,081,506 (7)  | 2,118,756 (248)  | +37,250  |
| profile | 2,091,880 (8)  | 2,248,002 (303)  | +156,122 |
| events  | 2,083,498 (7)  | 1,962,344        | −121,154 |
| mention | 2,081,313 (7)  | 1,959,786        | −121,527 |

It fragments for two reasons: the layouts are siblings of the routes in the entry's route
context, so it never learns they load on every URL; and it has no minimum chunk size, so
every combination of owners becomes a file.

## The design

Between legacy and granular, in the serializer:

1. **One async chunk per sharing group.** For a module in two or more async chunks, its
   group is the set of async chunks that contain it. Modules with the same group go into
   one chunk, `__shared-<hash>.js`, which each member chunk lists as a required chunk (as
   the entry lists `__common` today), so it is fetched with the page that needs it, not at
   startup.
2. **An always-loaded list.** A group that contains an always-loaded route chunk goes to the
   startup chunk, as today. The list is the one `scripts/web-layout-preload.mjs` already
   preloads (the root layout, `(app)/_layout`, `(app)/(tabs)/_layout`), passed as
   configuration, because only the app knows which layouts every URL renders.
3. **A `minSize` floor.** A group below the floor (for example 4 KiB gzip) is merged into
   its member chunks instead (duplicated) when there are at most N members, and into
   `__common` otherwise. That bounds the file count, which is what granular mode lacks.

What it does not change: a module reached statically from an always-loaded layout is
startup code under any strategy. The 5,721 B Bloom Data row above is such a case.

## Separate, pending: the Bloom Data query subpath

Pending the owner's OK, because it adds a published subpath to `@oxy.so/bloom-data`'s
`exports` map.

Export tree-shaking keeps a barrel's re-export as soon as any module in the app uses it,
and the module it points to then loads wherever the barrel loads. The `.bloom` std
`models` module (a Bloom compiler file, generated into `.bloom/std/Bloom/`) imports `queryCache`, `useKeyedQuery` and `usePagedQuery` from the
`@oxy.so/bloom-data` barrel. The always-loaded layouts already import that barrel for
`query-client`, so the first `.bloom` screen with a `@Query` or a `Mutation` (here
`/events/[id]`) puts the whole query engine into startup JavaScript. If bloom-data exported
the engine as its own subpath (for example `@oxy.so/bloom-data/query`) and the std `models`
module imported it from there, the engine would load with the screens that use it. The same
applies, at 165 B, to `useLatest` through `@oxy.so/bloom-language/core`. Both are Bloom
changes; no Mention import() boundary can reach them (measured: one boundary in front of
the three routes was 340 B worse).

## Gate impact

- `analyze-bundle --ci` counts the scripts `index.html` names. Under this design those are
  still the entry and the startup chunk (unlike granular mode, where `index.html` names
  only the entry), so `initialJavascriptGzipBytes` keeps meaning "what every page
  downloads first". For
  #2334 it would fall by about 1,000 B (the sharer rows); the ceilings in
  `bundle-budgets.json` stay as they are.
- `deferredSources` keeps working unchanged: a `__shared-*` chunk is not initial.
- `web-layout-preload.mjs` would also preload the `__shared-*` chunks its three layouts
  require (none today); `web-font-preload.mjs` is unaffected, because the entry and the
  startup chunk keep the same modules.
- `web-chunk-guard.mjs` is unaffected: `__shared-*` chunks are lazy, so a failed one is
  recovered by `lib/chunkReload.web.ts` like any route chunk. Per-route measurements must
  follow a route chunk's required chunks, as the browser does.
- Native is unaffected: native bundles are not chunked.
