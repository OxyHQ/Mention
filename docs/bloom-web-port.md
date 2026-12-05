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
| `/p/<id>` | post detail | top toolbar + reply bottom bar | island only (Kotlin); pure `PostDetail` exists, not wired |
| `/activity`, `/videos`, `/compose`, `/settings/*`, `/feeds`, `/lists`, `/saved`, `/watch`, `/live-rooms`, `/channels` | their own | | not ported (mention.org) |

## 2. Theme, from the code

Mention declares no palette of its own: `BloomProvider defaultColorPreset={APP_DEFAULT_COLOR_PRESET}` (`lib/colorEntitlement.ts`: `'blue'`,
a free Bloom preset), `defaultMode="system"`, Bloom's default font family (`styles/typography.ts` only holds a size scale), the reader's own
colour from their account (`useAccountThemeSync`). The one fixed colour is the LIVE red `#FF4458`.
So the theme as Bloom tokens is `.colorPreset(.blue)` at the root of `App`: done in `MentionApp` (one source: Android no longer relies on
`Appearance.kt` for the default, and the DOM page is now blue, not Bloom's pink). The reader's preset and scheme (`.colorScope`) come with the account.
Not ported: the brand mark (`assets/logo.tsx`, one SVG path in `LogoIcon`): there is no vector/tintable-path node in the language.

## 3. What is ported (and where it draws)

| Piece | Android (Kotlin) | Web (DOM, scratch patch) |
| --- | --- | --- |
| Theme `.colorPreset(.blue)` | yes | yes |
| Home: toolbar, For You strip, real posts (`PostItem` twin) | yes, verified on the emulator | yes, real posts (patched, see below) |
| Explore, Search, Profile, Connections, Sign-in | yes | yes (patched) |
| Shell: sidebar, `main` + `context` panels, drawer, bar | no: `AppLayout` is "outside an island, not supported" on Kotlin; `NavigationStack` tabs only | no: see the gaps |
| Right panel (`RightBar`, trends / who to follow) | no | no (the pure pieces exist: `ExploreTrendsStrip`, `ExploreWhoToFollow`) |
| Post detail, Activity, Clips, Compose, Settings | island / mention.org | mention.org |

## 4. Honest list of what does not look like Mention yet (web)

- No sidebar, no right panel, no wide layout: the page is the phone's column with the tab pill. This is the gaps below, not the app.
- The brand mark is the word "Mention" (no vector node).
- The engagement row is plain buttons with raw counts (`ActionBar`/`Action`/`.countFormat` are not on the DOM): "25279", not "25.2K", no active colours.
- Links, mentions and tags inside a post's text are plain text (the DOM breaks on `Text(..runs.map{})`).
- Videos are their poster image; no mute button positions (`.position`), polls are text.
- The profile's stats have no spacing between them; the avatar does not collapse on scroll.
- Not verified against production: mention.org is behind a Cloudflare bot check for headless browsers; no side-by-side capture exists.

## 5. The scratch patch (`docs/bloom-gaps/mention-web-check/prepare.py`) measured

`python3 prepare.py` prints what it neutralises. Now: 32 pieces (the first web build, with Explore/Search/Profile only, needed 21; Home and `PostItem` added 11).
It is the number the Bloom DOM work should drive to 0; each entry is a gap in `g15-dom-web.md`.
