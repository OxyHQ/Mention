# Mention's web and Android as one `.bloom` source: the port, read from the code (2026-12-05)

Source read: `packages/frontend/app/_layout.tsx`, `app/(app)/_layout.tsx`, `app/(app)/(tabs)/*`,
`components/navigation/{MentionNavigation,useMentionSidebar,MentionHomeHeader}`, `components/shell/bottomBarRoutes.ts`,
`components/RightBar.tsx`, `lib/colorEntitlement.ts`, `styles/*`, `Native/compose/.../Appearance.kt`, `docs/bloom-language-nodes.mdx` of Bloom.
Nothing here is copied from a screenshot (mention.org answers headless Chrome with a Cloudflare challenge, so no production capture was possible).

## 1. Route -> panel map (what the code does)

The shell is Bloom's `AppShell` (`app/(app)/_layout.tsx`): `layout="feed"`, `presentation="framed"`, `drawer="reveal"`,
`gutter 8`, the sidebar from `useMentionSidebar`, a bottom bar (`bottomBarVisibility="compact"`, the compose action as its FAB),
and three panels.

| Panel | Role | What it holds | Widths and rules in the code |
| --- | --- | --- | --- |
| `main` | main | the routed screen: web `<Slot/>` (the document scrolls), native `ExperimentalStack` over the tab group | 620; 978 while a video's engagement is open; 390 in Deck; its `bottomBar` is `SignInBanner` signed out |
| `context` | context | `RightBar` (trends, who to follow: `WidgetManager screenId="home"`), `WatchVideoRail` on `/watch/*`, `VideoSuggestions` on `/videos` | 350, `sticky`, `hideBelow 990`, `appearance plain`, `chrome none`, hidden in Deck |
| one per Deck column | main | `DeckColumn` | `minWidth 300`, `maxWidth 620`, resizable, reorderable |

Destinations (`useMentionDestinations`): `camera` (page), `index /` (bar), `explore`, `videos` (bar), `watch`,
`activity` (bar, badge = unread), `live-rooms`, `channels`, `communities` (preview), `saved`, `feeds`, `lists`,
`you` (bar; `/@handle` on the web, `/you` native; sidebar row only when signed in, after Home), `settings` (a sheet),
`write` (page). The bar shows Home, Videos, Activity, You; the sidebar shows every destination with a label and an icon.
Compact (< 990): `main` alone, the sidebar a reveal drawer, the bar at the bottom. Wide: sidebar in flow, `main`, `context`.
The bar is hidden on `/compose` and `/welcome`; signed out the bar's place is the sign-in invitation (`/videos` keeps the bar).

Routes -> screen (all inside `main`, one screen = one panel = one chrome):

| Route | Screen in code | Chrome | Pure `.bloom` today |
| --- | --- | --- | --- |
| `/` | `(tabs)/index`: `MentionHomeHeader` (leading menu + search, centred logo, trailing Ask and Notifications), underline `Tabs` of the pinned feeds, `Feed` | top toolbar | `MentionHome/HomeScreen` (this port): toolbar, For You strip, posts as `PostItem` |
| `/explore`, `/explore/<tab>` | `explore/_layout`: title, underline tabs as routes, search button | top toolbar | `MentionSearch/ExploreScreen` |
| `/search`, `/search/<q>` | search | top toolbar | `MentionSearch/SearchScreen` |
| `/@handle`, `/@handle/<tab>`, `/@handle/followers` | `[username]` | top toolbar over the banner | `MentionProfile/ProfileScreen`, `ConnectionsScreen` |
| `/p/<id>` | post detail | top toolbar + reply bottom bar | `MentionHome/PostScreen` (this port) |
| `/activity` | `(tabs)/activity` | top toolbar | `MentionHome/ActivityScreen` (signed out: the sign-in prompt; the list comes with the session) |
| `/videos`, `/compose`, `/settings/*`, `/feeds`, `/lists`, `/saved`, `/watch`, `/live-rooms`, `/channels` | their own | | not ported (mention.org) |

## 2. Theme, from the code

Mention declares no palette of its own: `BloomProvider defaultColorPreset={APP_DEFAULT_COLOR_PRESET}` (`lib/colorEntitlement.ts`: `'blue'`,
a free Bloom preset), `defaultMode="system"`, Bloom's default font family (`styles/typography.ts` only holds a size scale), the reader's own
colour from their account (`useAccountThemeSync`). The one fixed colour is the LIVE red `#FF4458`.
So the theme as Bloom tokens is `.colorPreset(.blue)` at the root of `App`: done in `MentionApp` (one source: Android no longer relies on
`Appearance.kt` for the default, and the DOM page is now blue, not Bloom's pink). The reader's preset and scheme (`.colorScope`) come with the account.
Not ported: the brand mark (`assets/logo.tsx`, one SVG path in `LogoIcon`): there is no vector/tintable-path node in the language.

## 2a. Update 2026-12-06: the shell is adopted (web)

`MentionWeb/App.bloom` (`MentionWebApp`) is the web's root: BloomUI's `AppShell(style: .centered, sidebar, main, context, bar, drawerOpen)` around
`MentionApp`'s routes (`AppStack`, the `NavigationStack` without tabs: the shell's sidebar and bar are the navigation), Mention's `.colorPreset(.blue)` and the session.
`MentionShell/Shell.bloom` has the sidebar (the 11 rows of `useMentionDestinations`, compose, account block), the compact `MentionTabBar`
(Home, Clips, Activity, You; signed out the sign-in banner takes its place, as `bottomBarContent` does) and `RightBar` as the context panel.
Checked in Chrome (`mshell.mjs`, `mdeep.mjs`): 1280 and 1024 = sidebar + main + context, no bottom bar, the frame holds still while the document
scrolls; 390 = main alone, the bar (or the banner), the drawer from Home's menu button. The compiler is Bloom's scratch `scratch/mention-shell`
(`claude/dom-gaps-mention` ed6d603c2 + `origin/main` + G13 + the `.environment` provider and film glyph for Kotlin).
Android keeps its native stack with tabs (`NativeApp` in `MentionNative`, the same `RouteScreen`s): the Kotlin backend does not draw `AppShell` yet.

Update: `presentation: .framed` (claude/dom-gaps-mention 63aad30bd) is adopted: main and context are cards on the page, the sidebar outside them, as `layout: feed`, `presentation: framed` in the code. Checked at 1280, 1024 and 390 (15/15 shell checks). Not done on Bloom's side: the card veil is a strip, and Android drops `pinned`.

## 2a-bis. Deck (demo)

Read from `components/deck/*`: `useDeckSettings` holds panels by id (source, width 390, resizable), their order, `deckEnabled` (device-local),
at most 24; the sidebar's `Standard | Deck` modes switch it; each column has its own navigation and a source menu. Ported: `ShellState`
(MentionCore) holds `deck` and the `DeckPanelState` list (Home, Explore, profile `nate` to start; `addPanel`, `removePanel`, 24 max);
the sidebar has the mode switch and, in Deck, the sources to add; `/deck` opens it; `MentionWeb.DeckColumns` draws one screen per panel
(`DeckScreen`) in `AppShell(style: .docked, scroll: .bounded)`. Not ported: persistence and sync (`deckPersistence`, `deckSync`), per-column
navigation, the column header menu, drag-reorder and resize.

## 2b. The shell, first declaration (`packages/frontend/Sources/MentionShell`, superseded by 2a)

`MentionShell.bloom` (`Shell.bloom`) declares the shell in the API's shape: `AppLayout(navigator)` with `.shellLayout(.feed)`,
`.shellPresentation(.framed)`, `.drawer(.reveal)`, `.gutter(.sm)`, the 14 `Destination`s of `useMentionDestinations` (names, addresses,
labels as `String(localized:)`, icons by token, `bar`/`page`/`preload`/`sidebar`/`sidebarAfter`/badge/`onPress`), the compose
`.primaryAction`, `Sidebar()` (plain, md, no search, no theme toggle, logo, account foot) and the panels `Panel(.main)` and
`Panel(.context, RightBar(...))` (sticky, plain, no chrome, `hideBelow(.lg)`). `RightBar.bloom` is the context panel's content, pure and
drawing today (search box, trends widget, who-to-follow widget, footer). The module is in `Package.bloom` but no target depends on it, so
Android and the web build do not compile it; `bloom check` holds it. When the DOM and Kotlin draw `AppLayout`, the host's `App` is
`MentionShell(navigator: AppStack(), ...)`. Written against the lines `claude/dom-gaps-mention` (882b88364) does not have yet:
shell/panels, `Destination` icon tokens (the checker already takes tokens), the panel width tokens 620 and 350 and the 990 cut.

## 3. What is ported (and where it draws)

| Piece | Android (Kotlin) | Web (DOM, scratch patch) |
| --- | --- | --- |
| Theme `.colorPreset(.blue)` | yes | yes |
| Home: toolbar, For You strip, real posts (`PostItem` twin) | yes, verified on the emulator | yes, real posts (patched, see below) |
| Explore, Search, Profile, Connections, Sign-in | yes | yes (patched) |
| Shell: sidebar, `main` + `context` panels, drawer, bar | no: `AppLayout` is "outside an island, not supported" on Kotlin; `NavigationStack` tabs only | no: see the gaps |
| Right panel (`RightBar`, trends / who to follow) | no | no (the pure pieces exist: `ExploreTrendsStrip`, `ExploreWhoToFollow`) |
| Post (`PostScreen`: toolbar, focal post at full length, replies) | yes, verified (real post and replies) | yes (patched) |
| Activity, signed out (`ActivityScreen`: the sign-in prompt) | yes | yes |
| Right rail (`RightBar`: search, trends, who to follow, footer) as a view | builds; not mounted (no shell) | yes, on `/rail` (patched) |
| Clips, Compose, Settings, Saved, Watch, Live rooms, Channels, Feeds, Lists | island / mention.org | mention.org |

## 4. Honest list of what does not look like Mention yet (web)

- No sidebar, no right panel, no wide layout: the page is the phone's column with the tab pill. This is the gaps below, not the app.
- The brand mark is the word "Mention" (no vector node).
- The engagement row is plain buttons with raw counts (`ActionBar`/`Action`/`.countFormat` are not on the DOM): "25279", not "25.2K", no active colours.
- Links, mentions and tags inside a post's text are plain text (the DOM breaks on `Text(..runs.map{})`).
- Videos are their poster image; no mute button positions (`.position`), polls are text.
- The profile's stats have no spacing between them; the avatar does not collapse on scroll.
- Not verified against production: mention.org is behind a Cloudflare bot check for headless browsers; no side-by-side capture exists.

## 4c. How much is ported, 2026-12-06

13 of the host's 21 routes are pure screens on Android and the web (62 %): 8 with content and real data (Home, Explore, Search, Profile,
Connections, Post, Sign-in, Activity's prompt counted apart below) and 5 session-only screens drawn as their signed-out state through
`SignedOutPage` (Compose, Saved, Lists, Channels, Live Rooms, plus Activity's prompt). Content with data: 7 of 21 (33 %); with Clips (Android island) 8.
Still `ComingScreen` (mention.org): Watch, Feeds, Settings, a topic, a hashtag, the trend graph. The signed-in states of all of them need the session's private API.

## 4b. How much is ported (before)

Route cases of the app host (`MentionNative.Route`, 21): 8 are pure screens that draw on Android and the web (Home, Explore, Search, Profile,
Connections, Post, Sign-in, Activity signed out) = 38 %. Clips draws on Android only, as an island (+1 = 43 % on Android). The other 12 are
`ComingScreen` (mention.org). Of the shell: destinations, panels and sidebar are declared (checked, not drawn); the right rail is ported
as a view except `LiveRoomsWidget`. Not counted: the signed-in states (feed tabs, follow, like, reply, the notifications list), which need the session's API.

## 5. The scratch patch (`docs/bloom-gaps/mention-web-check/prepare.py`) measured

`python3 prepare.py` prints what it neutralises. Now: 33 pieces (the first web build, with Explore/Search/Profile only, needed 21; Home, `PostItem` and the right rail added 12).
It is the number the Bloom DOM work should drive to 0; each entry is a gap in `g15-dom-web.md`.

## 6. The visual oracle and parity (2026-12-06)

The original web of Mention is built locally from the repo (no install): `expo export --platform web` in `bloom-migration-next/packages/frontend` with
`EXPO_PUBLIC_API_URL=http://localhost:4322` (the CORS front `cors-proxy-mention.mjs`), served with SPA fallback on :4325 (`.android-build/mention-original-web`).
mention.org itself answers headless Chrome with a Cloudflare challenge. `mside.mjs` writes original | new side by side (`.android-build/mention-side/`),
`mparity.mjs` measures key elements by text in both pages and fails over `TOL` px (16), `mscreens.mjs` walks 16 routes at 3 widths.

Measured at 1280 (home, signed out), new minus original: sidebar x within 1 px; sidebar rows start 52 to 56 px higher (the original has the Deck/collapse
icon row and the vector mark above them); "New Post" 20 px left and 18 up (the original's is dark with the quill, ours is the accent); "Search Mention" dy 0;
tabs "For You" dx 4 dy 5; trending dy 4. 13 of 18 anchors are beyond 16 px; mean deviation 20.5 px. `mscreens`: 22 of 48 screen/width pairs pass.

What differs and is not yet rebuilt (original | new):
- Toolbar: search button at the start, the vector mark centred, "Ask Alia" pill and the bell at the end | the title text, search and bell.
- Sidebar: the vector mark; two icons above the rows (Deck, collapse); the legal notice under "Sign in"; "New Post" dark with the quill; row height 48 | text mark, Deck icon only, no notice, accent button, 44.
- The sign-in invitation is a card at the main panel's foot at every width | only below `lg`, in the bar.
- Tabs: the open tab bold in the accent colour | muted.
- Right rail: a rule between the trends and who-to-follow widgets; no card | card; no rule.
- Post action row: outline glyphs | filled, from the stand-in ActionBar the DOM drew.

### 6b. After the sidebar, toolbar and Deck pass (same day)

- Deck is Bloom's own now (`AppShell(deck: [ShellPanel], activePanel:)`, claude/dom-gaps-mention 615696966): `ShellState` holds the panels, `MentionShell.deckShell`
  maps them to `ShellPanel`s, `/deck` and the sidebar's Deck button open it; three framed cards (Home, Explore, a profile), the deck scrolls across.
  Not ported: persistence and sync, per-column navigation, the column header menu, reorder and resize.
- `.inverted()` works: an earlier edit of the sidebar's New Post had not applied (a formatter pass had changed the lines the edit looked for), so it
  looked like a Bloom bug. It is not one; no gap is registered for it.
- Sidebar at 1280, new minus original: rows and buttons within 2 to 9 px (Home 2, Explore 2, Settings 2, New Post 9 and 3, Create account 3 and 2, Sign in 3 and 2).
  Toolbar: search at the start, the name centred, Ask and Notifications at the end (the vector mark waits for a tintable vector node in Bloom: not registered
  with a repro yet beyond the note in HomeScreen). The sign-in invitation as a card pinned at the main panel's foot needs a panel-level bottom toolbar
  (`Panel.bottomToolbar` pinned to the card): in the document it is at the end of the page, so it is below the fold.
- `mparity.mjs` now: 8 of 18 anchors beyond 16 px, mean deviation 16.7 px (before: 13 of 18, 20.5 px). What is left: Explore's tabs 53 px high (the
  ZStack/ScrollView toolbar room gap), the right rail's widget headings (widths of the text boxes, positions within 8 px), and everything at 1024, where the
  original draws a different layout (not read yet).

### 6c. With web-app6 af7ddeb01 (toolbar room, Tabs that scroll, sticky bars)

- The sign-in invitation is now each routed screen's own `.bottomToolbar { SignedOutFooter() }` (MentionWeb `AppStack`), pinned at the card's foot at every
  width as the original draws it; the shell's bar slot is none when signed out (one invitation, not two). It drew nothing before the fix of the bars' `--bl-frame-*`
  fallbacks (web-app6 af7ddeb01).
- Explore's tab row now sits under its toolbar (`mparity` dy 3, was -53) and the profile and Explore strips scroll along themselves.
- `mscreens.mjs` ignores what is inside a horizontal scroller and allows 4 px: 27 of 48 screen/width pairs pass. What fails is app-side widths: the post row's
  stat boxes (up to 17 px over), ExploreTrending and ExploreTrendsStrip rows (588 in 576, 640 in 608), Search's field and rows (624 in 608).
- `mparity.mjs`: 8 of 18 anchors beyond 16 px, mean 15.6 px; the sidebar rows and buttons at 1280 are within 2 to 9 px; what is left is 1024 (the original
  draws another layout there) and the rail's heading boxes.

### 6d. Deck, Bloom's (claude/dom-gaps-mention a5f57262f, ADR 0008)

`MentionShell.deckShell` is `AppShell(style: .docked, presentation: .framed, sidebar:, main:, deck: Deck(state:, title:, screen:, add:))`: the state is
`DeckState(key: "mention.deck", defaults: [main "/" (resizable false, flexible false, controls false), "/explore", "/explore/trending"])`, a panel's screen is the app's
`NavigationStack(root: Route.home) { RouteScreen }` (MentionWeb), the title is `deckTitleOf(source)`, `add` is `AddPanelButton` (one button per source,
ending in `deck.add(source)`). Deleted on our side: `ShellPanel`/`deck:` as a list, `DeckPanelState` and `DECK_MAX_PANELS` in MentionCore, the hand-made `/deck`
route, `DeckEntry` and `DeckScreen`. The switch is the sidebar's Deck button (`ShellState.deck`). The original saves under localStorage `mention:deck:workspace`
(zustand persist, a record per viewer, plus server sync by `deckSync`); Bloom saves `{panels, active, next}` under its key in `KeyValueStore("bloom.deck")`: the key
should carry the viewer (`mention.deck.<id>`) when the session is in.
Measured at 1280, 1920 and 2560 (`/tmp/deck.mjs`, no page errors): sidebar 260, first panel x 260, 390 wide, panels 8 apart, radius 28, top 8; at 1920 and 2560 the
flexible panels grow to 620. Open: the cards are 770 high at every window height (770 in 1080 and in 1300; the ADR's own harness fills the window): not reproduced in
Bloom's harness, so likely the shell's root height with this `main`; to look at with a599. `bloom dev web` dies on this build with `Unexpected token '!'` (a TypeScript
non-null assertion in a module the dev eraser does not handle); the static build (`dev-mention-web.sh` without `--dev`) is fine. Not checked here: reorder by drag,
resize, close, add, per-panel history (a599's `shell-deck.mjs` checks them in Bloom's own harness).

### 6e. On claude/dom-gaps-mention 93d646617 (+ web-app6 af7ddeb01)

- Shell: `scroll: .bounded` with `deck:`, `Deck(screen:)` takes a `DeckPartState` and Bloom wraps it in `NavigationPanel`, `contextFramed` is false (the rail is a column), the
  sign-in invitation is the shell's `footer` at every width (no per-screen bottom toolbar, the shell's bar is none signed out), the sidebar's mark is `SVGIcon` with the path of
  `assets/logo.tsx` (`MentionMark`). Removed: the explicit `showBorder`/`tab` arguments that worked around views called with no props (the call now works).
- Measured in Mention (mdeck2.mjs, dev server): panels are innerHeight - 16 high at 1280x800 (784), 1920x1000 (984), 2560x1300 (1284) and 1280x500 (484); the page does not scroll;
  adding a panel from the add slot works. Against the original's Deck at 1280x800 (:4325, the sidebar's "Deck mode" button): the same boxes, panels at x 260 and 658, 390 wide,
  784 high, 8 apart, radius 28.
- What differs from the original's Deck: its default panels are feed views (`/feeds/view?descriptor=trending`, `following`) and Saved, with the panel's title at the toolbar's start;
  ours are Explore pages (the feed view screen is not ported, so Trending and Following are Explore's tab and `/feeds`); the original's main panel carries the sign-in invitation
  inside the panel, ours does not in Deck. Not exercised in Mention: reorder by drag, resize, close, per-panel back, splitting by dropping a panel on another's edge.
- `bloom dev web` serves Mention here: it needed `deck-drop.ts` without constructor parameter properties (a one-line change in the scratch Bloom, 'dev web: no parameter
  properties in deck-drop.ts'); the earlier `Unexpected token '!'` is gone with this Bloom.
- Post row: the avatar rail now keeps its width (`.shrink(.never)`): the avatars no longer leave the row. `mscreens.mjs` (tolerance 4 px outside, 8 px inside): 33 of 48. Left:
  Explore's rows (12 px over), Explore Trending (32), Search's field and rows, the profile's list rows. The early ellipsis in post rows was not investigated.

### 6f. Deck gestures in Mention (`mdeckgestures.mjs`, 1920x1000, dev server): 17 of 18

Pass: reorder by the panel menu (start, end), resize by drag and by ArrowRight, persistence of order and widths after a reload, Split beside and Split below, close and add to 1, 2, 4
and 6 panels, panel history (Search opens in the panel, the page address stays, Back returns), no page errors. Fails: reorder by dragging the grip (`Reorder Trending` onto the
Explore panel, 16 pointer steps: titles do not change; the menu route does reorder). Sent to the Bloom agent with the repro. `deck-drop.ts`'s constructor parameter properties,
which broke `bloom dev web`, are fixed in claude/dom-gaps-mention 4bfe2d5c6 (with a jest guard); Mention's scratch still carries the same change. Also Bloom-side: `TopToolbar` takes a view
title on the DOM (`TopToolbar(SVGIcon(...))`), not on Kotlin; Mention's Home title is still the text "Mention" (not tried). Panels can open from a link with
`NavigationLink(route, newPanel: true)` or `openInNewPanel(route)` (not used yet). The Deck mode flag (`ShellState.deck`) is not persisted across a reload (the original's
`deckEnabled` is device-local and saved). Still open: the feed-view screen for the default Trending and Following panels, the invitation inside the main panel in Deck,
the remaining `mscreens` failures (33 of 48 pass) and the early ellipsis of post rows, the active tab in bold and the accent, `ActionBar`/`SegmentedControl`, the clean-code pass and view tests.
