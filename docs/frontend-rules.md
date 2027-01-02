# Frontend rules

Conventions for the Expo/React Native app beyond the general Oxy/Bloom
frontend gotchas in the [Bloom app conventions](https://github.com/OxyHQ/Bloom/blob/main/docs/app-conventions.mdx) and [build-and-runtime-traps](https://github.com/OxyHQ/oxy/blob/main/docs/engineering/build-and-runtime-traps.md). React Compiler and web
virtualization findings specifically: `docs/frontend-compiler-notes.md`.

## Account avatars

Pass the account identity (`kind` and stored `character`) to Bloom's `Avatar`,
including feed authors, collaborators, profile/search cards, notifications and
facepiles. `AccountAvatar` and `AccountAvatarGroup` own only Mention's motion policy: a valid stored bot
character uses `always` when Bloom's public renderer capability reports shared
live rendering; otherwise it keeps `auto`. Human photos, malformed characters
and remote bots without a character do not probe the native adapter or fetch
its compatibility manifest. Absent and photo-only groups do not mount the capability
hook; keep that subscription in the valid-character child, not the feed header. Never invent a character from a username in the
client. Oxy owns creation and repair of missing local bot characters.

The Android app installs `@oxy.so/bloom-avatar-native` and `expo-gl`; adopting the
adapter requires a native binary rebuild. Its provider URL pins the companion's
exported runtime revision under
`https://alia.onl/bloom-character/releases/<revision>/runtime.mjs`. Those assets
must remain available for released binaries. Web uses Bloom's default runtime.
iOS and unsupported/incompatible native hosts retain Bloom's `auto` policy;
this change does not claim shared live rendering on iOS. `LiveAvatar` still
means the Syra broadcast badge and delegates account appearance to Bloom.
`ZoomableAvatar` keeps photo zoom for photo accounts; valid 3D characters use
Bloom's representation without opening an unrelated photo. Its public `onImageError`
notification disables photo zoom after a failed primary image; replacing the
source resets that failure without letting a late old event poison the new photo.
Gemies SDK22.9 preserves an inherited/explicit runtime override inside chat icons
and carries the matching smooth still image; consumer wrappers must not replace
its provider to repair that contract.

The backend hydration projection retains `character` and user-summary cache v8
invalidates the previous projection. Anonymous page cache entries expire after
45 seconds. Frontend feed persistence serializes complete `user`/`authors`
identities; its normal upsert replaces that JSON even when the post timestamp
is unchanged. Cached offline rows refresh through the existing feed fetch,
without clearing unrelated application storage. Author memo comparisons include
kind and character, so a new recipe for the same author ID reaches Bloom.
Starter-pack and feed summaries also carry bounded `memberProfiles` identities
from the existing batched lookup (eight starter-pack members, three feed-list
members, eight feed-detail faces). The card prefers those identities and reads
legacy `memberAvatars` only when the new field is absent, allowing independent
backend/frontend rollout without deriving characters from image URLs.

Gates cover public projection/hydration, notification identity, feed persistence,
same-ID author updates, photo zoom and the lazy capability boundary. The browser
`agent-avatars.spec.ts` executes the built app with real Bloom runtime bytes and
owned feed/profile/search fixtures; it is separate from production API checks.

## Modular panels and Deck

See [Deck workspace](./deck-workspace.md) for account-scoped persistence,
settings, offline/conflict behavior and backend rollout requirements.

The app shell declares `layout="feed"` or `layout="deck"` with
`presentation="framed"`. Bloom resolves the navigation alignment, panel mode,
platform scroll flow and default surface separation. Its `panelLayout` retains
the same main/context IDs and application-owned histories in both families;
descriptors declare their main, context or inspector role. Mention keeps its
8px frame and product-specific column constraints, but does not repeat the
family's mode, flow or navigation gap. Insights sets `expandedPanel: 'main'`, preserving the
same outer width; Bloom owns visibility, transitions, scrolling and bottom-bar
clearance. Do not add another app-specific sidebar breakpoint or width animation.

Inline content that reads device insets uses Bloom's `useContentSafeAreaInsets`
from `@oxy.so/bloom/layout`, so the semantic shell and page do not reserve the
same edge twice. Keep raw device insets for independent portaled/fullscreen
surfaces. Product spacing (such as a profile content offset) remains separate.

Deck uses the same compositor through `layout="deck"`. Its default composition has the current
application page as a fixed first column and three configurable columns. Saved
custom columns can change that count. The compact sidebar mode control preserves
the current route and mounted page; `/deck` activates that mode and resolves to Home.
Its horizontal scroll belongs to the document; each column owns its vertical
scroll. Bloom preserves the top and bottom gutters around bounded columns.
The web host keeps `html`, `body` and `#root` at `height: 100%` with visible
overflow: bounded panels inherit the usable height, excluding classic horizontal
scrollbars, while document pages can overflow naturally. Do not use `100vh` as
the host minimum height; it adds the scrollbar height back into Deck
(gate: `validate:source-rules`).
Bloom also owns the final inline gutter and the sticky sidebar overlap surface.
Its shared CSS responds to document scroll; Mention adds no scroll listener or
route-specific sidebar paint.
It is available only on web at Bloom's `lg` breakpoint and above; both the sidebar
mode control and direct route use `useDeckAvailable`. The first column keeps
Expo's application history. Each additional column has a Bloom memory history
for all internal routes, with back/forward and restored scroll positions.
`lib/navigation/router` binds app links, parameters and navigation hooks to
Bloom’s panel router when embedded on web, and to Expo otherwise. Native
imports use Expo directly. Screens and nested layouts come from the same app route tree; profiles keep their chrome mounted
when changing tabs. Use `useRouter()`, never the global `router` singleton in
reusable screens (gate: `validate:source-rules`). Modified clicks retain canonical URLs for new tabs.
Virtualized lists use the Bloom scroll owner; only that owner restores a panel’s
history offset. Column reselect, scroll and profile colors are scoped too.
Each route declares its chrome through `Screen`, `header` and
`bottomBar`. Routed layouts that own shared chrome also own the single Screen;
child routes render their content inside it, without a nested Screen. Keep the
profile navigator in the same tree position when switching its route header. The same screen uses document scroll normally and the column owner
inside Deck. Header actions from the workspace compose into that header: one
Back button only when history exists and a panel-settings modal for configurable
columns, never a second toolbar. A screen rendered in a panel delegates Back to
Bloom; an unconditional `onBack` would incorrectly show it at the history root.
The modal persists feed, authored width, appearance and base recipe per panel.
Bloom owns resize handles and responsive bounds: supporting vertical splits and enabled Deck columns can resize; the Videos/replies composition remains fixed.
Deck roots render the actual Explore, preset-feed viewer and Saved routes through
`PanelRouteSlot`; do not introduce alternate feed or authentication screens in Deck.
`panelLayout.trailingAction` supplies the end-of-document create-panel action;
adding a column issues a transient `revealPanel` request to bring it into view.
Bloom waits for the compositor's layout transitions before revealing the final
column box and cancels superseded requests. The app must not schedule a second
scroll or assume that a newly mounted panel has already reached its final width.
`activePanel` is passive selection; hydration never requests horizontal scrolling.
Panel definitions and preferences persist in `deckSettings`; reveal requests do
not. App code does not measure panel geometry.
Live feed refresh is opt-in per panel. `FeedUpdatePolicyProvider` reuses the
existing authenticated socket's invalidation events and the screen's authorized
HTTP refresh. Bursts coalesce; reading/hidden-document pauses retain a pending
refresh. Saved keeps its existing bookmark query synchronization. No panel creates
its own transport or renders a post body from a broadcast. Feed uses the
existing owner and keeps its ordinary virtualization and pagination.

### Home, search and the sign-up banner

Put tabs and search in the `PageHeader` accessory so Bloom can measure the full
header. On Home the mark toggles the tab strip at the top of the active list.
After scrolling, a single press returns to the top. A double press requests a
refresh. `homeFeedTabs` stores the strip preference across launches and web tabs.
With the strip visible the header owns a solid fill. With the strip folded the
list runs underneath and Bloom paints its gradient as the offset increases.
Keep the same scroll owner through both states.

`SignInBanner` supplies copy and actions to `BottomPromo`. Its fade sits over the
posts and lets the list receive gestures. The area under the text and button
uses the active screen's fill, including black on Watch. The shell reserves
space for the measured footer once. On short windows use Bloom's fit decision
to keep navigation and video controls reachable. The policies in
`SignupLegalNotice` are keyboard-operable links on web and use the in-app
browser on native.

Profiles declare `Screen.colorPreset`; Bloom scopes the surface, outer border,
header and scrollbar to that panel and restores its recipe on exit. Do not
reintroduce a global screen-color context or route-name checks. HeaderDock reads
Bloom's owner metrics on web; a listener attached to a previous route's DOM node
cannot drive the current header. Native lists supply their existing shared offset.

### Watch and Clips

`WatchStageProvider` owns presentation across queue changes. `WatchControls`
connects the current player to Bloom's `VideoControls`. Keep the player,
progress owner and track selection outside the surface that changes parent.
The native `VideoFullscreen` stays mounted with `open` bound to the stage.
Supply the decoded aspect ratio and Android orientation driver when available.
Bloom handles Back, orientation restoration and the return to portrait while
the window and safe area settle. The wide layout of a covered catalog must
not be selected from the temporary player dimensions.

On web the same video element moves between the page and its dock. Keep the
dock eligible across a jump past the entire player, including Page Down and
scroll restoration. Respect a deliberate pause. Caption cues and transcript
seek the same playback clock. Quality and track options come from the active
source. Use time-update events for buffer progress so a tick never has to
wait for a synchronous native read.

Private progress, downloads and playlist actions belong to the current viewer
and media item. Resolve download eligibility after the item is visible and
request a ticket on explicit activation. Clear local resume state together with
server-backed history when the viewer removes an item. Test these flows with
the fixtures in [video-playback.spec.ts](../packages/e2e/tests/video-playback.spec.ts).

Videos uses Bloom `ScreenPager` for viewport-sized pages and CSS scroll snapping.
The Screen owns available height and navigation clearance. Do not set document
snap styles or window-sized item heights in the app. Scrollbars belong to Bloom's
scroll owners, including the horizontal document scrollbar in Deck.

Feed and reel videos render the same `PlaybackVideoView` in Bloom's persistent
media node. Its stable internal ref owns HLS, so changing the presenter preserves
the element, decoder and buffer. Source replacement belongs to that view and is
serialized; presenters supply the desired source and never replace it themselves.
Which video plays is Bloom's (`@oxy.so/bloom/video-playback`, `docs/video-playback.mdx`
there): `useVideoPlayback` decides eligibility (one audible player, visible on a
visible screen, PiP owner exempt), and `useVideoPlaybackControl` combines those
answers once per shared player, retains the first-frame state, and gates loading.
Mention keeps only what depends on its own storage and sources: the persisted mute
preference (`videoMuteStore`), the player registry and the reel's PiP session.
A hidden feed cannot pause the player adopted by the reel. Neighbor preloading is
bounded by the reel window and stops when the screen or document is inactive,
except for the actual PiP owner. Media selection includes both post and media index.

The reel owns a loading session for each navigation intent, viewer, and chosen feed.
Selection follows the post and media identity; ranked pages only append unique posts.
Callback recreation and ordinary route refocus do not restart the session. An explicit
target that cannot load remains a retryable error instead of opening an unrelated video.

The persistent video view holds its own registry lease, so cancelling a web handoff
releases the navigation bridge without freeing a mounted decoder. No-anchor and
no-flight paths do not retain a bridge. Explicit flight cancellation is limited to
web. Native Bloom owns a separate flying view and keeps the existing bridge
lifetime, including its singleton replacement behavior; its public API does not
expose completion of asynchronous unbinding. Native cancellation needs separate
framework ownership work and device validation.

## Loading screens

Render the screen header and scroll owner immediately. First reads use the matching
content skeleton (posts, profile, notifications, lists, forms, media or insights),
composed from Bloom primitives in `components/loading/ContentSkeleton.tsx` and the
existing domain skeletons. `Skeleton.Region` owns one accessible busy announcement
and one shared, reduced-motion-aware shimmer; do not add app animation timers.
Keep cached content on screen while refreshing and append skeleton rows only when
paging. Authentication gates still wait for a resolved, usable session before
revealing private content. Spinners belong to actions and media buffering, not
initial screen reads. The pre-theme font splash retains only the brand mark.

Deck's Metro route context uses `lazy` mode so the startup bundle does not import
every screen. Stable lazy route components share resolved modules across panels
and revisits; real chunk loads use the panel's Suspense skeleton. Failed imports
reach Bloom's PanelErrorBoundary, whose retry resets only failed module records.
Do not simulate asynchronous loading with `Promise.resolve` over eager imports. The slow-read
Deck regression holds a topic response, checks the skeleton and working Back
button, then checks that revisiting renders cached posts without another read.

Hydrated quotes render synchronously with their parent post. `PostItem` supplies a
stable nested renderer to the attachment row; do not reimport it through
`React.lazy` with an empty fallback. That boundary adds the quote's height after
the virtualizer has measured the parent and shifts the reading position. Keep the
depth limit and memo comparison. The cache retains two related-post hops, so a
boost of a quote keeps both the quote author's comment and its original. Changes
to embedded relations invalidate the row memo independently of the parent's edit
timestamp. A `quotedPostUnavailable` marker renders a generic translated message
without guessing the missing post's identity or access policy. Feed action glyphs
use fixed-size SVGs, so a late icon-font load cannot change the row height.

Feed social reasons come only from `FeedPostSlice.socialContext`, independently
of thread/boost grouping. Its target `postId` decides which row gets “Liked by” or “Reposted by”; a
prepended parent never inherits a reply's reason. Named actors and totals are the
server's eligible public evidence, not inferred from engagement counters. The
label opens that post's matching likes/reposts list and makes no per-row read.
A social repost reason does not duplicate an identical structural booster row. Native
unscoped feeds retain the evidence in viewer-scoped `feedUI`, replace it on refresh
and discard it on account changes; it never enters the global post cache. A named
actor blocked locally suppresses the stale label until the next authorized read.
Mute/unmute writes go through `muteService`, with the originating viewer passed
by the action. Successful writes notify the existing viewer-scoped ranking rule;
SDK preflight is aborted if the viewer changes. A reactive staleness snapshot
withdraws social reasons immediately while the replacement read is pending, and
a failed replacement cannot restore that old evidence.
Person follow controls use Mention's `components/FollowButton` adapter around the
public SDK control. Accepted single follows/unfollows and changed bulk results
invalidate only the originating viewer's feed evidence. Bulk callbacks with no
changed edges do not invalidate; consumer callbacks (including federation sync)
remain composed but cannot run for an outgoing viewer after an account switch.

Feed request deduplication includes viewer generation, page size and normalized
filters. Scroll identities use the same normalized filters with structured
serialization, so delimiters inside values and boolean/string values cannot
confuse separate feeds. A completed request removes only its own in-flight entry;
older requests cannot erase a newer read after a session change. Caller-owned
abort signals remain isolated rather than sharing cancellation.

## Two post-list caches

The saved screen is an ordinary React Query list. Every `<Feed>` surface is a
feed cache: one infinite query per feed (`hooks/useFeedQuery`, key
`viewerQueryKeys.feed`) on web and for every scoped feed on native, SQLite for
native unscoped feeds. A feed warm-starts a remount from the pages it holds
and requests nothing: its `staleTime` is `Infinity`, and staleness is decided
by RULE — `stores/feedStaleness.ts` asks the engagement, lane, safety and byline
authorities whether a write postdates the held read, and only then is page 1
read again (never every loaded page). **Never invalidate the `feeds` family**:
that refetches every loaded page of every open feed. The viewer's own new post,
reply and deletion are written into the feed queries by
`stores/feedQueryCache.ts`, mounted or not. A feed's first page can be started
before its `<Feed>` mounts — `prefetchFeed` (post replies from the route id, a
profile opened from a feed row) and, on web, the home feed's boot read
(`lib/bootFeedRead`), which the feed takes only when the viewer resolves as the
one it was read as (`services/feedPageRead`). Visited home tabs stay mounted
behind `<Activity>`. `stores/engagementInvalidation.ts`
is the single authority for engagement writes; **do not invalidate from the
callers** — the feed row's commands (`components/Feed/postInteractions.tsx`)
and `app/(app)/videos.tsx` both write through the store directly. Client-wide
`refetchOnMount` must stay at the library default.

Ranking preference saves notify `stores/feedRankingInvalidation` only after the
server accepts them. Mounted feeds replace page one; held query and SQLite
pages use the same viewer-scoped staleness rule. For You tuning targets For You.
Never invalidate the whole feed-query family to apply a preference. Following
order is persisted as `feedSettings.following.sort` (`chronological` by default,
or `relevance`) in the existing Feed Settings page. Algorithm presets preserve
that choice. Explicit Following `filters.sort` values participate in query and
transport deduplication; Following Direct never accepts that override.

Feed impressions report once per post/session on hide, blur/background, teardown,
or a deliberate 30-second client dwell cap. They do not report after five seconds:
the server records only one dwell sample per counted view, so an early sample
permanently truncates longer reads. Foreground visibility is shared across web,
native and reels; an actual Picture-in-Picture window remains visible. Refresh
re-registers visible rows even without a new viewport event. Profile telemetry
uses the fetched `author|id|tab` descriptor.

## Post text

`PostContentText` renders composer formatting through Bloom `InlineMarkdown`;
Bloom's React-free inline parser and truncation count visible text rather than
Markdown delimiters or link destinations. Parse the complete source before
clipping, so an ellipsis stays inside its formatting or mention and every link
keeps its complete target. `postInlineMarkdown` only adapts Mention identities:
hydrated display names stay literal and use the same `MentionTextLink` routing
as plain text. Do not introduce another Markdown parser or rewrite stored posts
for display.

## Rules

- **A feed row mounts no controllers.** Every command a row can issue — like, downvote, save, boost, share, the ⋯ menu, sources, insights, community notes — comes from the one app-lifetime controller, `usePostInteractions()` (`components/Feed/postInteractions.tsx`, services bound once by `PostInteractionsBinder` in `AppProviders`). Commands resolve the post from the store when PRESSED; the menu is built then, not per row. Adding a per-row hook for an action the reader might take is the regression #1103 removed; the row-cost harness (`bun run --cwd packages/frontend test:perf`) counts hook slots per row and gates them.
- **No whole-store subscriptions in row code.** A zustand hook called without a selector re-renders every mounted row on any write to that store. Gate: `validate:feed-hot-path`.
- **One scroll owner; an embedded Feed is bounded.** A `<Feed scrollEnabled={false}>` renders inside a parent scroller and is not virtualized — every row stays mounted — so it must pass `previewLimit` (rows capped, never pages) or carry a `bounded-feed:` comment saying why it is bounded. Screens let the Feed own the scroll and hand it their header (`listHeaderComponent`). Gate: `validate:feed-hot-path`.

- **Import runtime values from `@mention/shared-types` public subpaths; reserve its root for types.** The CommonJS root also exports Zod schemas, pulling a second, CommonJS Zod runtime beside the ESM runtime already used by the frontend. Use `/job`, `/lane`, `/realtime`, `/communityNotes`, `/post`, `/feed`, or `/mtn/config` as appropriate. Gate: `sharedTypesEntryIsolation.test.ts`; verify the production bundle after changing entry boundaries.
- **React Query keys and effect deps MUST include `isAuthenticated` / `user?.id`** — SSO restore takes 5–25 s, and keying on `oxyServices` or `[]` fetches once while anonymous and never recovers. Gate private endpoints on `useAuth().canUsePrivateApi`, not just `isAuthenticated` (`usePrivacyControls`'s infinite-401 pattern). Jest does not reproduce this; verify in a real foregrounded tab.
- **People live in the SDK's per-account `User` entity; take the writer before the request.** Fetched actors go in through `lib/actorCache.ts`: call `actorWriter()` before the `await` and write the answer through it, so an answer that lands after an account switch is dropped instead of entering the next account's cache. Code outside React reads the signed-in account through `lib/accountScope.ts`.
- **Bloom components take no `className`.** Use their props, `style`, token styles (`createTokenStyles`) or a wrapping `View`. Typecheck does not catch every case (`Text`, `PressableScale` and icons still accept the prop, which then does not style them as written).
- **Web lists are Bloom's `VirtualList`.** It windows against the Screen's scroller (window or element-kind panel) and owns `onEndReached`, origin measurement and retained-screen idling. Do not add an app-local virtualizer or a load-more sentinel; a missing capability goes into Bloom. Gate: `validate:source-rules`. Why a direct `@tanstack/react-virtual` caller freezes under the React Compiler: `docs/frontend-compiler-notes.md`.
- **Bind the root Bloom provider to Expo Router.** Pass the stable `expoRouterScrollAdapter` so saved offsets and measurements include the nearest route identity and focus. Bloom's universal default is inert; a static shell panel id alone cannot identify different pages. Deck keeps its own navigation scope.
- **Restore layout with the same identity as its content.** Web route `Slot` navigation legitimately unmounts lists. Pass the canonical viewer/feed, saved-query, notification-tab or profile-media identity as Bloom's `restorationKey` so measured heights survive alongside the saved offset. Mention's list wrappers require that identity; never fall back to a route-only or tab-only key. Bloom owns the bounded measurement store. Profile grids keep the profile shell as their sole offset owner.
- **"Can the reader see it?" is Bloom's `useScreenVisible()`** (its Screen is active and the app is in the foreground; `useAppForeground()` for the app half alone). Impressions, live feed updates, reference cards and video playback gate on it — never on `useIsFocused`, `AppState` or `visibilitychange` per feature. It is only as good as the Screen's `active`: a native route screen stays mounted under a pushed one, so every route Screen that renders posts passes `active={isFocused}`.
- **One feed core, two scrollers.** `Feed.native.tsx` (FlashList) and `Feed.web.tsx` (Bloom `VirtualList`) differ only in how they virtualize. Data, rows, pagination, retry/refresh, the pinned-post hold, empty/footer states, the header, impression telemetry, the error boundary and memoization live once in `components/Feed/useFeedCore.tsx`. A behaviour change goes there, never into one platform file; `feedCore.test.tsx` fails if a platform file reads feed state, auth or builds rows itself.
- **`VirtualizedWebFeed`** (`Feed.web.tsx`) is the single scroll-owning path for top-level feed screens, warm-starting a remount from the feed query's cached pages (`hooks/useFeedQuery`); `EmbeddedWebFeed` is for genuinely nested sub-lists only. The `Math.max(totalSize, lastItemEnd)` spacer-size guard stays even though its original cause (a compiler freeze) is gone — cheap insurance. Bloom `AppShell` owns the reading panel, its gutter/masks, document scroll and mobile reveal. `Screen.header` owns route headers; `Screen.bottomBar` contains post-detail replies using Bloom `PageFooter`. Individual screens own semantic body spacing, never a second page frame.
- **ONE retry policy for feed reads, in `utils/feedRetry.ts`.** `services/feedService`
  passes `retry: false` to the SDK linked client and wraps each feed read in
  `withFeedRetry`: 3 requests per failed load, ~500ms/1s with jitter. Do not add
  a second layer — an app-level wrapper on top of the transport's own retry
  (four attempts, 1s/2s/4s) cost up to 16 requests per failed feed load, from
  every mounted feed at once, against a backend that was failing _because_ it
  had been rate limited. Retryability is decided by the HTTP status the error
  carries (`classifyFeedFailure`), never by its message text, and an expected
  transient failure logs through `logFeedFailure` as a `warn`: `logger.error`
  writes `console.error`, which is a LogBox pop-up on native and red console
  noise on web for something the app already recovered from.
- **What the reader did to an item belongs to the item, never to the row that draws it.** Every post, notification and suggestion surface is a virtualized list: native FlashList recycles a cell (the same component instance is handed another item) and the web list unmounts a row that leaves the window. A `useState` in a row therefore either leaks into the next item or dies on scroll: a translated post came back in its original language, an opened content warning closed again, an expanded notification group opened the next group of its type. A translation, an opened warning, revealed sensitive media, an inline-expanded body, an opened notification group or community note, and a dismissed suggestion card live in `stores/readerStateStore.ts`, keyed by the item's id, for the session and reset on an account switch. Server-backed answers (a subscription, a vote, a follow) are written to the query cache or store they came from. A child that holds its own state (a player, a carousel) is keyed by the post, never by its index alone.
- **The client never translates a post on its own.** Hydration (`PostHydrationService`) already resolved `content.text` to the best rendition the server has for this reader — walking an explicit `?lang`, then the reader's Oxy account languages (primary first), then `Accept-Language`, so a device locale never outranks what a signed-in reader declared. It serves the author's own rendition in the first of those languages it has, and a machine translation an earlier reader's explicit request cached only for the reader's primary language (`resolveViewerTag`); within a language, exact BCP-47 locale first, then a same-base fallback. The row renders what it served. `usePostLanguage` reaches `POST /posts/:id/translate` only from an explicit reader action (the Translate icon or the language picker); mounting, render-ahead, recycling and viewability make zero requests. There is no auto-translate preference; do not add one, or a visibility-driven replacement. The Translate icon targets the reader's PRIMARY language (the first account language), reusing a rendition the post already has only when it is in that language — never one in a secondary language they also read (`resolveTranslateTarget`). Author variants the DTO already carries switch locally, and the reader override stays stamped with its `postId` so a recycled row never shows the previous post's translation. Gate: `hooks/__tests__/usePostLanguage.test.tsx`. When the reader's languages change (their Oxy account's — the SDK re-reads the owner profile on focus, so a reorder made on another device arrives too), the posts already held are asked for again rather than re-resolved from the shipped variants: `stores/readerLanguageInvalidation` (fed by `AccountSwitchReset`) invalidates every post-bearing query family and reloads the feeds through `stores/feedStaleness` and `hooks/useReloadOnFeedRuleChange`, so the server stays the one implementation of the rule.
- **A published post is not a draft, and its composer is not somewhere you can land again.** The `/write` tab composer stays mounted for the life of the app, so whatever it holds after a publish is what the next compose opens on. `handlePost` stops autosave before the request (`beginPublish`), deletes the draft through `useDraftManager.publishSucceeded` (which settles an in-flight autosave and reads the draft id as of now, not the render's), empties the composer, and leaves through `useComposeExit().leaveAfterPublish`: a pushed `/compose` pops (or is _replaced_ by Home when nothing is beneath it), and the tab leaves via `leaveTab`, which drops `write` from the tabs' back history. A failed publish keeps the content and saves it (`publishFailed`). The ✕ (`dismiss`) is the opposite on purpose: an unsent draft stays reachable. Gates: `hooks/__tests__/useDraftManagerPublish.test.tsx`, `components/Compose/__tests__/useComposeExit.test.tsx`, `components/Compose/__tests__/composePublishWiring.test.ts` (Bloom's `TabPager` tests own `leaveTab`).
- **One editing session keeps one draft, and it keeps everything.** Every draft write goes through `useDraftManager`: the debounced `autoSave`, the prompt's **Save draft** (`saveNow`) and **Discard** (`discard`). Writes are chained, so a later write always updates the draft an earlier one created rather than starting a second copy, and `useDrafts.saveDraft` reads the stored list, never a stale one in state. A draft stores every attachment a box can hold — event and room included, and each thread box's sources, article, event, room, podcast and order — and restores only what still reads as valid. Discard cancels the debounce, lets a write in flight land, then deletes it; nothing autosaves after. What counts as content is decided once, in `utils/composeContent.ts` (`hasPublishableContent` for the Post button and publish, `hasDraftContent` for autosave and the close prompt); a new attachment is added there. Gates: `hooks/__tests__/useDraftManagerSession.test.tsx`, `utils/__tests__/composeContent.test.ts` (OxyHQ/Mention#1124).
- **Two loggers, identical signatures, opposite meanings for argument two.** `@oxy.so/core/logger` (frontend) is `error(message, error?, context?)`; the backend pino wrapper merges a non-Error second argument as context. Gate: `bun run validate:logger`.
- **ONE Bloom shell** — `app/(app)/_layout.tsx` uses `AppShell` (`feed`, document on web, fixed on native). Native routes own their virtualized lists; never wrap their navigator in a `ScrollView`. Navigation is declared once, as destinations (`components/navigation/MentionNavigation.tsx`): Bloom's `TabPagerProvider` takes them and the shell draws the sidebar rows, the bottom bar, the pager and the compose FAB from them; `useMentionSidebar` only supplies the chrome around the rows (logo, modes, account footer). The drawer closes itself on a choice, the bar minimizes with the screen in front and hides under the keyboard — all Bloom's. A page's own action is `Screen primaryAction` (a Bloom `Fab`): it floats over the content and the shell's compose FAB steps aside while that screen is in front; placement never belongs to the button or the page.
- **Sheets, menus and confirms are Bloom surfaces.** A panel of content opens with `presentSheet(render, options)` (`utils/sheet.ts`, Bloom's `present()` with Mention's no-padding default): a bottom sheet on a phone, a centered card from `md` up. The render function gets the surface: content closes itself with `surface.dismiss()`, and a step that replaces the sheet it came from dismisses it before presenting the next. Menus go through `showActionMenu`, confirms through `confirmDialog`. One `<SurfaceHost />` in `AppProviders` renders them all beneath the app's providers (OxyProvider's own host steps aside for it), so sheet content reaches i18n, the app shell and the post controller. A sheet that has to follow live screen state as it is edited (the composer's sources) is a declarative Bloom `Dialog` mounted by that screen. There is no app-local sheet host; a missing capability goes into Bloom. Video replies use the shared panel compositor for inline/floating presentation, without a separate sheet-driven video transform.
- **Pressing the place you are on reselects it: first to the top, then a reload.** Bloom owns it (`@oxy.so/bloom/screen`, "Reselect"): the AppShell's scope answers the active bottom-bar tab and sidebar row, each deck column is a scope of its own, and an inner tab strip passes `pressOpenTab="reselect"` to Bloom `Tabs` (any other control calls `useScreenReselect()`), never `router.navigate` to the same route. A screen declares only how it reloads: `<Screen reselect={{ refresh }}>` from the component that renders it, `useScreenReselectHandler({ refresh })` from content inside it, or `useReselectReloadKey()` (`hooks/`) for a `<Feed>`. It answers only while its Screen is active. Where the top is belongs to the scroll owner: Bloom's `ScreenScrollView`, the screen viewport and the web document register themselves, and a hand-bound list passes `scrollToOffset` to `useScreenScroll`. A screen with its own scroller (the reel) supplies `scrollToTop` and `isAtTop`.
- **ONE Bloom root** — `app/_layout.tsx` mounts `<BloomProvider>` and nothing else mounts a Bloom state provider. `BloomThemeProvider` (via `persistKey`+`storage`) is the single theme authority; no local theme store, no app-local color-scope helpers, no local `SettingsItem` wrappers. Default color preset: `blue`.
- **Do NOT re-enable GET caching on any linked client** (`utils/api.ts`, the Syra client at `lib/syraApi.ts`). Syra live-rooms talk to Syra's own backend, never `api.mention.earth`.
- **Mention keeps its own CORS middleware on purpose** (`app.ts` + `utils/allowedOrigins.ts`) — do NOT switch it to `createOxyCors`, which cannot express the dev LAN pattern and would broaden production CORS to the whole `*.oxy.so` family.

## Translation keys

Every key in `packages/frontend/locales/*.json` follows the Oxy-wide convention
([oxy ADR 0055](https://github.com/OxyHQ/oxy/blob/main/docs/adr/0055-translation-keys.md)). A key is a path of identifier
segments stored as nested objects (`compose.replySettings.nobody`), never the
English text and never a flat dotted string. The first segment is the feature.
Copy shared across features lives under `common` (`common.save`,
`common.errors.offline`). English (`en.json`) is the source. A translation holds
only its keys, plus the extra plural forms its language needs. A key no code
reads is deleted from every catalog. `bun run validate:i18n` checks call sites
against the catalog, and `oxy-doctor-i18n --ci` checks the key shape. Tests read
copy through `test-support/catalog.ts` (`catalogText`,
`catalogTranslationMock`), never by indexing `en.json` themselves.

## typedRoutes gate

`typedRoutes` is ON and INERT — the general finding (why, and the fix) lives
in the shared [build-and-runtime-traps](https://github.com/OxyHQ/oxy/blob/main/docs/engineering/build-and-runtime-traps.md), not here. Mention's own gate is
`app/(app)/settings/__tests__/settingsRouteTargets.test.ts`: it walks the
real `app/` tree and asserts every route a settings screen navigates to
exists. Scoped to settings on purpose (all-static routes there) — widen it
before trusting it to catch a bad route anywhere else in the app.

- **Settings are one modal** — `MentionSettingsProvider` uses Bloom `SettingsModal` with real `SettingsGeneralPage` / `SettingsProfilePage`, `SettingsCard`, `SettingsRow` and controls. `/settings/*` files are deep-link bridges only; page content lives in `components/settings/pages`. Account operations keep SDK auth and mutation hooks.

## Deep-link boot navigation

The [Expo Router 58.0.30 patch](../patches/expo-router@58.0.30.patch) preserves
layout params when the router seeds a default child route, including when it
reconstructs a missing child navigator state. Unregistering a mounted navigator
preserves its retained route state: resetting it to its default child would make
Back from a notification open Home and lose the selected profile subtab.
Re-registering adopts the complete state; explicit reset actions, router type
changes and declared-route reconciliation remain responsible for intentional
changes.
Without that forwarding, returning
to a profile can restore the layout's `username` while its `index` route receives
no params; the profile header appears but the feed cannot resolve its account.
Existing child states and explicitly targeted sibling params remain authoritative.
Do not merge global URL params or unrelated parent params into every route hook:
retained routes must keep their own destination identity.

The prior Expo Router 57 patch protected pending navigator listeners and partial
state matching. Router 58 replaced those internals, so do not reapply the old
`useOnGetState` / `findMatchingState` changes without checking the current router.
The seeded-state regression lives in
`packages/frontend/components/providers/__tests__/seededRouteParams.test.ts`.

When upgrading Expo Router or changing this patch, run the production-browser
regression in `packages/e2e/tests/deep-link-boot.spec.ts`, including its captured
history writes. Require no transient home URL, no browser `pageerror`, and correct
back/forward traversal. An eventual correct URL or a screenshot alone cannot
detect the intermediate `/` rewrite. Keep the existing native stack header patch intact.

## Camera shutter gesture ownership

A held shutter records until its gesture finishes in either Photo or Video mode.
A Video tap starts a hands-free recording and the next tap stops it. Track hold
ownership separately from the selected mode in `CameraCapture.tsx`.

The shutter pan owns release through `onFinalize`: this includes a stationary
hold whose pan never activates, a completed drag and cancellation. Do not stop
from `Pressable.onPressOut`; React Native also emits it when the pan takes the
responder, while the finger is still down. That handoff truncated a physical
Android recording to 67 ms during upward zoom. Finalization resets zoom, while
`useVideoRecorder` owns pending-permission cancellation and unmount cleanup.
`cameraShutterGestures.test.tsx` exercises actual Gesture Handler transitions
and the recorder with a native camera stub; device acceptance still checks the
native event ordering and encoded clip.

## Shared controls and rows

Bloom supplies `Button` and `Button.Group` for actions, `GroupedSection` and
`GroupedSectionItem` for settings, and `ListItem` for person and conversation rows.
Mention supplies identities, translated labels, permissions and callbacks. Custom
noninteractive row text uses `pointerEvents="none"` so clicking the visible name
opens the shared row; follow controls stay in the separate trailing slot.
