# Public search indexing

Mention serves the same Expo application shell to browsers and crawlers. The
backend provides the initial title, description, canonical URL, robots directive,
Open Graph fields and JSON-LD. The frontend `SEO` component keeps those head
fields current after client-side navigation.

## Head metadata handoff

The renderer marks its title, meta, canonical and JSON-LD elements with
`data-mention-seo="true"`. A ready route adopts those fields; navigating away
also retires the initial metadata. Proven aliases preserve the original request
identity separately from the canonical URL until their profile is ready.

Initial post metadata remains authoritative because the backend evaluates raw
safety and visibility signals that the hydrated client DTO does not contain.
When navigating client-side to a post without that server proof, use generic
`noindex,nofollow` metadata without body text, content-derived images or structured
data. A direct request for an eligible public URL still receives indexable head
metadata. Do not infer eligibility from `metadata.isSensitive` alone.

## The first frame (public pages)

A public, ungated post page carries its content in the initial HTML: the
author (linked), the words (with real links; someone else's link is
`rel="nofollow ugc"`), the media with alt text (the author's, else "Image by
<author>") and its box reserved, the time and the counts
(`packages/backend/src/services/webshell/prerender.ts`). It is laid out like the app's mobile post
screen (measured on the live app at 412 px) and painted with the document's
theme tokens, as a fixed layer over `#root` — never inside it, because React's
first commit clears its container and the app first draws its loading states.

The app boots underneath, untouched. When the route has committed the same
content (`<SEO ready>`) and its own `<h1>` is on screen, `main:packages/frontend/lib/prerender.ts`
fades the layer out (160 ms) and removes it; navigating elsewhere first, or
eight seconds after the app mounts, removes it too. A reader without
JavaScript keeps the layer. Measured on a local production export through the
real renderer (Lighthouse mobile, applied Slow 4G and 4x CPU): an image post's
LCP 2.0–2.15 s and CLS 0.005, against FCP ~10.6 s and LCP ~14.5 s without it.

Home, `/explore`, `/hashtag/<tag>` and every public profile root (a publication's
with the plain account frame and an `Organization` as its `ProfilePage`'s main entity)
carry theirs too, and a post page lists up to 20 replies under the post:

- home: the `<h1>`, the description, the "What is Mention?" section, a list of
  facts, the 12
  hashtags the most accounts used in the last week, among those the hashtag sitemap
  lists (from the last sitemap build, never a request-time read) and a footer of links (Google Play, Explore, Watch,
  GitHub, Oxy, Newsroom, Terms, Privacy, Consumer Health Data Privacy), in the address's language
  ([below](#the-homepage-in-each-language)); the shell's `<noscript>` says the
  same;
- explore: a title and a short description of what Explore shows ("Explore
  Fediverse and Bluesky conversations on Mention", in English, Spanish and
  Catalan by `?hl=`, one canonical page), then its links grouped under
  Hashtags (20 in use), People (the authors of the posts below, once each)
  and Posts (the newest 20 indexed posts, replies left out), in the shell's
  `<noscript>` too;
- hashtag: the tag, the latest 20 indexable posts and the hashtags they share;
- channel and profile: name, bio, avatar (`alt` = the name), the latest 20
  posts, and for a remote account the link to its page on its own server;
- every listed post links `/p/<id>`.

Every one of these pages, and a catalog film's, links back to the homepage
from a footer (`publicPageLinks.ts`): `<a href="https://mention.org/">Mention</a>`,
`…/?hl=es` or `…/?hl=ca` when the address asks for that language; a Watch page's
footer adds Explore, with the same `?hl=`. A post, a Watch page and a film add a
short breadcrumb: Mention, then the author (post) or Watch, then the page. The
homepage's own footer links `@mention`. All of it sits in the frame that browsers
that run scripts never paint.

A list holds only posts whose own page is indexed (`indexablePost`), is cached
like the card, and a cold one takes a token from the post pages' render budget;
refused or failing, the page goes out without it
(`prerenderPostLists.ts`). A landing layer (`data-mention-prerender="landing"`:
home, explore and hashtag, whose app screens draw no `<h1>`) leaves as soon as the route
is ready. A local profile whose design the server cannot reproduce, and a
remote one, get the plain layer in the document's theme.

Only a page the web shell already renders for anyone gets a frame: public,
published, a visible author, no content warning, not a boost (whose frame would
put the original's words under the booster's name). The frame is built from the
same hydrated post as the card and cached with it (`post:semantic-v3`); the
visibility verdicts are this request's own. A local public profile gets a frame
too (`packages/backend/src/services/webshell/prerenderProfile.ts`), painted the
way the app paints it: in its owner's colour, resolved like Bloom's
`resolveProfileColor` and drawn with that preset's tokens from the release's own
palette file (`profile-palettes.json` in the web export, written by the theme prepaint
script), with the design's banner cropped like the app's cover, the avatar,
name, handle, bio, both rows of counts, the link chips, the join date and the tab
strip. A profile whose colour is a free seed (`#rrggbb`, computed at run time by
Bloom's colour engine), or whose palette the release does not serve, gets the
plain layer rather than the wrong colour; so does a federated profile. The cover is
the 640 px rendition at its CDN location (the `?variant=` 302 resolved once and
held with the card cache), and the app's boot downloads go after it
(`fetchpriority="low"`); the handover waits for the app's own images on screen,
so its 1280 px cover never pops in. Measured the same way: a profile's LCP
21.3–22.2 s → 2.37–2.49 s, CLS 0.017.

The #1211 lesson stands: the frame must look like the app's screen, or the
handover is the flash #1211 removed. Change the post screen's layout, and change
`prerenderStyle` with it.

## The Bloom document origin

Mention serves the static Expo export through `packages/frontend/worker/index.mjs`.
The existing document protocol keeps its `X-Bloom-` names. The Worker reads the
protocol in `packages/frontend/worker/origin.mjs`.
The Worker keeps the shell of its own release and asks this backend, for every
page request that is no file of the build, for that page's document parts: it
sends the request to the API host with `X-Bloom-Document: parts` and
`X-Forwarded-Host` set to the web host (so the request is an apex one). The
policy stays here, because it reads signals the public API never exposes.

- A page the web shell renders (home, explore, a post, a profile, a hashtag, a
  channel, a video page, a job) answers its own status (200, 404, 503 with
  `Retry-After`…), its own `Cache-Control` and `X-Robots-Tag`, `Vary:
X-Bloom-Document`, and `application/vnd.bloom.document+json`:
  `{ "document": "page", "head", "body", "noscript"?, "lang"? }`. `head` is what
  the HTML document gets before `</head>`. The Worker replaces the default title
  when the API supplies one. `lib/seoHandoff.ts` keeps the server tags marked
  `data-mention-seo` for the initial page and releases them on navigation.
  `body` is the first frame (hidden from a browser that runs
  scripts by its own gate style), inserted ahead of the app's root.
- Any other path (an app route) answers `{ "document": "app" }` without asking
  the shell origin, with `X-Robots-Tag: noindex` where `appRoutePolicy` says so.
  The Worker decides 200 or 404 from its release's own route table.
- Redirects, `robots.txt`, sitemaps, `llms.txt`, oEmbed, the player, ActivityPub
  and `.well-known` answer as they always do, and the Worker relays them.

Such a request never fetches the shell, needs none (home and explore do not
502 without one), and carries no CSP authorization for inline scripts: the
merged page's headers are the Worker's. A request without the header is
answered exactly as before.

### Edge identity

The Worker reaches this service from Cloudflare's own address, so without more
`req.ip` names the Worker for every reader (every per-address limiter and
`hashedIpKey` would share one bucket), and the zone's `x-verified-bot` header is
the verdict for the Worker's subrequest. With the key it shares with this
service, the Worker sends on every request to the origin:

| Header                 | Value                                           |
| ---------------------- | ----------------------------------------------- |
| `X-Bloom-Edge-Key`     | the shared key (`BLOOM_EDGE_KEY`)               |
| `X-Bloom-Client-IP`    | the reader's address (their `CF-Connecting-IP`) |
| `X-Bloom-Verified-Bot` | `1` or `0`: the edge's verdict for the reader   |

`middleware/bloomEdgeIdentity.ts`, mounted before every other middleware,
compares the key in constant time. When it matches, the reader's address (an
IPv4 or IPv6 literal, else ignored) becomes `req.ip` and `req.ips` (own
properties of the request, shadowing Express's getters), and the verdict becomes
`x-verified-bot` (`CRAWLER_SIGNAL_HEADER`), replacing the zone's. Otherwise (no
key configured, none presented, a wrong one) the three headers are removed and
nothing else changes, so a header anyone can send never counts. They are never
logged; `bloom_edge_identity_total{result="trusted"|"refused"}` counts them.

CI provisions it: each backend release (`deploy-aws.yml`, and the config-only
`deploy-backend-config.yml`) runs `.github/scripts/sync-bloom-edge-key.sh`
before it registers the task definition. When SSM has no
`/oxy/mention/BLOOM_EDGE_KEY`, a key (64 hex characters from the runner's
CSPRNG, masked, never printed) goes to it and to the production Worker's secret
`BLOOM_EDGE_KEY` together; when it has one, the release keeps it (the deploy
role may write SSM but not read it: `put-parameter` without `--overwrite`
answers ParameterAlreadyExists). A new key is made only on purpose (a leak, a
Worker that lost its copy): the parameter's owner deletes it, the next release
(or `deploy-backend-config.yml`) writes a new one to both, and while old tasks
drain they refuse the Worker's identity.

Until 2026-12-11 every release made a new key. The Worker took it at once, the
draining tasks refused it for the rollout's eight minutes, every reader behind
the Worker shared Cloudflare's address in the page limiter (300 a minute), and
its HTML 429 reached Google as the app's empty page with a 200 (120 posts, 40
hashtags, 13:15-13:28 Madrid). The Worker now answers such a refusal with a 503,
`no-store` and the limiter's `Retry-After` (Bloom ADR 0013), or the edge's last
copy of the page within `stale-if-error`. The beta Worker has no key.

## Theme before JavaScript

The exported `index.html` starts with Bloom's theme bootstrap
(`main:packages/frontend/scripts/web-theme-prepaint.mjs`: `getThemeBootstrap`, the default preset in
light and dark plus a 1.5 KB script that reads the saved theme), and the
provider adopts it (`prepaintTheme={THEME_PREPAINT}`). `global.css` no longer
paints a fixed `#0b0b0f`, and the web splash stays light on a light document.
The Worker includes the hashes of the exported inline scripts in its content
security policy. Test the release HTML through the Worker whenever the bootstrap
changes. See `scripts/shell-worker.test.mjs`.

## The LCP image

A post page preloads its first image at the exact URL the media card requests
(`<link rel="preload" as="image" fetchpriority="high" data-mention-lcp>`), and
that card loads it eagerly at high priority (`main:packages/frontend/lib/lcpImage.ts`) instead of
expo-image's default `loading="lazy"`. Every image without author alt text is
labelled "Image".

## Profile structured data

A public profile's JSON-LD is a `ProfilePage` whose `mainEntity` is a `Person`
or an `Organization` (`schemaOrgProfileType` in `@mention/shared-types/seo`,
read by the server and the app). `Organization` is a brand: a `project` Oxy
verified, one of Oxy's brand handles (`BRAND_HANDLES`), or a local
`organization` account; any other unverified `project` is somebody's own account,
a `Person`. Local channels, bots and communities are `Organization` too —
schema.org has no type for them, and Google reads a profile's entity only as one
of the two. An account from another server is a `Person` whatever kind Oxy holds:
a bridge declares everyone it mirrors a bot. A
post's author uses the same mapping. The entity carries name, `@handle`, bio,
avatar, its URL, `sameAs` for its public links, followers as
`interactionStatistic` and posts written and accounts followed as
`agentInteractionStatistic`.

A federated profile is an Oxy account Mention minted when it first resolved the
actor, so its Oxy `createdAt` is a discovery date and its Oxy follow graph holds
only the follows made through Mention. Its `dateCreated` and counts come from the
origin (the cached actor row, `remoteProfileStats`), are omitted when the origin
did not report them, and its `sameAs` names the origin actor. Never emit
Mention's own figures for a remote account.

A profile without a bio still gets a generated description; the JSON-LD
`description` stays the person's own words only.

## Post structured data

A post page's title is the author then the opening of the post, cut at a word
(`Nate on Mention: "Mention federates with…"`); a post with no words falls back
to the author and gets a generated description. Its JSON-LD is a
`SocialMediaPosting` read by `text` (not `articleBody`), with its `headline`
(the first 110 characters), its dates, language, images (a video's poster
among them), videos as `VideoObject` (poster as thumbnail; described by
its alt text, else the post, else who posted it), the author as a `Person` (a
channel's as an `Organization`) linked to their canonical profile, likes and
boosts and replies as `interactionStatistic` (`LikeAction`, `ShareAction`,
`CommentAction`) and `commentCount`: the number of replies a search engine may
see, read on every request and never from the cached card. An indexed post also
lists its first 10 of them, in thread order (oldest first), as `comment`s — each
a `Comment` with its permalink, author (`Person`, linked to their profile),
`datePublished` (ISO 8601), `text` and, above zero and unless its author hid
them, its likes and boosts as `interactionStatistic`, printed on its row too.
The list is the post's direct replies, so `comment`s do not nest: an answer to a
reply is a `comment` on that reply's own page. A reply is eligible by the post page's own
indexing rule: the sitemaps' row rule (`indexablePost`: public and published, no
content warning, an author who has not opted out of search engines, and for a
federated author an origin that allows indexing, which many Mastodon accounts do
not) and `postMayBeIndexed` (not sensitive or adult, the author public and
indexable). A reply that fails it is neither listed nor counted, and a reply with
no words, no author to name or no date is not shown. The same list is the first
frame's `Replies` section, inside the prerender container, and its counts row
prints the same number, so the JSON-LD says what a crawler without JavaScript
reads (`postPageReplies.ts`). A post with no eligible reply has no `comment` and a
`commentCount` and `CommentAction` of 0; a comment is never made
up. Reading the replies is fail-open, and the card's own count never stands in
for them: a reply whose author Oxy cannot be asked about is left out alone, a
page listing fewer than 10 then counts only what it lists, and one that can list
none states no reply count at all (not 0). Such a page is cached for a minute.
An author who fails to resolve for one request makes it a 503, not
an hour-cached "Unknown user" card with no profile to link. `og:image` is always an image — a video's poster, never its
file. Every card is `summary_large_image`; a page with no image of its own
(a gated post included) shares the brand image.

The post page's `<h1>` is the focused post's author (with their profile link
inside it); the screen's "Post" label is an `<h2>`.

A boost's page repeats someone else's post, so it is `noindex,follow` and is
not in the sitemap; the original is the URL to index.

## The homepage in each language

Mention's homepage is served in English at `/`, in Spanish at `/?hl=es` and in
Catalan at `/?hl=ca` (`HOME_PAGE_VARIANTS`, `@mention/shared-types/seo`: the
title, description and `<h1>` of each). Each is its own canonical page with its
`<html lang>`, names all three and `x-default` (English) with `hreflang`, and is
in the static sitemap. Any other `hl` is the English page. The section and footer
under the heading are `HOME_PAGE_COPY` (the same module); that copy never says
"open source", "ad-free" or "no ads".

The document's gate style hides the server's HTML from every browser that runs scripts,
so a reader's first paint is the app's own: a signed-out reader sees the normal
Home (the For You feed and the sign-in sheet), never this copy. The app draws none
of it and does not touch the hidden frame; it is read from the raw response by
crawlers and readers without scripts (the shell's `<noscript>` shows it).

The app's Home claims no head of its own, so the server's stays for the language of
the address (a screen's title shows over the server's, and the app cannot read
`?hl=` there). Another deployment's homepage is one English page.

## The interface language of any page

`?hl=` names the language the reader asked the page's interface for, on any page, not only the homepage: `/@oxy?hl=ca`, `/explore?hl=es`
(`requestedInterfaceLanguage`, the same variants as the homepage's). It travels in the document origin's answer as `interfaceLang`, apart
from `lang`, which stays the language the page's content is written in (a Spanish post's page is `lang="es"` with or without it): Bloom's
Worker marks it `data-bloom-ui-lang`, the page starts in that language, and the app's `Browser.interfaceLanguage` reads it. It names only an
explicit choice: a page asked for with no `?hl` carries none, so a content's language never changes the interface of a reader who did not
ask. The page's canonical, robots and `hreflang` are unchanged, so a localized copy of a profile or a post is not a page of its own.

## Titles

No page but the homepage is titled by the brand alone. A route of the app the
shell has no page for is answered with its document head
(`packages/backend/src/middleware/apexFrontendProxy.ts`, `{ "document": "app", "head" }`): `<Route> - Mention`
(`appRouteLabel`), else `Page not found - Mention`.

## Site identity and hashtags

The homepage carries one JSON-LD `@graph` (`siteStructuredData`,
`@mention/shared-types/seo`, in the server HTML only): Oxy's `Organization`,
Mention's `Organization`/`Brand` (`parentOrganization` Oxy, logo, `sameAs`),
`WebSite` (name, `alternateName`, `inLanguage`, `SearchAction`), a free
`WebApplication` and the Android `MobileApplication` — what Google reads for the
site name and logo beside every result. A deployment's `branding.logoUrl`
replaces the default logo; another deployment names only itself and its web app.
There is no App Store entry until an iOS listing is live, and no rating, so
Google's software-app rich result does not apply.

`sameAs` is `MENTION_OFFICIAL_PROFILE_URLS`: the pages Mention itself runs
(GitHub, X, Google Play) and its page on oxy.so. No LinkedIn or App Store page:
the "Mention" ones there belong to others.

`/hashtag/<tag>` (apex only) is served with the tag normalized the way posts
store it (`normalizeHashtag`), so every spelling has one canonical URL; it is
indexed only while a listable post carries the tag. Whether the hashtag sitemap lists it is
a separate, narrower rule ([below](#discovery-and-operations)): a page the sitemap
leaves out is still served and keeps its robots.

## Breadcrumbs and search

Every indexed page's JSON-LD carries its `BreadcrumbList` — the site, then the
author for a post, then the page — on the page's own entity
(`ProfilePage.breadcrumb`, `CollectionPage.breadcrumb`, a post's
`mainEntityOfPage.breadcrumb`), so the one document the app adopts after it
loads keeps it. The homepage's `WebSite` names the search page as a
`SearchAction` (`/search?q=`). Google retired the sitelinks search box in
November 2024, so that draws nothing in its results; it is schema.org's own
statement of how the site is searched. `structuredDataRules.test.ts` checks
every document against Google's required properties, offline.

## Interstitials

Mention shows no interstitial over public pages. Anonymous visitors get the
sign-in banner instead, because Google indexes the page underneath and ranks
down pages an interstitial hides.

## URLs

A handle's `@` stays literal in every URL Mention writes —
`/@user@instance`, never `/@user%40instance`. It is a legal path character,
and it is the URL the app routes and people share; a percent-encoded canonical
is a second URL for the same page. `canonicalProfilePath` is the one place a
profile URL is spelled, for the canonical, the sitemap and the channel redirect.
`handlePathSegment` (`@mention/shared-types/handle`) writes the segment for every
server surface (the first frame, JSON-LD, sitemaps), and the app's links and share
permalinks use the matching profile route family (`packages/frontend/components/Profile/profileRoute.ts`).
Never encode a handle with `encodeURIComponent` or `percentEncoded` alone: both turn
the `@` into `%40` (starter pack pages did until 2026-12-13).

Every other spelling of a page is answered by ONE permanent redirect to the
canonical one (`canonicalRequestUrl`, before any page route; apex hosts, GET and
HEAD, never an ActivityPub request, `/ap/`, `/.well-known/`, `/nodeinfo`, `/xrpc`
or `/media`). It decodes `%40` to `@` (in a profile path only, and no other
escape), drops a trailing slash
(not the root's), lowercases the handle of a profile path, local or
`user@domain` (every username is lowercase; what follows the handle is left as
written), puts a hashtag in its `normalizeHashtag` form, and drops click-tracking
parameters and a watch page's `mediaIndex`; other parameters stay, in order. No
old spelling of a name is stored: the rule is the lowercase one, for any handle.
Canonicals, `og:url`, JSON-LD and sitemap entries are written lowercase. `/notifications` is no page (a real `404`; the app's
notifications are at `/activity`), and no rule sends it anywhere. All of them combine
into a single hop, and the target is a fixed point, so there is no chain and no
loop.

## The old domain

`mention.earth` is an alias of the web app, not a second copy of it
(`config.web.hosts`: the canonical origin first, then each alias; a `www.` twin of
any of them is an alias too). The Cloudflare redirect rule on that zone
(`mention_earth_to_org`, a dashboard setting that is not in any repository) sends
human page views to `mention.org` but exempts every request that asks for
ActivityPub, so that a fediverse server reaches the actor. Such a request for a
page with no ActivityPub form (the homepage, a remote profile such as
`/@nymag.com@bsky.social`, `/hashtag/ccc`) negotiated down to `text/html` and was
served the app from the old host, an indexable duplicate. The service therefore
answers the rule itself (`packages/backend/src/services/webshell/aliasHostRedirect.ts`, ahead of every
page route, and again in `packages/backend/src/middleware/apexFrontendProxy.ts` for any HTML the app shell would
relay): a GET or HEAD for a page at an alias host is ONE `301` to
`config.web.origin` at the canonical spelling of `canonicalRequestUrl` (`%40` in a
profile path, the handle in lowercase, no trailing slash, the query kept, tracking
parameters dropped), so the target is already where `mention.org` would have sent
it. The response carries `Vary: Accept`, since another `Accept` at the same address
is answered with ActivityPub.

Left as they are: `/ap/*`, `/.well-known/*`, `/nodeinfo`, `/xrpc`, `/media`,
`/assets`, `/_expo` and `/oembed` (`NOT_A_PAGE`); any path whose last segment has a
file extension (`/robots.txt`, a sitemap, an image, `/trust.php`), except a profile
path, whose handle ends in a domain; a non-GET; and an ActivityPub request for the
two addresses that answer it, a local profile (`/@user`, a redirect to the actor) and
a post (`/p/<id>`, a redirect to its object). Bluesky handles
(`<label>.mention.earth`) and the API hosts are not web hosts and never reach it.

## Crawlable links

A search engine follows `<a href>`, never press handlers. Every in-app
destination a reader can click — a post's time, an author's name, a "Reposted
by" row, a mention or hashtag in text — is an expo-router `Link`, which renders
an anchor on web and still navigates in-app on a plain click. Use `asChild`
with a `Text` child: a `Touchable`/`Pressable` child replaces the link's web
click handler with its own, so the browser does a full page load. A link
inside a pressable row stops the press from reaching the row.

A profile link read out of plain text — a typed `@user@instance`, a pasted
profile URL — names an account nobody has checked exists, so it is
`rel="nofollow"` (`LinkifyEntity.unverified`); each one naming nobody was a
404 in Search Console. A hydrated mention is a resolved account and is
followed.

The profile's display name is the page's `<h1>` (`UserName asHeading`).

## Verification

Use a production web export and the real backend renderer. Verify that the
app's own body is unchanged (the first frame is a sibling layer ahead of
`#root`), that `#root` is never hidden, that the frame matches the app's screen
at the handover (a filmstrip at 4x CPU shows the same layout before and after),
and that it is gone once the route is ready.
Assert a single title/canonical/robots/description after readiness, no transient
home pathname on deep-link loads, and removal of stale metadata after navigation,
and that a profile renders one `<h1>` and anchors to its posts
(`main:packages/e2e/tests/seo-handoff.spec.ts`).

## Eligibility

A public page of a remote account (the fediverse, Bluesky or a bridged
network) is treated like a local one: `index,follow`, a self-canonical on the
web origin (never the origin server's page). The server HTML links the original
visibly. The sitemaps list Mention's own pages and one bounded shard of the remote
pages that carry the most search value ([below](#discovery-and-operations)); its
hashtags do count towards Mention's hashtag pages. It is
`noindex`, and counts towards nothing, only when:

- the post is sensitive or adult ([below](#sensitive-and-adult-content)), is
  [thin](#thin-remote-pages), is a boost, or is not public and published;
- one of the account's actor rows keeps it out of search engines
  (`federatedSearchOptOutSql`): not `discoverable`, `indexable: false`, hidden
  from signed-out readers (Bluesky's `!no-unauthenticated`, which also makes
  the page unavailable signed out), or an ActivityPub actor Mention has not read
  since it records `indexable` (`INDEXABLE_RECORDED_SINCE`, until its next
  refresh);
- Mention holds no actor row for it;
- a profile sub-tab (`/@user@server/media`): only the profile root is indexed. A
  sub-tab is `noindex,follow` WITHOUT a canonical (it is a page of its own, not a
  copy of the root), and `robots.txt` disallows every screen of a profile
  (`PROFILE_SUBPATHS`, `@mention/shared-types/profileUrls`). A segment after the
  handle that is none of them (`/@user@server/zzz`) is a real `404`.

**The default for an unknown `indexable`**: an actor that was read, states no
`indexable` and is `discoverable` is indexable. An actor never read since the
column exists is not. `discoverable` is false only when the actor said so.
This is wider than Mastodon's own rule (absence means "not searchable") by the
owner's decision of 2026-12-04.

ActivityPub's "unlisted" (public in `cc`) is stored as `public`, so it cannot be
told apart here.

- Profiles must resolve through Oxy's public profile endpoint and have public
  Mention profile visibility.
- A post page asks whether Oxy serves each author's public profile through a
  short cache (`packages/backend/src/services/accounts/oxyAuthorVisibilityCache.ts`): a public answer for 60 s,
  a hidden one for 5 min, a failure never (the page is a 503). Oxy's
  user-invalidation broadcast and an erasure evict it at once, so an archived or
  restricted author leaves crawled pages promptly; the TTLs only bound a lost
  message. Asked fresh on every page view, crawler volume was Oxy volume.
- An account can opt out of search engines (Settings → Privacy → "Show in
  search engines", `privacy.searchEngineIndexing`). Its profile and posts stay
  public to people — the pages render and unfurl as before — but are served
  `noindex,follow` and are left out of the sitemap. A boost of an opted-out
  author's post is `noindex` too: its words are theirs.
- An account whose [Ethos](./moderation-crowdsource.md#ethos) is below zero is kept
  out of search engines the same way, with `X-Robots-Tag: noindex` on its profile
  and post pages (`/@user`, `/p/<id>`, and `/watch/<id>` and `/clips/<id>` for its
  videos) beside the `noindex,follow` meta, and nothing of it in a sitemap (the
  profile sitemap's author set also lists its posts, videos, starter packs and
  hashtag counts) or in the post lists a page links. The pages still render for
  people. It reverts by itself: nothing is stored per account, the number is read
  again every five minutes (`services/accounts/ethosStanding.ts`; the pages
  themselves may stay cached at the edge for up to an hour, `ENTITY_PREVIEW_CACHE`),
  and the sitemaps are rebuilt every six hours. The switch is CrowdSource's own
  (the `active` field of its `ethos_settings` record, [gates](https://github.com/OxyHQ/CrowdSource/blob/main/docs/ethos/gates.md)),
  not one of Mention's: while scoring is off its balance read answers `503`, nobody
  has a verdict, and every page and sitemap is as if this did not exist. A read that
  fails for any reason (a refusal, a limit, an outage, a slow answer) is no verdict
  either: the account stays indexable, and all reads pause for five minutes. Links
  in anyone's words and bio are already `rel="nofollow ugc noopener"` in the server
  HTML (`richText`, the profile's link chips), whatever the author's Ethos.
- Mention's internal test accounts, `@test` and `@test123`, are kept out of search engines
  too (`services/webshell/internalAccounts.ts`). Oxy has no attribute that marks an
  account as internal, so the two confirmed handles are a constant in code, compared
  case-insensitively against the handle Oxy answers with (a federated handle carries its
  host, `test@example.social`, and never matches; `@test1234` is an ordinary account).
  Their profile and post pages (and the watch and clips pages of their videos) answer
  `200`, so a search engine can read the `noindex,follow` they carry in the meta robots
  and in `X-Robots-Tag: noindex, follow`. The sitemaps list nothing of them (the profile
  sitemap's author set also decides their posts, videos, starter packs and hashtag
  counts) and IndexNow is never told of their profiles, their posts or a post's removal.
  Nothing is written to the accounts or their rows: delete or rename one and the next
  request reads the new handle. To add one, extend `INTERNAL_TEST_HANDLES`.
- A federated account has no Mention settings; its choices at its origin feed
  the same policy (`mentionProfileSeoPolicy` and `originAllowsIndexing` for the
  page, `indexablePost` and `readRemoteAuthorPage` for the hashtag count), read from
  its `federated_actors` rows. Any one row opting out is enough.
- Posts must be published, public, safe for discovery, and authored by a public
  profile.
- Sensitive and adult posts may still produce privacy-safe link previews, but are
  marked `noindex,nofollow` and never expose their body or image in the initial
  HTML.
- Missing public entities return `404`; dependency outages return `503` with
  `Retry-After`, preventing soft-404 indexing.

## Sensitive and adult content

One module answers what content keeps a page out of search engines,
`packages/backend/src/services/webshell/indexability.ts`, read by the page head,
the first frame and every sitemap builder. The words it matches are in
`services/moderation/contentClassification/adultLexicon.ts` (NSFW, 18+, porn,
OnlyFans, explicit terms; whole words in text, whole tags or unambiguous parts in
hashtags). It is wider than the feeds' hashtag blocklist and changes no feed.

In a hashtag or handle, letters that also occur across ordinary words ("porn",
"bdsm", "nsfw", "erotic") count only where a word begins or ends beside what
adult content puts there: `#unixporn`, `#BDSMovement` and `#becaspornuestrofuturo`
are not adult. In text, a refused term ("no NSFW", "anti-porn") is not one. Check
a change to the lexicon against the live sitemaps' hashtags and handles, not only
invented words.

| Page                       | Out when                                                                                                                 |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| Post                       | any sensitivity flag, a content warning, its text, titles, alt text or hashtags match, or its author is an adult account |
| Hashtag                    | the tag matches, or at least 30% of its newest 20 posts are adult posts                                                  |
| Profile (an adult account) | its name, bio, links or handle match, or at least 30% (and at least 3) of its newest 20 posts are adult posts            |

Such a page is `noindex,nofollow`, carries no JSON-LD, no first frame and none of
the account's words or pictures, and is not in a sitemap. A reply or a listed
post that is adult is left off every other page.

An adult account's posts are adult posts: served like one, and not in a post
sitemap. The sitemap build decides each account once and filters by that set
(a remote post's hashtags are held until the walk has sampled its author). A post page
reads `storedAccount` (`recentPostSample.ts`, held ten minutes) and the Oxy
profile it already asks for, so a newly adult account leaves within that time. A
hashtag's own share counts what each post says, not who wrote it, while its page
and `/explore` never list an adult account's posts.

Mention stores no account-level "sensitive" mark for a remote actor, and no
display name (Oxy holds it): an account is judged by its handle, preferred
username, bio and profile fields, and by what it posts. A page reads the display
name too; a sitemap cannot, so an account that is adult by its name alone is
`noindex` on its pages and may still be listed.

A change to these rules bumps `SITEMAP_POLICY` (`seoSitemap.ts`), which makes the
next scheduled run rebuild every sitemap, hashtags included.

## Thin remote pages

Another server's page is `noindex,follow` when it says too little
(`indexability.ts`); Mention's own pages never are.

- **Post:** no media (any attachment, with or without alt text), nobody replied,
  and its words (the longest rendition and its title) do not reach 12. Links do
  not count; two characters of a script written without spaces count as a word.
  Replies are counted by every record of them (`replyCount`): Mention's own
  counter and the total the origin reported (`post_origin_engagement.replies`),
  the larger. The page and the lists count them the same way, so a thread
  answered on its own server is never thin here.
- **Profile:** no bio and fewer than three stored posts. A bio is Oxy's or the
  actor's own summary.

A list on a page (a hashtag's, an account's, a post's replies) links a thin post
`rel="nofollow"`, so a crawler is never sent to a page that is `noindex`.

A hashtag's or an account's list still shows short posts, and a hashtag still
counts them; `/explore` links only indexed pages.

## App routes, soft 404s and crawl budget

Every apex path the web shell does not render itself is answered with the
app's `index.html`. `appRoutePolicy` (in the apex proxy) says what it is: a path
whose first segment no app route starts with is a real `404` (the body is still
the app, which shows its not-found screen). Every other app route is `noindex`
(`X-Robots-Tag`) unless the web shell renders it with its own content: `/`,
`/explore`, `/p/<id>` and `/hashtag/<tag>` (the retired `/c/<handle>` and `/c/<handle>/about` are 404s, with no redirect). A route is `noindex`
until someone gives it a first frame. `/watch/<id>` and `/clips/<id>` are a
post's video pages (`services/webshell/videoPage.ts`): the title is the video's
("<words> — <author> on Mention"), the description the post's text, with
`og:type=video.other`, `og:video`, the poster as `og:image`, a
`twitter:card=player` whose `twitter:player` is the player `/embed/<id>`, the
oEmbed discovery link and a `VideoObject` (duration, `embedUrl`, views and
likes). They follow the post page's verdict (`postMayBeIndexed`, thin,
visibility; never a boost): indexed, both name the video's canonical page,
where a tap opens it (`canonicalVideoKind`): `/watch/<id>` for a post with a
video that is not tall (the watch page plays its first such video, so that is
the video described), `/clips/<id>` for a post whose videos are all tall (its
first tall one). Not indexed, `noindex,follow` with no canonical. A boost has
no video page of its own: its video pages are `noindex`, its player linking the
post page. The video sitemap lists each video at its canonical page. A video behind a content warning shows
nothing of it (`noindex,nofollow`, the brand card). Never `noindex` with a
canonical elsewhere. Bare `/watch` is `noindex`.

`/embed/<id>` is the player alone (the video, its poster, "Watch on Mention" and
the amount of a Boost funding the post), no script, `noindex`, and the one page anyone may frame: its CSP is its own,
with `frame-ancestors *`, and it drops `X-Frame-Options`. `GET
/oembed?url=<watch, clips, embed or post URL>&format=json` (web and API hosts)
answers a `video` oEmbed document whose `html` frames it, sized to
`maxwidth`/`maxheight`; 404 for no video, 401 for one that may not be shown,
501 for another format. Signed-in tools, forms and a
post's lists of reposts or quotes are `noindex` by the same rule. The route list is checked against
`packages/frontend/app` by `appRoutePolicy.test.ts`: a new top-level route must
be added there, or its page answers 404.

`robots.txt` disallows the unbounded URL spaces: search results, a post's
reposts, quotes, boosts and corrections, every screen of a profile (its tabs,
followers, following and suggestion lists), and the signed-in tools. It names no search engine: Google,
Bing (and so DuckDuckGo, Yahoo and Ecosia), Yandex, Naver, Seznam, Qwant, Brave
and Applebot all read the `*` group. On the API hosts the SEO tools (AhrefsBot)
are blocked entirely. A page request with click-tracking parameters (`utm_*`,
`fbclid`, `gclid`, …) is sent with one `301` to the same URL without them,
other parameters kept (see URLs).

## Discovery and operations

`robots.txt` is self-contained: the `*` group states the content signal
(`search=yes,ai-train=no,use=reference`) and the unbounded paths, and the
AI-training crawlers and Awario's bots
(`BLOCKED_CRAWLERS`) are blocked. `Google-Extended` is the exception: it has
a group of its own with `Allow: /`. Every search engine, Baidu's and Huawei's
Petal Search included, reads `*`. Agents that fetch a page
because a person asked (ChatGPT-User, Claude-User, Perplexity-User and the
like) and AI search crawlers (OAI-SearchBot, PerplexityBot, Claude-SearchBot)
have no group, so they read `*`. Cloudflare's managed `robots.txt` is off: on,
it prepends a second `User-agent: *` group. `/llms.txt` and `/llms-full.txt`
describe the site (`services/webshell/llmsTxt.ts`), and any other `*.txt` or `*.xml` path that
names no file is a plain `404`.

`/robots.txt` advertises `/sitemap.xml`, an index of:

- `sitemaps/static.xml`: `/` and `/explore`;
- `profiles-00-*`: Mention's own accounts with at least one eligible post;
- `communities-*`: empty since the `/c/<handle>` family was retired (channels are
  listed with the profiles at `/@<handle>`), so its old shards answer gone;
- `posts-00-<month>-*`: Mention's own indexable posts, with their images
  (`image:image`), named by the UTC month each was published (`created_at`,
  `postPeriod`);
- `starter-packs-*`: Mention's own starter packs that name at least three
  accounts and whose owner is a listable local author (`starterPackPage.ts`);
- `hashtags-*`: `/hashtag/<tag>` carried by at least five eligible posts published in the
  last 180 days from at least three different accounts (listable accounts, posts that are not
  adult), and always the core topics `fediverse`, `activitypub`, `bluesky` and `mastodon`
  (`SITEMAP_CORE_HASHTAGS`) while a listable post carries them and they are not adult. The
  hashtags the homepage and Explore link are ranked over the listed ones, so every one is
  in it. A hashtag the sitemap leaves out is still served, with the robots it had
  (`index,follow` while a listable post carries it): this is a discovery rule, not an
  indexing one, and remote profiles are not `noindex`. Its child sitemaps shrink, and a
  page the catalog no longer lists answers `410 Gone`, as below.
- `remote-00-0.xml`: the bounded remote shard ([below](#the-remote-shard)).
- `videos.xml`: Mention's own videos (the newest 40,000), by their watch pages,
  with Google's video extension (title, description, poster, file, player,
  duration, publication date); only when the build listed one.

Mention's own pages fill every child but one. A remote account is one with a
`federated_actors` row, whatever its handle looks like: the profile and post
queries exclude its posts (and a post with a federation origin) before Oxy is asked
who the authors are. Its pages stay indexable and are reached by links. Until
2026-12-13 the index listed them all (`profiles-01-*`, `posts-01-<day>-*`,
millions of URLs); those names are `410 Gone`, and only the shard below lists any.

### The remote shard

`remote-00-0.xml` lists at most 6,000 URLs (`REMOTE_SITEMAP_URL_CAP`): up to 2,000
remote profiles and their best posts, built offline with the other sitemaps
(`buildRemoteSitemaps`, every six hours) and never by a request. It lists what
carries the most search value and nothing else:

- **Who.** The remote accounts with the most followers at their origin (the count
  the origin reports), at least 25, that have at least three indexable posts here.
  A profile brings its three most engaged posts (likes, boosts and replies, then
  the newest), in the accounts' order, until the cap is reached.
- **Every check a remote page's robots read.** The actor opt-outs
  (`federatedSearchOptOutExists`: `indexable: false`, not `discoverable`, hidden
  from signed-out readers, an actor not read since it records `indexable`),
  suspended actors, a private profile or an opt-out from search engines in Mention's
  settings, Oxy's public gate (an archived or restricted account is not returned),
  adult accounts (what the account or its origin says, or what it posted lately),
  thin profiles (no bio and fewer than three posts), an Ethos below zero (zero or
  more is listed; read in one batch, and no verdict is "not negative"), and for a post:
  public and published, not a boost, no content warning, not sensitive or adult, not
  thin (`isThinRemotePost`, counting the replies its origin reported), and no
  `geo_restrict` directive. A post is listed only with its author.
- **URLs** are the canonical ones (`/@user@host` with a literal `@` and the handle
  in lowercase, `/p/<id>`), each with the time its page last changed: a profile's is
  its newest indexable post's, a post's its creation or last edit, never an
  `updated_at` a like or a refresh moves.
- **The offline seed list.** `bun packages/backend/dist/src/scripts/buildSitemaps.js
--remote-seed=<file>` takes one remote handle (`@user@host`), profile or post URL
  (the URLs Search Console still lists from `mention.earth` will do, encoded or not)
  or post id per line, remembers the list in the sitemap cache for every later build
  (a new file replaces it) and builds at once. A seed only names a candidate and
  takes a place before the ranked ones: it is put through every check above, and
  the same cap, and a seed that fails one is left out. The follower and post floors
  are the only thing a seed skips. A post named brings its author's profile with it.
  No environment variable, secret or flag is involved.

A page holds at most 40,000 URLs, below the protocol's 50,000, and one month's
posts: a month's pages are numbered from 0, and change only when one of its own
posts does, never by a shift of every later page. A post's `lastmod` is when its
page changed — its creation, or its last edit — never `updated_at`, which every
like moves; hashtags state a date only. Profile entries are derived from authors
of eligible local posts, then resolved in bounded batches through Oxy's public
bulk-profile gate, which excludes archived and restricted accounts, so an account
that has never posted publicly is not listed.

An internal test account (`internalAccounts.ts`) is left out of every kind above, its
posts and videos included, by leaving it out of the profile sitemap's author set.

Mention's own pages are rebuilt every six hours. A change to what may be listed bumps
`SITEMAP_POLICY` (`seoSitemap.ts`), which makes the next scheduled run rebuild every
child sitemap, hashtags included, while the catalog built under the earlier policy keeps
serving until then. The hashtags need a walk of
every post (measured 2026-12-04: ~15M rows) and are counted once a day, in short
keyset statements with no transaction held between them.

Sitemaps are built off the request path and off every serving task,
by a scheduled one-shot ECS task (`packages/backend/src/scripts/buildSitemaps.ts`, launched hourly
from the live task definition by oxy-infra `app-mention-sitemaps.tf`) whenever
the cached catalog is due. Requests only read that cache. A shard the catalog does
not list (an earlier build's bucket or page, or a numeric name) is `410 Gone`
with an empty `urlset`: crawlers keep child sitemap URLs after the index
changes, and a 404 reads as possibly temporary and is retried, while a 410 says
the URL is retired. It is not a `301` to the index, because a child sitemap URL
that answers an index nests one index in another, which the protocol does not
allow, and HTML there (the application shell) is reported as a malformed
sitemap. An empty cache (a fresh deployment, a flushed Redis) is `503`
with `Retry-After` until the first build lands. Building each shard on demand
cost a full read of the eligible posts per shard (~30 s for a profile shard) and
a crawler walking the index made that ~70% of Mention's database load (#1160).
Responses carry `Last-Modified` (the build time) and an ETag, so a revalidating
crawler gets a `304`, and may be cached for an hour (six at the CDN).

The local post read writes to Redis only after its transaction ends, so its
connection and snapshot are never held across Redis I/O.

IndexNow (`services/webshell/indexNow.ts`) tells Bing, Yandex, Naver, Seznam
and the other IndexNow engines what changed among Mention's own pages, through
`https://api.indexnow.org/indexnow`. Every producer adds to one Redis set
(`seo:indexnow:v2:pending`):

- a local public post published or edited, and its author's profile;
- the page of a deleted local post (including account and channel erasure),
  and the profile page of an erased local account (an internal test account's
  removal is not sent either; when Oxy cannot say whose a removed post was, none is);
- a local profile that Oxy's change events or Mention's profile settings name;
- the static pages that are new or changed, from the sitemap build (bump
  `STATIC_PAGES_REVISION` in `seoSitemap.ts` when a static page's copy changes).

The scheduler leader (`indexNowJob.ts`) sends the set at most once every five
minutes, up to 10,000 URLs a POST. A `post:` or `profile:` entry becomes a URL
only then, by the rules the sitemaps list by, so remote, private, opted-out and
adult pages, and the internal test accounts' (`internalAccounts.ts`), are never
submitted. A network failure, 429 or 5xx puts the entries back for the next window; each submission logs the response status
(`[IndexNow] submitted`). Production only. The key is public by design: it is a
constant in `indexNow.ts`, served at `https://mention.org/<key>.txt`.

Submit only the root sitemap in Google Search Console and Bing Webmaster Tools
and monitor Page Indexing, ProfilePage markup, crawl failures, and sitemap URL
counts. Any shard URL not in the index (numeric, 64-bucket, or a dropped page)
returns XML with `410 Gone`, never the HTML application shell. Search Console's
"discovered URLs" for a sitemap index is the sum of what it last read from each
child, so a child it has not re-read keeps its old count: the 43,707 it showed
on 2026-12-04 was one 40,000-URL profile page read while remote profiles were
listed (before #2317) plus the 3,707 posts of the post page.

The production smoke test is `https://mention.org/@nate`: it must return a
`200`, a self-canonical URL, `index,follow` and valid `ProfilePage` JSON-LD to
both a normal browser user agent and Googlebot. A federated profile returns a
`200`, a self-canonical URL and `ProfilePage` JSON-LD, with `index,follow` when
its actor allows search engines and `noindex,follow` when it does not. Visible
identity text comes from the application after it loads.
