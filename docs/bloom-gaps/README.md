# Bloom gaps found while migrating Mention (pinned toolchain)

Pinned: `@oxy.so/bloom` 24.4.0, language 2.14.0, compiler 1.22.0. One minimal repro per gap; the
numbering is the one in `docs/bloom-migration-plan.md`, section 4.

| Gap | File                                                                                                                                                                                        | Kind                                                                                         |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| G4  | `g4-if-let-over-foreign.bloom`                                                                                                                                                              | silent miscompile, priority                                                                  |
| G6  | `g6-foreign-count.bloom`                                                                                                                                                                    | silent miscompile, priority                                                                  |
| G5  | `g5-foreign-child-draws-nothing.bloom`                                                                                                                                                      | silent, draws nothing                                                                        |
| G7  | `g7-body-only-for.bloom`                                                                                                                                                                    | error without a fragment form                                                                |
| G1  | `g1-hyphenated-props.bloom`                                                                                                                                                                 | missing language surface                                                                     |
| G2  | `g2-no-region-or-heading-level.bloom`                                                                                                                                                       | missing language surface                                                                     |
| G3  | no file: `Button` has no `href` + `target="_blank"` + `textStyle` as one; `.link(url)` opens a new tab on the web only, and a JSX `Button(href:, target:, textStyle:)` stays                | missing surface                                                                              |
| G8  | no file: `Date.toLocaleString()` has no exact twin (`formatted(date: .numeric, time: .standard)` matches in `en-US`; other locales unchecked)                                               | parity unverified                                                                            |
| G9  | no file: stdlib lacks WebSocket, Permissions, Camera, Audio (new line has them), Notifications, SQLite, SecureStore, ShareIntent, Location, Haptics, WebView, Lottie, LiveKit, reachability | missing stdlib                                                                               |
| G10 | no file: pinned `bloomc migrate` is `--from 0.x` only                                                                                                                                       | tooling                                                                                      |
| G11 | `g11-kotlin-backend-nodes.md` and `g11-native-profile-and-connections.patch`                                                                                                                | Kotlin backend lacks seven nodes; blocks the native profile, connections, Search and Explore |
| G14 | `g14-lazy-loading.md`: no lazy boundary (`lazy(() => import())` + `Suspense`); `migrate` refuses `import()`; holds `MentionSettingsProvider` and 38 `Lazy*`/`*Loader` files                 | missing language surface                                                                     |
| G13 | no file: `HTTPClient` has no authorizer or on-401 hook, so a host cannot give the pure screens a client whose bearer stays fresh (plan, section 9.4)                                        | missing stdlib surface                                                                       |
| G12 | no file: `bloomc migrate` of Bloom `main` turns `useQuery` into `@Query` and keeps `queryClient.invalidateQueries` (a list would not refresh)                                               | tool hazard                                                                                  |

## Running a repro

From `packages/frontend` of a checkout with the locked toolchain (the repros import `./g-source`,
so copy the directory next to a `.bloom` module of the app target):

```bash
mkdir components/ZGap && cp docs/bloom-gaps/g*.{bloom,ts} components/ZGap/   # from the repo root
cd packages/frontend
../../node_modules/.bin/bloomc check --allow-ts-imports --project . components/ZGap
NODE_PATH=../../node_modules node ../../docs/bloom-gaps/compile-bloom.cjs components/ZGap/g4-if-let-over-foreign.bloom | grep -n "true ?"
cd ../.. && rm -r packages/frontend/components/ZGap
```

`compile-bloom.cjs` prints the JavaScript the app's Jest/Metro transform makes of a `.bloom` file
(`node compile-bloom.cjs <file> [ios|android|web]`; run it with `NODE_PATH=../../node_modules`).

Expected results with this toolchain: G4 and G6 check with 0 errors and the output holds
`true ? …` (G4) and `items.count` (G6), G5 compiles to `$render(state.value.title ?? undefined)`; G7 is B0504; G1 is B0104.
