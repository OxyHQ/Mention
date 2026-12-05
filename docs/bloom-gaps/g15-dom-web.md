# G15: Mention's web with the DOM renderer (`bloom build web --renderer dom`), 2026-12-05

What was built: `mention-web-check/prepare.py` copies the pure modules (MentionCore, MentionCards, MentionTrends,
MentionSearch, MentionProfile, MentionTypes, MentionSession) and a web host (`App`, made from `MentionNative`'s routes)
into a scratch project, applies the patch below and `bloom build web --renderer dom` builds it (compiler: `claude/web-app6`
at `a3dc04b8e`). `relaunch-mention-web.sh` serves it on http://localhost:4320 (`serve-mention.mjs`: SPA fallback and a
same-origin forward of `/__api/*` to https://api.mention.org). `mdeep.mjs` loads each route at 1280x800 and 390x844.
Nothing of this is in Mention's sources: the patch only exists in the scratch copy, as Gemies' `gemies-web-check9.patch`.

## Result (mdeep.mjs, both widths, no console errors, real data)

`/explore`, `/explore/who-to-follow`, `/search`, `/search/native`, `/@nate`, `/@nate/followers`, `/sign-in`, `/p/abc`
(opens mention.org), `/` (opens mention.org), `/nowhere/at/all` (not found). Tabs, the Explore tabs, a profile's tabs and
the sign-in button work by click.

## API and CORS

`api.mention.org` answers `access-control-allow-origin: https://mention.org` only, to a GET and to a preflight. A page on
`localhost` cannot read it. The scratch server forwards `/__api/*` and the scratch copy points `mentionAPIBase` there.
To serve the page from another origin (a preview, a localhost dev) the API's CORS allow-list needs that origin; that is a
backend change, not made here.

## Update 2026-12-05: the shell and the post row

Repros are one file with one `App` whose body is the line, `bloom build web --renderer dom` (or `bloom-native emit --target kotlin-compose`).

| Gap | Repro body | Why Mention needs it |
| --- | --- | --- |
| `AppLayout`, `.panels`, `.sidebar`, `.destinations`, `.primaryAction`, `.shellLayout`, `.shellPresentation`, `.gutter`, `.panelGap`, `.drawer`, `.navFrom`, `.contentMaxWidth`, `.bottomBar` (each B0960 on the DOM; on Kotlin: "`AppLayout` outside an island ... is not supported") | `AppLayout(NavigationStack(root: Route.home) { _ in Text("a") }).panels(Panel(.main), Panel(.context, Text("b")))` | the whole shell: sidebar, `main` (620) + `context` (350, `hideBelow 990`), reveal drawer, bottom bar |
| `Sidebar`, `Rail`, `ViewThatFits` | `Sidebar()` | any wide layout; no width condition exists in the language to write one by hand |
| `Destination.icon` / `.activeIcon` take an `IconComponent` (TS), no icon token | `Destination("home", "/").icon(.home)` | the sidebar's rows and the bar, in pure `.bloom` |
| `Panel.width` / `.minWidth` take panelWidth tokens that include no 620 or 350, and `.hideBelow` takes breakpoints (990 is none) | `Panel(.main).width(620)` (B0502) | the main and context panel's own widths |
| `ActionBar`, `Action`, `.active`, `.count`, `.countFormat` | `ActionBar { Action(.like, "Like").count(3).active(true) }` | a post's like, reply, repost, share, save row |
| `Video`, `.muted`, `.loops`, `.autoplay` | `Video(url: u, poster: p).muted(true).loops().autoplay()` | a post's video |
| `StatBar` | `StatBar("a", 40.0, 100.0)` | a poll's options |
| `Text(..array)` spread compiles to `...p(() => ...)`, a function: `TypeError: Spread syntax requires ...iterable` at run time (not at build) | `Text(..parts.map { r in Text(r) })` | a post's rich text (links, mentions, tags) |
| `VirtualList(...).itemKey` / `.itemType` on Kotlin ("No parameter with name 'itemKey'") | `VirtualList(rows, { e in Text(e.item) }).itemKey { r, _ in r }` | `FeedList` (pure feed twin) and a keyed Home |
| No vector / tintable path node | | the brand mark (`assets/logo.tsx`) |

## Update 2026-12-06: Mention on `claude/dom-gaps-mention` ed6d603c2 (+ web-app6, origin/main, G13)

Zero patches to adopt the shell; `prepare.py` still neutralises 18 pieces (it prints them): `.autoplay`, `.countFormat`, `.loops`, `.muted`, `Video`, `ActionBar`/`Action`/`.active`/`.count`,
`VideoPlayer` (the bundle cannot resolve `video-view`), `.link`, `@Environment(\.pathname)`, `Text(..runs.map {...})` (still a run-time TypeError), and the CORS base.
Found this round:

| Gap | Repro / where | Note |
| --- | --- | --- |
| `@Environment(\.pathname)` is B0960 on the DOM | `@Environment(\.pathname) private var pathname` | the sidebar's and the bar's active destination |
| `bloom dev web`: `parameter property has no erasure` for `constructor(readonly bytes)` in `agent-avatar-bav.ts` | `bloom dev web` | fixed in the scratch (8c4d2413b) |
| `bloom dev web`: `@oxy.so/bloom-language/core` is "a package from node_modules" (every file with `defineTokens`) | | scratch maps it to `app-tokens.ts` as the production bundle does |
| `bloom dev web`: the page dies on `Identifier 'RiLink' has already been declared`: the dev module imports a glyph twice | `Icon(.link)` and `let g: Glyph = .link` in one file (`ProfileLinks.bloom`) | the production bundler tolerates it |
| `AppShell` compact drawer is laid at the foot of the document, not at the top | open it from a long Home at 390: its rows are at y = 2597 | |
| Kotlin cannot compile BloomUI's `AppShell`: `Space` vs `Dp`, `bloomSticky` and `Tokens` unresolved; glyphs `hashtag`, `listUnordered`, `accountCircle`, `settings3`, `settings3Fill` missing; `View?` slot typed `Any` | `bloom-native emit` of `MentionShell` | Android keeps the native stack |

## Update 2026-12-06 (later): screens in the framed card, Deck

`mscreens.mjs` walks 16 routes at 1280, 1024 and 390 (overflow, content outside the card, content under the toolbar, off centre).
App-side causes fixed: a screen whose root is a `ZStack` holding a bare `ScrollView` or `VirtualList` is drawn centred at its content's width
(Explore was 462 in a 608 card): the child now takes `.frame(width: .full)` (Explore, Profile, Connections, Post); session-only screens put their
prompt in a `ScrollView` + `.contentGrows()` so Bloom clears the floating toolbar (Activity, Saved, Lists, Channels, Live rooms, Compose pass).
Bloom-side, still open (repros):

| Gap | Repro | Seen as |
| --- | --- | --- |
| `Tabs` does not scroll when its tabs are wider than the strip | `Tabs(sel) { 5 TabItems }` in a 386 wide card | Explore's and Search's strips overflow at 1024 and 390; the profile's strip is 789 in a 608 card |
| A view whose props all have defaults, called as `X()`, throws `Cannot read properties of undefined` at run time | `ExploreRoute()` / `TrendItemRowSkeleton()` | worked around in the app with an explicit argument (twice) |
| A `ScrollView` inside a `ZStack` that carries `.topToolbar` gets no toolbar room | `ZStack { ScrollView { Tabs… } }.topToolbar(...)` | Explore's tabs start under the toolbar (23 < 68) |
| No horizontal `ScrollView` | | Deck's columns cannot scroll across (they shrink instead) |
| `AppShell(style: .docked, scroll: .bounded)` shrinks the sidebar to ~80 px when `main` holds columns with a width of their own | `/deck` at 1280 | |
| `.bl-avatar` of a post overflows its row by 1 to 3 px | Home at 1280 | `mscreens` flags it |

More found porting the rail, the shell and the post screen:

| Gap | Repro body | Why Mention needs it |
| --- | --- | --- |
| `.link(url)` on Text (B0960 on the DOM) | `Text("a").link("https://oxy.so")` | the rail's footer links |
| `Destination` and `Panel` are views, not types: a helper cannot return `[Destination]` (B0204) and a modifier's arguments take no spread (`.destinations(..list)` is B0201), so the destinations are written inline | `func d() -> [Destination] { [] }` | the destinations as data (`mentionDestinations`) |
| No `Locale`/width condition in the language: the same shell cannot say "the bar below 990, the sidebar above" except through `AppLayout` | | the responsive shell |

## Gaps of the DOM renderer (first list) (each is B0960 "the DOM renderer does not draw ... yet" unless it says otherwise)

Minimal repro: a file with one view using the thing, `bloom build web --renderer dom`.

| What | Where Mention uses it | In the scratch patch |
| --- | --- | --- |
| `@Environment(\.locale)` | 7 screens (profile, connections, explore, search): the reader's language | `Locale(identifier: "en")` held in a member |
| `.underline()`, `.italic()`, `.strikethrough()` on Text | legal links, rich post text | dropped |
| `.inverted()` on Button | sign-in buttons | dropped |
| `.cursor(.pointer)`, `.pressFade(n)`, `.hitSlop(.lg)` | rows, menu buttons | dropped |
| `.horizontalSpacing`, `.verticalSpacing` (a wrapping stack's gaps) | profile stats, link chips | dropped (the stats touch) |
| `.scrollLinked(over:scale:y:)` | profile avatar collapse | dropped |
| `ListItem` `.content`, `.supporting`, `.prefix`, `.trailing` | profile card row | the row is an HStack |
| `IconCircle`, `ButtonGroup`, `CappedChipRow`, `Sparkline`, `FollowButton`, `StatBar` | starter pack card, profile header, links, trend row, videos, poll | `Icon`, `HStack`, `HStack`, nothing, not built, not built |
| `.position`, `.autoplay`, `.countFormat`, `.textShadow`, `.onDoubleTap`, `.screenBackground` | post row, videos | not built (post row and videos are not in the web host) |
| `@Observable` bound in a body or a method (`let session = MentionSession.shared`, `if let p = player { p.isPlaying }`) | screens that read the session, the pinned song | session held in a member; the song's toggle emptied |
| `VideoPlayer` (the bundle fails: `Could not resolve "@oxy.so/bloom-language/video-view"` from `Bloom/std/players.ts`) | pinned song | the type replaced |
| A view with only defaulted props called with none (`TrendItemRowSkeleton()`) compiles to `In()` and throws `Cannot read properties of undefined (reading 'showBorder')` at run time, not at build | search's skeleton | `TrendItemRowSkeleton(showBorder: false)` |
| The tab icons are Remix names on the DOM (`"avatar"` is "not an icon of Bloom's set") and the Kotlin glyph names on Android | tab bar | `account-circle` |
| Islands (`FeedIsland`, `PostDetailIsland`, `VideosIsland`) are Kotlin-only | Home, post, Clips | not in the web host: they open mention.org |

Not covered by the DOM yet and not patched (reported, not hidden):

- One screen, one chrome: the root route (`/`) draws a back arrow on its toolbar (the screen sets `.onBack { dismiss() }`);
  the bottom tab bar is drawn on tab routes only and the signed-out banner is not on the web host. The wide layout (1280)
  is the phone's column, centred; the profile's stats lose their spacing (above).
- Mention's palette: the page is Bloom's default pink; Android applies the brand in its `Appearance.kt` overlay and
  the web has no equivalent in the host (`.colorPreset`/seed at the App root is the declarative form).
- A session on the web: `MentionSession` has the stub backend (nobody signed in, "Continue with Oxy" says Commons is
  missing). Oxy's web session (cookie or popup) as a Bloom `SessionBackend` does not exist; OxyHost is Android-only.
- `@route("/@:username/:tab")`: `/@nate` and `/@nate/followers` both work on the DOM (the Kotlin route table skips an
  Optional label not named by the pattern; the DOM does not).
