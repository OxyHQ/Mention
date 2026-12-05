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

## Gaps of the DOM renderer (each is B0960 "the DOM renderer does not draw ... yet" unless it says otherwise)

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
