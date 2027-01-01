# Mention Watch's film catalog

Platform films, with Oxy as their editor, shown by Mention Watch. Each has one official page,
`https://mention.org/watch/<id>`, and a rights record of its own.

**A film's address is its id.** `<id>` is the film's post id (a UUID v7, `post_films.post_id`), which the API
already calls `id`: the seed (`seedCatalogFilms.ts`) looks a film up by its slug and, when it exists, updates
it in place, so a reseed never mints a new one. The slug (`post_films.slug`) names the film for people and
for older links: every address under `/watch/<slug>` (the page, `/share.jpg`, `/subtitles/<lang>.vtt`, any
other path, its query kept) answers `301` to the same one under `/watch/<id>`, a slug with no published
film still answers `404`, and `GET /watch/films/<slug>` keeps answering for apps that ask for it. The seed
finds a film by its slug, so a slug changed in the definitions would write a second film with a new id:
change `post_films.slug` in the database first, and the id (and every link to it) stays. A slug has a
letter past `f` and an id never does (`isFilmSlug`, `isFilmId`), so one string names at most one film.

## What a catalog film is

A catalog film is a **post of the official account** (`OFFICIAL_CATALOG_ACCOUNT` in
`packages/backend/src/services/watch/catalogPost.ts`, `@mention`; a constant in code, not
configuration) with:

- `type = 'film'` and `visibility = 'catalog'`;
- its files as its media, in `@mention`'s Oxy Files: the feature, a 2:3 poster and a 16:9 backdrop
  (frames of the film), a short muted preview, and optionally a title logo Mention made. They are
  referenced, transcoded (Oxy's HLS ladder, stamped by the media-metadata job) and withheld exactly as
  any video post's media;
- a **film block**, one `post_films` row (`packages/backend/src/db/schema/films.ts`): the slug, kind
  (`movie` | `short`), title, synopsis per language (one for every language of the app, i.e. every file in `packages/frontend/locales`; a test holds it), year, runtime,
  director, genres, which media file plays which role, the license (name, URL), the attribution shown
  beside the player, the rights record (the original file's address, the licensor, the license, notes),
  `allowed_countries` (null: worldwide), `federate` (always false: a CHECK holds it), `catalog_status`
  (`draft` | `published`) and `featured_rank` (the hero's order).

A film a person or a studio posts from their own account is an ordinary `video` post, with its author
and the normal reporting; it has no film block.

## Where a catalog film is, and is not

- **Never listed as a post.** Every feed, profile, search, sitemap of posts and collection filters
  visibility with an allowlist (`public`, or `public` + `followers_only`), so `catalog` is never listed;
  `@mention`'s post counts count public posts only. The reads of an account's OWN posts, which admit
  every visibility (its statistics, `ownedPostsCreatedBetween`, and its activity, `ownedPosts`), leave
  the films out with `notCatalogPostSql`.
- **Acted on as any post once published.** Through the post API (`GET /posts/:id`, like, repost,
  quote, reply, save, their counts) a film whose post and block are both published is read as a
  public post by every reader its countries and age rating allow (`readableCatalogFilmIds`, asked by
  the read gate in `postHydration/readability.ts` and `canRequestReadPost`); a repost or quote of it
  is a public post like any other, and a reply under it keeps its author's audience. A draft, and a
  film the reader may not be shown, is its owner's alone. `GET /watch/films/:id` carries the post's
  counts as `engagement`, and the page states them (`interactionStatistic` and its first frame).
- **Never federated.** `isCatalogPost` refuses it in `filterFederatablePosts` (outbox, featured, note
  dereference, community relay), in `authorizeFederationDelivery` (every queued activity, at send time),
  in `ConnectorRegistry.deliverToEnabledConnectors` and in `FollowService.federationTargetOf` (nothing
  federated may name it as `inReplyTo` or a quote).
- **Its post's address is its page.** A published film's `/watch/<id>` is its page; its `/p/<id>`,
  `/clips/<id>` and `/@handle/posts/<id>` answer `301` to it. A draft's answers `404`, as no post at all.

## Reading it

|                                 |                                                                                                                                                                                                                                                               |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /watch/films?lang=es`      | The browse page: `featured` (the hero, the first featured film the reader may watch), `rows` (a row per kind, then per genre) and `sections` (Films, Documentaries, Series, Kids: `WATCH_CATALOG_CATEGORIES`, a series once by its first episode).            |
| `GET /watch/films/:id?lang=es`  | A film's page, by its id (or its slug, for older links and apps). `404` when there is none (or it is a draft, or not rated for a signed-in minor's age); `451` `{ error: 'unavailable_in_country', slug, title }` where the reader's country may not show it. |
| `GET /search/films?q=…&lang=es` | `{ films }`: the titles the reader may be shown (country and age; no episodes) where every word typed begins a word of the title, director, kind, genres or a synopsis in any language; title matches first, at most 30.                                      |

All three are public with optional auth, `Cache-Control: private, max-age=60`, `Vary: CF-IPCountry, Authorization`.

**Sections.** A title is in Series when it is an episode, else in Documentaries when its genres name
`documentary`, else in Films; it is also in Kids when it is rated 8 or under (`filmCategories`).

**Age ratings and minors.** `post_films.age_rating` is the minimum age a title is rated for, in whole
years (`0`: all ages; `post_films_age_rating_check`), or null (not rated). A signed-in reader's Oxy
age band (oxy ADR 0067, `utils/ageBand.ts`) decides what they are shown (`filmRatingAllowed`): an
`under13` reader titles rated 12 or under, a `teen` titles rated 17 or under, never an unrated one;
everyone else (adults, signed out, no date of birth) every title, one with graphic content behind its
cover. A title a reader may not be shown is absent everywhere for them: the rows, its page (`404`),
their watch history and the actions on its post.

**Series.** A series is a `film_series` row (its title and synopsis). Each episode is a `post_films`
row of kind `episode` naming it (`series_id`), with its `season_number` and `episode_number`
(`post_films_episode_check`), played and shared at its own `/watch/<id>`.

**Watch history.** A film's position is recorded as any video's (`PUT /watch/history/:postId`, its
post id), allowed when the reader may be shown it, and `GET /watch/history` returns the entry with
the film's card (`film`) in place of a post, which is what Watch's Continue watching row draws.
`GET /watch/history/positions` gives a page its place back (Resume on the TV's film page).

**Geo-blocking.** A film may carry an allowlist of countries (`post_films.allowed_countries`; in a
definition `allowedCountries`, ISO 3166-1 alpha-2 codes in any case: `['US']`, `['US', 'CA']`,
`['ES', 'FR', 'DE']`). No list, or an empty one, is a film shown worldwide; a list is the only
countries it is shown in (`services/watch/filmAvailability.ts` holds the one predicate and the
checks: a code that is not a country, such as `UK`, stops a seed run, and Cloudflare's `XK` is
Kosovo).

The reader's country is Cloudflare's `CF-IPCountry` (`utils/readerCountry.ts`; `XX` and `T1`, Tor,
are no country), and it counts only when the request proves it crossed Mention's own zone
(`middleware/bloomEdgeIdentity.ts`): the origin admits only Cloudflare's addresses, but those are every
Cloudflare customer's, so a request-header Transform Rule of each zone sets `X-Cloudflare-Origin-Key`
on the API hosts to `ORIGIN_COUNTRY_KEY` (its own key, never the Worker's; made once with the rules
by `.github/scripts/sync-origin-country-key.sh`, docs/AWS_DEPLOYMENT.md), and without it
`CF-IPCountry` is removed. A page the Bloom web's edge Worker asks for carries the reader's country as
`X-Bloom-Client-Country`, trusted only with the edge key (`middleware/bloomEdgeIdentity.ts`). A header
a client sends, or a Worker of someone else's, therefore never counts. **A reader whose country is
unknown sees the worldwide films only** (fail closed).

Who knows the country: the app's and the browser's API calls go straight to the API hosts
(`api.mention.org`, `api.mention.earth`, `mentionApi` in `bloom.json`), never through the web Worker,
so they know it only once the zone's proof exists there (the release's CI token needs Zone → Transform
Rules: Edit; without it `sync-origin-country-key.sh` warns and the backend logs `ORIGIN_COUNTRY_KEY is
not set`). A page or file asked of `mention.org` passes the web Worker (`mention-web-production`, Bloom
ADR 0013), which forwards `X-Bloom-Edge-Key`, `X-Bloom-Client-IP`, `X-Bloom-Verified-Bot` and, since Bloom
compiler 2.9.0, `X-Bloom-Client-Country` (Cloudflare's `request.cf.country`), which the backend reads
(above) only with the edge key. Where the country is unknown a limited film's page says only that it is
not available (`noindex`), and its API answer is `451`.

What the countries decide, for a reader outside them or of unknown country:

| Surface                                                           | Answer                                                                                                                           |
| ----------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| Browse, rows, hero, sections, search, Continue watching           | The film is not there.                                                                                                           |
| `GET /watch/films/:id` (by id or slug)                            | `451 unavailable_in_country` with its slug and title only; no stream, files, synopsis or credits.                                |
| The film's post by id, and a repost, quote or reply of it         | The post is not readable (`readableCatalogFilmIds`), as a draft is not.                                                          |
| `/watch/<id>` page                                                | `noindex,follow`, no canonical, its title and "not available in your country" only; `private, no-store`.                         |
| `/watch/<id>/share.jpg`, `og:image`                               | `451 unavailable_in_country` (`private, no-store`, `Vary: CF-IPCountry`) and no image; the page's `og:image` is the brand image. |
| `/watch/<id>/subtitles/<lang>.vtt`                                | `404`, as for a film with no such track; for a reader inside, `private, no-store`.                                               |
| `/sitemaps/static.xml`, `/sitemaps/videos.xml`, Watch's tab pages | The film is in none of them: a sitemap is one document for every reader and names its stream and thumbnail.                      |
| ActivityPub, the outbox, relays                                   | Never: a catalog post is never federated (`federate` is false by a CHECK, `isCatalogPost`). Mention has no RSS.                  |
| Mention MCP                                                       | Reads go through the same hydration with no proven country, so a limited film is never read through it.                          |

Every answer that differs by country is `private` or `no-store` and `Vary: CF-IPCountry`, so no shared
cache keeps one country's answer for another. A title that was worldwide first is the exception for a
while: its page and subtitles made before the change stay in Cloudflare's cache for up to about an
hour (`s-maxage=300`, `stale-while-revalidate=3600`) and its share image for up to a week
(`s-maxage=604800`), so a title that must never show elsewhere is written with its list from the
start, or its `/watch/<id>` addresses are purged from the zone when the list is added. The sitemaps
are the same: a build made while it was worldwide (every 6 hours, `oxy-mention-sitemaps`) keeps naming it
until the next one.

**The files themselves.** A film's files (the feature's HLS ladder, its preview, its artwork) are public
files of `@mention` on Oxy's CDN (`cloud.oxy.so`, a Cloudflare Worker over R2 that serves any public file
by its address). Mention names those addresses only in answers it gives to readers inside the film's
countries, but an address, once known, plays anywhere unless the file itself is limited. So the seed limits
them: an Oxy application that declares `oxy:files` write and lists the account in its `contentAccountIds`
(`@mention` for Mention Watch) may limit its own files to some countries ([file-country-restriction](https://github.com/OxyHQ/oxy/blob/main/docs/engineering/file-country-restriction.md)). It is the call the seed already makes to store them, acting
for `@mention` with the person who operates it as requester (ADR 0066): no new scope, key, flag or credential.

```
PUT    /api/assets/service/user-media/:fileId/countries   { "allowedCountries": ["US", "CA"] }
GET    /api/assets/service/user-media/:fileId/countries
DELETE /api/assets/service/user-media/:fileId/countries
```

`cloud.oxy.so` then serves the file, every rendition and every HLS segment only to a viewer in those
countries and answers `451` (`private, no-store`) to any other, **one whose country is unknown or Tor
included**: the same fail-closed rule as Mention's own surfaces. What the seed does
(`scripts/lib/filmFileCountries.ts`, wired into `seedCatalogFilms.ts`):

- **A film with a list: every file is limited before the film exists.** A new film's files are stored,
  then limited to the list (the feature, poster, backdrop, preview and logo, then any artwork its
  definition adds), and only then is its post and film block written. A film already there has its files
  limited **before** its block changes (`allowedCountries`, or a file added to it), on every run that
  reads it: a file added to the film, or one that drifted, is limited again (Oxy writes nothing for the
  same list). What counts as the film's files: the ones its block names (feature, poster, backdrop, preview,
  title logos, covers, the backdrop pool) and every one its post lists as media.
- **Each file is checked, not only sent.** Oxy marks a file inline for up to 20 seconds and a large ladder
  in its sweep; the seed reads `applied` until it is true for every file, and stops after three minutes. A
  rendition made later (a video's ladder arrives rung by rung) is marked by Oxy's sweep within a minute. The
  film is withheld until its stream is ready, and Mention names a rendition's address only then, but that
  rendition is public until the sweep has marked it, so the `rights` run repeated once the stream is ready
  (below) is what confirms the whole ladder.
- **Oxy failing stops the run (fail closed).** Any refusal, rate limit that does not clear or a file left
  unmarked ends the run **before** the film's block is written, so a film is never limited in Mention while its
  files are open, or the other way round, and nothing is half-written: the run is idempotent and is run again.
  The seed reads what Oxy holds for each file before it changes any, and when a file fails, or the film's block
  cannot be written after the files, it puts every file back as it was (a list it held, or none), so no file
  stays limited under a block that says worldwide, which no later run would look for. (A process killed in the
  middle cannot put them back: check the film's files with Oxy's `GET …/countries` before running it again.)
- **A film that stops being limited has its files released first** (`DELETE`), then its block says
  worldwide. An authority's order on the same bytes stays (Oxy's legal-order flow is separate). If the
  release fails, the block still says it is limited and the run is repeated.
- **A worldwide film is not touched**: no Oxy call, as before.
- **The operator.** Marking and releasing act on the operator's request, as storing does: a run that has to
  touch a film's files needs `operator_oxy_user_id` (also for a film already written), and a plan or run
  without it stops before anything is uploaded or written.
- A plan (dry run) prints `files: … limited to US before the film is written` (or `released`) and calls
  Oxy for nothing.

**Is a file ever public before it is limited?** Briefly, and only its unnamed address. Oxy's uploads take no
country list (the upload bodies are strict: `visibility` is the only access field), and no service call makes a
private user-media file public afterwards (`PATCH /assets/:id/visibility` is the owner's own session; the service's
`/service/app/:id/visibility` is for the application's own files, not @mention's), so "upload private, limit, then
publish" is not available to the seed. A limit may be set on a private file (it is recorded and applied if the file
becomes public), which does not help a file that never becomes public. What the seed does instead: a title logo is
limited in the very next call after it is stored (`withStoredLogos`), before anything else of the run reads or writes,
and every file is limited again before the film's block is written; Mention names a file's address to no reader
until then. Oxy purges the edge copies of every object it marks. The address of an unmarked file is a UUIDv7 nobody
has been told, so what is open in that one call is an address nobody can ask for.

Objects on Oxy are content-addressed and shared by every file with the same bytes, and an object carries what
all the limits on those bytes say together (the lists of countries intersected). A limit on one file therefore
limits every other file with the same bytes: a limited film never reuses the file of a worldwide one.

`FILES_ARE_COUNTRY_RESTRICTED` (`services/watch/filmAvailability.ts`) records that the seed marks the files
and Oxy enforces it at the CDN; it is the guard (`publishableCountries`) that kept a title with a list from
being written while that was not so. Remove neither the list check nor the marking when changing it.

**Checking a limit from outside.** A limit is proved by asking from a country the film is not shown in, never by
reading the code. `packages/backend/src/scripts/checkFilmCountry.ts` (read-only) follows the film's page, its share image, its API
answer and every address the API names (artwork with its card renditions, every title logo, the preview, the
stream's playlists down to their first segment, the subtitles) hop by hop: Oxy answers `/<file id>` with a
redirect to the content-addressed object (`/content/…`, `/variants/…`), and the limit lives on that object, so
the last hop is the answer. The first line says where the requests leave the network as Cloudflare sees it
(country and data centre): report that line, not where the machine is believed to be.

```bash
# Inside (a country the film is shown in): learn the addresses, expect 2xx.
bun packages/backend/src/scripts/checkFilmCountry.ts --film=city-lights-1931 --expect=allowed --save-addresses=city-lights.json
# Outside: the API answers 451 and names nothing, so probe the saved addresses, expect 451 on every one.
bun packages/backend/src/scripts/checkFilmCountry.ts --film=city-lights-1931 --expect=blocked --addresses=city-lights.json
```

It exits 1 when an address answers otherwise than expected, or when Cloudflare challenges it (a challenged
address has no answer of its own and is never counted as blocked; nothing here answers a challenge or names a
country the request did not come from). Run it for both films of the US-only batch after every seed run that
stores or changes their files, and before trusting a new film's files: the seed stores a file as public and limits
it at once, before the film's block names its address to any reader, but only a request from outside shows that
the limit holds at the CDN, its redirects, variants and edge copies included.

## Playback and downloads

The catalog API and the page metadata expose only a ready HLS playlist for a feature or trailer.
While a title is transcoding, the catalog withholds the title itself: it is not listed, searched, in the
sitemap or served at `/watch/<id>` (a 404) until its stream is ready, so a card never opens a missing page.

**Ready means the whole ladder.** Oxy publishes a video's first ladder rung by rung (oxy#2639): the smallest
rendition is stamped (`hlsReadyAt`) and plays under a partial master (`hls_master_<rung>.m3u8`) while the rest
encode, and the whole master (`hls_master.m3u8`) is stored last. The stamp alone therefore means "plays", and
Oxy's asset metadata carries nothing that separates the two. La Educación Prohibida (2026-12-31) was listed
with its 360p rung only while its second rung was still encoding. A film is the catalog's only when the
address Mention hands out (`video.hlsUrl`) resolves to a master that is not partial, that lists at least one
rendition, and whose every rendition answers (`services/watch/filmLadder.ts`). The CDN is asked once per
address and the process remembers a finished ladder; one that is not is asked again after 30 seconds, so the
film joins the catalog within a minute or two of its last rung, and nothing is stored or migrated. A trailer
is offered on the same terms (the film itself waits for its feature only). A check that cannot run counts as
not finished. The app credits the licensor and
links to the source page. The Plus download service excludes catalog posts and their files.

HLS delivery is separate from rights management. The open catalog uses public media. A title
whose contract requires DRM needs encrypted renditions, a private origin, a license service and
compatible players before it can be published. Do not ingest a restricted master as public media.

## Its page

`/watch/<id>` (`services/webshell/filmPage.ts`, `routes/webShell.routes.ts`): the route asks whether the
id is a published film's before it takes it for a post's video page; a slug (`isFilmSlug`: words with a
letter past `f`) is sent to the film's id. The app cannot tell the two by the address, so it remembers the
films it has met (`WatchFilms`) and a post that says it is a film (`film`) moves the page to the film's.

- Allowed in the reader's country: `index,follow`, canonical `/watch/<id>`, `og:type=video.movie`,
  and JSON-LD with the film as a `Movie` (name, description, year, duration, director, genre, image,
  license, credit) and its feature as a `VideoObject` (thumbnail, upload date, ISO 8601 duration,
  `contentUrl`, license, credit). A worldwide film caches as any entity page; a country-limited one is
  `private, no-store`.
- Not allowed: `noindex,follow`, no canonical, no file named.

The app (`packages/frontend/components/Watch/FilmScreen.bloom`) draws the player with the credit, the
license link and the link to the source page beside it, and no account or profile. Watch's home shows
the catalog as a Films shelf (`FilmCatalog.bloom`); a card plays its muted preview while hovered or
focused, its backdrop until it starts.

On a TV (`components/Watch/TVFilm.tv.bloom`, docs/tv.mdx) Home has a Films shelf and a Documentaries
shelf of landscape tiles (`TVFilmTile`: the phone's `FilmArt` in BloomUI's `MediaCard`, the focus
ring, the muted preview after a rest), Search a Films shelf over its videos (`GET /search/films`), and
`/watch/<id>` is a page of its own: the art across the screen with the title logo, the credit line,
the synopsis, Resume (where the reader stopped), Play and About (the phone's sheet). Play opens
`/watch/<id>?t=<seconds>`, the film in Bloom's TV player, whose Captions menu offers its subtitles;
a film with graphic content asks first, and Back returns to the page.

## Subtitles

A film's tracks are `post_films.subtitles` (one per language, by its BCP 47 tag: its WebVTT, its
credit, the page it comes from and its license), written by the seed from the film's definition. Official tracks come first. Mention's own machine translations of one (`translated`, named so
in the menu, under its source's license) follow only for a film whose license allows derivatives,
never a NoDerivatives film; audio is never transcribed. Official tracks: Wikimedia Commons TimedText pages and a
publisher's own SRT are fetched and converted (a cue giving a person's email address is left out), a
producer's tracks may be kept with the code (`services/watch/subtitles/`, a JSON of WebVTT by language per film, for
captions that exist only on a YouTube or PeerTube upload or in a repository). A NoDerivatives film takes
only tracks its rights holders publish. Mention serves each at
`https://mention.org/watch/<id>/subtitles/<lang>.vtt` (`text/vtt`, same origin as the player), and
the app hands them to Bloom's player (`Video.captions`: the CC button and the Captions menu). The
catalog's reads leave the tracks' text out. Beside the player each source is credited once with its
languages and a link: a Commons file's page ("Wikimedia Commons contributors, CC BY-SA 4.0", with the contributors a definition names), the
publisher's page, the producer's upload.

**Sidecar, not HLS renditions.** Subtitles stay WebVTT files beside the playlist, not `EXT-X-MEDIA
TYPE=SUBTITLES` renditions: every player Mention ships draws them itself (Bloom's web player and its
Android phone and TV players: the CC button and the Captions menu), which also lets a reader pick any
language whatever audio plays, and a track's credit and license stay with the film's block. The one
player that cannot is native iOS, whose AVPlayer draws only the captions an HLS playlist carries (Bloom
records side-loaded WebVTT there as "not drawn yet"); Mention builds no iOS app (web, Android and TV
only), so no rendition is added. When one ships, subtitles move into the playlist rather than a second
path being kept.

Netflix publishes its open content's subtitles as EBU STL (EBU Tech 3264). `packages/backend/src/services/watch/ebuStl.ts` converts one
to WebVTT: the 25 fps binary time codes (less the programme's start time code), ISO 6937 text (an accent is a prefix
byte; the code page number in the file is not its encoding) and the italics and underline codes; another character
code table than Latin is refused. Meridian's en (SDH), da and sw tracks are kept in `packages/backend/src/services/watch/subtitles/meridianNetflix.json`
(`sw`: the file Netflix names `sv` holds Kiswahili).

A publisher's SRT that is not saved as UTF-8 names its `encoding` (a WHATWG label, `windows-1252`) in the track's definition; it is
decoded strictly, so a file that is not what its label says stops the run. La Educación Prohibida: the producers' 13 SRT tracks of the
full version (es, en, pt-BR, ca, fr, it, de, hy, sr-Latn, hu, ro, he, bg; es and pt-BR are Windows-1252, bg is Windows-1251), CC BY-NC-SA 3.0.

Pendatang: en, ms, zh-Hans, zh-Hant, it, yue from Commons; es, ta, id, ja from Kuman Pictures'
official YouTube upload (CC BY 3.0, recorded in the film's rights notes).

## Audio tracks

A film has one audio track unless its definition (`audioTracks`, `services/watch/catalogFilms.ts`) names
two or more; then `post_films.audio_tracks` (jsonb, `StoredFilmAudioTrack`, `post_films_audio_tracks_check`)
lists them in the order of the feature's audio streams, the film's own sound first (`original: true`,
`kind: 'original'`): its BCP 47 `language`, its `label` in its own language, its `kind` (`original`,
`dub`, `audio-description`), and the `credit`, `creditUrl`, `licenseName` and `licenseUrl` of its source.
Null: one track, nothing to choose. Two films have dubs: Pepper & Carrot episode 6 (Morevna Project's own Russian dub, started 0.7 s later: its picture runs 0.625 to 0.75 s ahead of the English file, measured on the scene cuts of both) and Escape to Freedom (the FSF's Spanish and Mandarin voice-overs, the same picture to 3 ms).

**Encoding.** The seed encodes the film's own sound and each extra track (an official audio file, or the
audio of a video file, by https address, with its `stream` and an `offsetSec` against the feature) as AAC
streams of one MP4 (`scripts/lib/filmEncoding.ts`): in the definition's order, each tagged with its
language (ISO 639-2: an MP4 keeps no region, so `es-419` is `spa`) and its name (the MP4 `handler_name`,
which is all an MP4 keeps of a stream's `title`), the film's own with the default disposition, the extras
as stereo, none longer than the feature. The picture is kept as it is when it is H.264, 8-bit with square
pixels, else re-encoded as for any master. The result is read back and the run stops unless it has exactly
the tracks defined, in order, with their language, name and default. Oxy turns the streams into HLS audio
renditions (`EXT-X-MEDIA TYPE=AUDIO`, one per stream); a feature with one stream stays what it was.

**Rules** (`services/watch/filmAudio.ts`, refused in a plan as in a run, before anything is downloaded):
two or more tracks, the film's own first and only once; every language a BCP 47 tag whose language the
MP4 tag table knows; every label distinct; every extra track from an https source that names who made it,
where it is published and its license; and **a dub or an audio description is a derivative: a film whose
license allows no derivatives (`CC-BY-ND-2.0`, `CC-BY-NC-ND-3.0`) takes only a track its licensor
published itself, marked `official: true` and recorded in the film's rights notes.**

**Existing films.** `--only=audio` (never part of a run that names no group) compares the definition's
tracks with the stored ones and, when they differ, encodes the feature again from `download` and stores it
as a new file, named by what it is made of (`stagedFeatureName`: the source and each track's file and
offset). **The film keeps its current feature until the new one's whole ladder is stored.** Oxy publishes a
ladder rung by rung and the catalog shows a film only with its whole ladder (above), so naming the new
file at once would take the film off the page for as long as the ladder takes (an hour or more for a
feature-length 1080p). The run waits for the file's master to be the whole one, with every rendition
answering and one as tall as the file, up to the one-shot's bound (55 minutes less a margin); only then
does it write `audio_tracks`, `video_file_id` and the post's media in one transaction (the new item carries
the new file's own `hlsReadyAt`, so the page streams it from the first request), then refreshes the media's
facts (the old file stays until the account's files are pruned). A run that ends first says so (`stored but
its ladder is not whole yet`), leaves the file in the library and writes nothing else of the audio group;
the next `--only=audio` run finds the file by its name and goes straight to the wait, with nothing
downloaded, encoded or sent again. A plan prints the change and says the feature is rebuilt on apply. A
film with `audioTracks` cannot be written from existing files (`--video-file-id`): its encode is what is
checked.

**Reading it.** `GET /watch/films/:id` returns `audioTracks` (`FilmAudioTrack`: `language`, `label`,
`kind`, `original`, `credit`, `creditUrl`, `license`) only when the film has two or more; the playlist
itself (`video.hlsUrl`) carries the renditions, so the player needs no list from the API. The page's
JSON-LD states `inLanguage` (the languages in the film's order) on the `Movie` and its `VideoObject` for
such a film only (no language is recorded for a film with one track). About credits each dub and audio
description (`Audio`, on the web page's first frame too); the film's own sound is credited as the film is.

**Playing it.** Bloom's player offers an Audio menu beside Captions when the stream has two or more audio
renditions (hidden otherwise), switches without restarting, remembers the reader's choice by language,
and starts in the language the app names with `.audioLanguage(…)` (the reader's UI language) when the
stream has it, else the film's own. Captions are the sidecar tracks described above and keep working
with any audio.

## Skip intro

A film's opening titles are `post_films.intro_start` and `intro_end`, in seconds into its feature as
stored (numeric, both set or both null: `post_films_intro_check` holds it, and the end comes after the
start). The definition's `intro` (`{ startSec, endSec }`) is what the seed writes; a film without one
is written with both null. `GET /watch/films/:id` returns them as `intro: { startSec, endSec }`
(`CatalogFilmDetail`) only when both are known. The film player hands the window to Bloom's player
(`Video.skipRanges([VideoSkipRange(start:end:label:)])`), which offers Skip intro while the playhead
is inside it, on the web, the phone and the TV (where the button takes the focus, so the remote's
centre skips), and seeks to its end.

The times are measured on the stored file itself (the feature Mention serves, frame by frame), never
guessed. An intro is an opening-title sequence apart from the story: production logos, credits and the
title, on black or over images with no story, narration or dialogue under them, at least 10 seconds long;
its start is its first frame (0 when only black comes before it) and its end the first frame after it. A
title over the story's own shots, a lone studio logo or title card of a few seconds, or titles only at
the end are no intro, and the film has none.

Pendatang (0–25.8 s), Dominion (154.3–252.7 s, after its narrated prologue), Paywall (0–18.4 s),
Dreceres (0–118.3 s) and Cosmos Laundromat (0–17.3 s) have one; the other films have none.

## Licences

A film states its `licenseId` (`services/watch/filmLicense.ts`: `CC-BY-4.0`, `CC-BY-3.0`, `CC-BY-2.5`,
`CC-BY-SA-3.0`, `CC-BY-SA-4.0`, `CC-BY-NC-SA-3.0`, `CC-BY-NC-SA-4.0`, `CC-BY-NC-ND-3.0`, `CC-BY-ND-2.0`, `CC0-1.0`, `PDM`,
`custom`); the block's `license_name`, `license_url`, `allows_commercial`, `allows_derivatives`, `share_alike`
and `requires_attribution` come from that one table, with `source_url`, `attribution_text`, `rights_holder` and
`age_rating`. A written permission (`permission_doc_url`, `permission_scope`) is set on the row itself, never in
code, and is never served by the API, the page or its JSON-LD.

- A film is `published` only when its license allows commercial use, it has a written permission, or
  it has `non_monetized_lock` (which a noncommercial film needs). The seed refuses otherwise.

### What a film allows (its permissions)

Every film stores what its license allows, derived from its license, its written permission and its lock, so
the platform enforces it and no title has to be removed to keep a license. The API states it on every film
(`permissions`, `FilmPermissions` in `shared-types/src/film.ts`) and every surface asks it before it draws or
serves anything the license may forbid.

| Permission            | Means                                                                                | Stored as                                         |
| --------------------- | ------------------------------------------------------------------------------------ | ------------------------------------------------- |
| `allowsAds`           | Display ads on or around the film and its page.                                      | `post_films.allows_ads` (derived by the database) |
| `allowsPaywall`       | Behind a paywall, a payment gateway or any paid access.                              | `post_films.allows_paywall` (derived)             |
| `allowsPromotion`     | In campaigns, promotions, Boost and promoted posts.                                  | `post_films.allows_promotion` (derived)           |
| `allowsDerivatives`   | Mention may make derivatives: subtitles, dubs, edits, altered artwork, a share card. | `allows_derivatives`, from the license table      |
| `requiresShareAlike`  | A derivative must carry the same license (ShareAlike).                               | `share_alike`, from the license table             |
| `requiresAttribution` | The credit and license beside the player are owed (every license but CC0 and `PDM`). | `requires_attribution`, from the license table    |

**The rule, one for all three monetization permissions.** The use is never allowed for a film with
`non_monetized_lock`; else it is allowed when its license allows commercial use (`allows_commercial`); else only
when a written permission is on the row (`permission_doc_url`) and its `permission_scope` names that use:
`ads`, `paid` (a paywall or any paid access), `promotion` (campaigns, Boost, promoted posts). `derivatives` is
recorded in a permission but never loosens a NoDerivatives license. So:

| License                                     | Ads, paywall, promotion      | Derivatives | ShareAlike |
| ------------------------------------------- | ---------------------------- | ----------- | ---------- |
| CC BY, CC0, `PDM` (unlocked)                | allowed                      | allowed     | no         |
| CC BY-SA                                    | allowed                      | allowed     | yes        |
| CC BY-ND                                    | allowed                      | never       | no         |
| CC BY-NC-SA (any version), locked           | never                        | allowed     | yes        |
| CC BY-NC-ND (any version), locked           | never                        | never       | no         |
| Any film with `non_monetized_lock` (NASA's) | never                        | by license  | by license |
| `custom`                                    | only what a permission names | never       | no         |

A NonCommercial title therefore has no ads on or around it, is never behind a paywall or any payment gateway,
and is excluded from campaigns, promotions, Boost and promoted posts, without anyone curating it. **La
Educación Prohibida** (CC BY-NC-SA 3.0) is exactly that: no ads, no paywall, and excluded from Boost and any
campaign for the film. A written permission is the only way a NonCommercial film gains a use, and the lock
removes it again; the catalog's NonCommercial films carry the lock and no permission.

**Derived by the database, so it cannot drift.** `allows_ads`, `allows_paywall` and `allows_promotion` are stored
generated columns (`db/schema/filmMonetization.ts`, migration `0242_film_license_permissions`): Postgres computes
them from `non_monetized_lock`, `allows_commercial`, `permission_doc_url` and `permission_scope`, so a title has
them as soon as the migration applies (that was the backfill of every title already stored; `requires_attribution`
was backfilled in the same migration) and an operator who sets or removes a written permission, or the lock, on
the row changes them at once, with no seed run. They cannot be written. `deriveFilmPermissions`
(`filmLicense.ts`) is the same rule in code: a test holds it equal to the SQL over every license, lock and
permission, and the seed reads each film block back after writing it (`verifyStoredFilmPermissions`) and rolls
the write back when any stored permission, or any column the license table decides, disagrees. ND for
derivatives stays what it was (`filmArtworkMayBeAltered`, by the license's code, name or address); the seed
and the audio and subtitle checks ask the same rule (`licenseAllowsDerivatives`), so a Mention-made subtitle,
dub, edit or adapted logo is refused for a NoDerivatives title and its artwork is shown as published.

**Where it is enforced** (a film whose permission is `false` never has it, whatever a client asks):

- **Boost, promoted posts and campaigns.** `activePost` in `db/promotions/potRepository.ts` is the one SQL
  condition every Boost purchase, payment application, ranking weight, delivery, impression, balance and sweep reads,
  and it excludes a film with `allows_promotion = false`; a funded Boost on such a post is paused by the
  sweep. `inspectBoost` refuses the purchase with the stable reason `film-license` (first among the reasons, `422`
  with `code: "film-license"`), so the app says the post cannot be boosted. Catalog posts are also never public posts,
  so they were not boostable before; this holds if that ever changes.
- **Ads, paywalls and paid access.** Mention shows no display ad and puts no film behind a paywall today; the one
  commercial placement a film post could take is a product card (`content.commerce`), and `updatePost` refuses it
  for a film with `allows_ads = false` (`403`, `code: "film-license"`). Any future surface asks
  `assertFilmMayBeUsed(postId, 'ads' | 'paywall' | 'promotion')` or `filmPostsBarredFrom(use, ids)`
  (`services/watch/filmPermissions.ts`) before it serves, and its client asks the film's `permissions`.
- **The API.** `GET /watch/films`, `/watch/films/:id` and `/search/films` carry `permissions` on every film
  (the card and the page), the one field the clients ask.
- **The app (Bloom).** `filmShowsAds`, `filmMayBePaywalled` and `filmMayBePromoted` (`components/Watch/FilmCatalog.bloom`)
  are what a surface asks before it draws an ad slot around a film, an upsell or paywall, or a Boost or promote
  action; the film page's action bar drops the Boost balance of a film that may not be promoted (`filmActionPost`),
  and its About sheet lists the terms its license puts on Mention (`filmTerms`: no ads, no paywall, no promotion,
  published whole, ShareAlike).

**Adding a film.** Pick its `licenseId`; the seed writes the license's columns, the database derives the
permissions, and a noncommercial license needs `nonMonetizedLock: true` to be published. A license that is not in the
table is added there first (its name, address, `allowsCommercial`, `allowsDerivatives`, `shareAlike`,
`requiresAttribution`). To check what a film has: `select slug, allows_ads, allows_paywall, allows_promotion,
allows_derivatives, share_alike, requires_attribution from post_films`.

## Watch's pages

`/watch` (All) and one page per tab, `/watch/films`, `/watch/documentaries`, `/watch/series`,
`/watch/videos` and `/watch/clips` (`WATCH_TAB_SLUGS`, English as every route of the app), each its
own indexed page with its own title, intro, canonical and a `CollectionPage` whose main entity is an
`ItemList` of what it lists (`services/webshell/watchPages.ts`); the plain first frame says the same
for readers without JavaScript. One URL serves every language, so there are no `hreflang`
alternates; the Spanish `/watch/peliculas` and `/watch/documentales` answer `301` to their tab
(`WATCH_TAB_ALIASES`). Every tab slug and alias is in `RESERVED_WATCH_SLUGS`, which `isFilmSlug`
refuses and `post_films_slug_check` holds, so no title can take one. The Videos and Clips lists are
the newest of the video sitemap's videos, written by its build (`readWatchPageLists`).

## Share images

`/watch/<id>/share.jpg` (a film's id, or a post's wide video) and `/clips/<id>/share.jpg` are
1200×630 JPEGs drawn from the artwork by the ffmpeg in the runtime image
(`services/webshell/shareImage.ts`): the artwork over a blurred fill, the title logo at its foot. They
are the pages' `og:image`. A title with graphic content (`sensitive_content`) has none, and its page unfurls with
the brand image; its card never previews and says its age.
Watch's Share menu (`components/Watch/WatchShare.bloom`) offers Post to Mention (the composer's link
intent), Copy link and the image; a post's share sheet offers Post to Mention too.

## Sitemaps

Each film shown worldwide has its page in `/sitemaps/videos.xml` (Google's video extension: title, synopsis,
the stored feature as content, duration, `family_friendly` from the age rating (an `18` film is
not)) and in `/sitemaps/static.xml`, beside Watch's pages. A film limited to some countries is in
neither: the sitemap is one document for every reader and would name its stream, thumbnail and words. Its thumbnail is the original landscape card or backdrop,
the first at least 1280 px wide, else the first there is; never a card rendition. It has no
`player_loc`: a film has no embeddable player, and Google refuses one equal to the page.

The sitemaps are rebuilt by the hourly `oxy-mention-sitemaps` task only when due (every 6 hours) or
when `SITEMAP_POLICY` changed, so a change to what they list bumps it; the first build after the
deploy writes it.

## Artwork

A NoDerivatives film has no preview clip, no subtitles or logo of Mention's, and is hosted whole at its own
resolution. A film with graphic content (`sensitive_content`) plays nothing on its page until the reader reveals it.

`age_rating` is the minimum age in years a film is rated for, its source in the rights notes. Under-13
accounts are supervised and the catalog is not a route opened to them, so they see no film; Oxy gives no
finer age than the band (under 13, teen, adult).

An editing master (`download.master`) is read where it is and re-encoded whole for streaming.

**Trimming a source's head.** A public-domain transfer may open with a modern distributor's logo or a
reissue certificate that is not the film. `download.trimStartSec` cuts that many seconds off the start of
the downloaded file: the seed (`streamingEncodeArgs`, `scripts/lib/filmEncoding.ts`) re-encodes the feature
with the cut on the output, so it is frame-accurate and every stream loses the same head, and it never
copies the picture when it cuts (a negative value, or one with `copyVideo`, stops the run). The frames of
`backdrop`, `poster` and `trailer` (and `intro`) are read from the stored, trimmed file, so their `at` is
against the feature as it is stored, not against the download. Not with `master`.

**HDR sources.** A file that is HDR but does not say so (untagged PQ, as Netflix's Meridian MP4) names how it
is coded in the definition's `hdr` (`transfer`, `primaries`, `matrix`, `tonemap`, and the `height` of the
master). The seed (`hdrToSdrArgs`, `scripts/lib/filmEncoding.ts`) then states that colour (setparams), takes
each frame to the master's height in linear light (zscale, 100 nits as white), converts its primaries to
BT.709, tone maps it (Hable) and codes BT.709 limited range, 8-bit 4:2:0, tagged BT.709. The frame rate is
never touched, and the encode never copies the picture. The height is the one thing that is not the
source's: a one-shot seed run is bound to 55 minutes and a 4K HDR tone map runs several times slower than
the film (measured: about 1.2x on four cores at 1080p, over 4x at 2160p). Every later step (frames, preview,
Oxy's HLS ladder) reads that SDR master. `download.audioLayout: 'stereo'` reads a sound file whose two channels
a DCP tags as the "downmix" layout, which the AAC encoder refuses, as stereo.

Meridian (Netflix Open Content, CC BY 4.0): its 4K HDR MP4 has no sound, so its sound is the DCP's official
English stereo mix (`audioUrl`), the same length as the picture; the master is 1920x1080 at 59.94 fps.

Two layers, nothing baked into an image: the card art (`card_landscape_file_id` 16:9 for rows and the
hero, `card_portrait_file_id` 2:3), text-free frames of the film, with the transparent title logo drawn
over it at the bottom left on a shade, at runtime. A film with no card art uses its backdrop (then its
poster). The seed sets them on a film already written with `--card-landscape-file-id`,
`--card-portrait-file-id` and `--logo-file-id`, each checked to be @mention's own.

Every film takes the same artwork set, filled as its official assets arrive:

- **Title logos per language** (`title_logos`): the producer's own logo for each language it has one in
  (Dreceres: Catalan DRECERES, the original; Spanish ATAJOS; English SHORTCUTS), each with the title it
  reads and its alt text. The catalog API returns the reader's language's logo as `titleLogo` (`?lang=`),
  else the original's (`title_logo_file_id`), and every logo in `titleLogos`; the film page's `Movie`
  JSON-LD names the other titles as `alternateName`. A logo is `official` (as published, never redrawn)
  or `adapted` (Mention's, only for a film whose license allows derivatives: the catalog drops it
  otherwise, and the seed refuses it).
- **A backdrop pool** (`backdrop_pool`): frames of the film or the producer's stills, by key. A
  landscape card and the hero show one per reader, picked by a seed the device keeps and the film, and
  only one wide enough for the surface (twice its width: 600 px for a card, 1280 for the hero), so a
  small still is never enlarged. The backdrop (`backdrop_file_id`) stays what the page, its preview
  image and the sitemap show.
- **Its stats** (`film_artwork_stats`): per film, UTC day, variant, surface and event (a card opened, the
  film played past 30 s), a count, `POST /watch/films/:id/artwork-events`. Nothing names the reader.
  Kept 400 days.

The definition (`titleLogos`, `backdropPool`) names them, or, for one film, the seed's flags, which
replace the definition's: `--title-logos=<lang>:<file id>:<title>,…` (official logos, the original's
first) and `--backdrop-pool=<key>:<file id>,…`. Every file is checked to be @mention's own, active and
an image, in a plan as in a run, and added to the film post's media.

The logo is sized per surface from its own shape (`FilmTitleOverlay`, `filmLogoWidth`): the hero
about 35% of its width at the bottom left over a shade from the left and the bottom, a landscape card
about 55% at the bottom left, a portrait card (a phone's rows) about 75% centred at the bottom; never
taller than the surface allows, drawn whole (`contain`) at most at its own size. A film may move it to
the centre (`logo_position`) and scale it (`logo_scale`, 0.5–1.5). Images are served at their own size
(a card takes a 640-wide rendition only of a wider file), never enlarged. A drop shadow that follows a
logo's alpha awaits Bloom (OxyHQ/Bloom#1989); a title set in type carries Bloom's text shadow.

Only frames of the film itself, the producer's official artwork as published, or artwork Mention made
where the license allows it; never a third party's poster or logo, and no AI imagery. A cover never sets
the title in type: a film with no logo shows its art alone, its title under the card.

Every film has a title logo from its own official material, its source and license in its definition
and its credit on its page:

- **Blender Studio's films** (Agent 327, Caminandes, Coffee Run, Cosmos Laundromat, Singularity, Sprite
  Fright, Wing It): the logo Blender Studio publishes on the film's project page, unmodified (no crop,
  recolour or redraw). Blender excludes its logos from the films' Creative Commons licenses; Mention shows
  each film's own as the trademark that names it (Oxy's decision, 2026-12-13), credited "Title logo ©
  Blender Foundation", and no other Blender logo. Frames and previews still avoid title and credit cards.
- **Cut out by Mention** (`adapted`, only under a license that allows it): Dominion and Lucent from Farm
  Transparency Project's official poster and artwork, Calafou from its own title card, The Color of Space
  from NASA+'s key art, each keyed to a transparent ink of its own colour. Koji, TAG TEAM and 096 – SCP Short
  Film likewise from their own title cards (a NASA logo never carries the NASA insignia). Apollo 13: Home
  Safe, X-59 and KDE: The Documentary show no clean title card of their own, so they have no logo and their
  cover shows its art alone.
- **Meridian**: the film's own MERIDIAN title card (cream lettering over a static street shot), keyed by Mention
  to a transparent ink of its own colour from a clean plate of the same shot (`adapted`, CC BY 4.0). Its end
  titles show Netflix's and other companies' marks: no frame, preview or logo of Mention's carries them.
- **Free software shorts**: Pepper & Carrot (episode 6), Escape to Freedom and User Liberation, cut out by
  Mention from their own title cards (CC BY-SA 4.0). Fight to Repair, Rewind, The University of Costumed
  Heroes and ShoeTool show no title card of their own (only an in-world sign or none), so they have no
  logo and their cover shows its art alone.
- **Title graphics cut out by Mention** (`adapted`, CC BY and CC BY-SA films): Breakfast at the Bodega,
  Butterflies, Game Day: SUPER VOLLEY ULTRA!, Gyani Maiya, Inundados, Little Hope, Loop, Luz y
  Libertad, My Moon, Nani Ma, Pasión Oriental, Raccoon and the Light, Requiem, Terrarium, The Gem of
  Alukar, The Minos Paradox and WAYUU – Sol Sal Sed. Each is the film's own title graphic with its
  background removed and its lettering unchanged. Nani Ma's reads `nanima` (the Latin line; its script line is drawn
  above it). Their `logoInk` is measured from the file: `light` for the white and pale inks (Game Day, Gyani
  Maiya, Inundados, Little Hope, Loop, My Moon, Nani Ma, Pasión Oriental, Raccoon and the Light, Requiem, The Gem of
  Alukar, The Minos Paradox, WAYUU), none for the inks that read on the light page.
- **Title cards of City Lights and Monkey Business** (`adapted`, Public Domain Mark): each film's own title card
  with its background removed and its lettering unchanged (Monkey Business's pale ink is `logoInk: 'light'`). Both
  films are limited to the US (`allowedCountries`), and so is the logo: it is one of the film's files, limited
  with the rest before the film's block names it (see "Geo-blocking" and "Checking a limit from outside").
- **La Educación Prohibida** (`official`, CC BY-NC-SA 3.0): the producers' own transparent logo, as they published
  it and unmodified (`logoInk: 'light'`: white lettering). Its credit line ("La Educación Prohibida, German
  Doin, CC BY-NC-SA 3.0", the license linked) is the one Legal approved word for word and no logo changes it. The
  logo has a line of its own under it, wherever the film's page is (the app's and the server-rendered one, outside
  the collapsed About): "Title logo: La Educación Prohibida, German Doin · CC BY-NC-SA 3.0", the license linked.
  That line is data, not code: a title logo may carry a `credit` (`{ credit, license }`, in the definition's
  `titleLogo(…, credit)` and in the film block's `title_logos` JSON, so no migration), the film's detail answers it
  as `titleLogoCredit` for the logo the reader is shown, and the page's label is `watch.films.titleLogoCredit`
  (translated in every locale). The film stays without ads, payment or Boost (`non_monetized_lock`).

A logo Mention ships is a PNG of `packages/backend/assets/film-logos/` (the build copies it into `dist/assets/`) named by the definition
(`titleLogo('<file>', …)`, `asset`); the seed stores it in @mention's Oxy Files on the operator's request
(deduplicated by content, so every run names the same file) and sets it as the film's title logo. A
plan uploads nothing: it takes the file stored for the logo's language as the asset's, and shows a
change only for a language with none stored.

## Adding or changing a film

Films are defined in `packages/backend/src/services/watch/catalogFilms.ts` and written by
`src/scripts/seedCatalogFilms.ts`, a one-off task of the live service (it needs the database and Oxy):

```bash
bun packages/backend/dist/src/scripts/seedCatalogFilms.js                                   # plan
bun packages/backend/dist/src/scripts/seedCatalogFilms.js --apply=true --confirm=seedCatalogFilms [--slug=<slug>] [--only=<group>,…] --operator-oxy-user-id=<id>
```

Oxy stores files in `@mention`'s Files only on the request of a person who operates it (ADR 0066:
the principal is a personal account holding `account:act_as` over `@mention`), so the run names that
person with `--operator-oxy-user-id`; without it Oxy refuses the upload (`The account is not available.`).

Files already in `@mention`'s Files (uploaded by a person through their own session, such as the
Mention MCP connected as `@mention`) are used as they are with `--slug=<slug>
--video-file-id=<id>` and optionally `--poster-file-id`, `--backdrop-file-id`, `--trailer-file-id` and
`--logo-file-id`: nothing is downloaded or uploaded and no one is acted for; each id is read through
Oxy and refused unless it is `@mention`'s own, active and a video or an image as its role needs. A
plan run reports the check.

For a new film it downloads the file (a source with non-square pixels is first re-encoded whole to
square pixels at its own height), cuts the backdrop, the poster and the preview with ffmpeg (in the
image), stores them in `@mention`'s Oxy Files (the large upload, acting for the account under Mention's
declared `oxy:files`, ADR 0066), and writes the post and its film block in one transaction, `published`
unless the definition's `catalogStatus` says otherwise.

For a film already there it compares the definition with the stored film block field by field
(`packages/backend/src/scripts/lib/catalogFilmChanges.ts`) and writes only the fields that differ, then asks Oxy for its
media's facts, which are written only where they changed; its files stay. A plan prints each change; an
apply writes those changes and nothing else, so a second apply with nothing changed writes nothing and
ends with `nothing to write: every film matches its definition`.

```text
[seedCatalogFilms] dry run: 1 film(s), only intro,subtitles
pendatang: 3 change(s)
  intro.introStart: null → 0
  intro.introEnd: null → 25.8
  subtitles.subtitles ~es.vtt: "…s sincero agradecimiento a todos los que contrib" (61277 chars) → "… los que contribuyeron a hacer este proyecto rea…" (61317 chars)
[seedCatalogFilms] dry run, nothing written: 1 film(s) with 3 change(s), 0 to create, 0 unchanged, 0 skipped
```

A long text is shown around the first character where the two sides differ, with its length; a list
by language or key (synopsis, subtitles, title logos, backdrop pool) item by item (`+` added, `-`
removed, `~` changed).

**Limiting a film to some countries.** In the film's definition (`catalogFilms.ts`), add
`allowedCountries` with the codes of the only countries it is shown in, in any case; remove it (or
write `null` or `[]`) and the film is worldwide again:

```ts
{
  slug: 'some-film',
  // …
  allowedCountries: ['US'],            // the United States only
  // allowedCountries: ['US', 'CA'],   // two countries
  // allowedCountries: ['ES', 'FR', 'DE'],
}
```

Then run the "Run catalog-films seed" workflow on `main` with `slug` set to the film and `only` set
to `rights`, first as a `dry_run`, which prints `rights.allowedCountries: null → ["US"]` and says the
film is shown only there; then as an `apply`. A new film is written with its list. A code that is not
a country (`UK`, `USA`) stops the run before anything is written. The run limits each of the film's files
to its countries first (see "The files themselves": it needs `operator_oxy_user_id`, and Oxy must answer),
then writes the list. Removing the list does the reverse: the files are released first, then the film is
worldwide. After the film's stream is ready, repeat the `rights` run once as an `apply`: it reads `applied`
for every file, so the ladder's last renditions are known to be limited too.

**Replacing a feature (the film stays up).** A film already written takes a new feature through the `audio`
group ("Audio tracks", Existing films): the new file is stored first, the film keeps playing its current
one, and the swap is written only when the new file's whole ladder is stored. That is the only way a film is
re-encoded without leaving the page; naming the new file before its ladder is whole would hide the film
(`filmLadder.ts`). A source the one-shot cannot fetch (a YouTube upload: its bot check is not bypassed, so
the definition's `url` is the source of record and not an address the seed reads) is made on an operator's
machine and stored for the run to find:

1. Take the official files without cookies, and build the feature with the seed's own arguments
   (`streamingEncodeArgs`: the picture copied untouched, each track an AAC stream tagged with its language
   and name, an extra track trimmed by its `offsetSec`). Measure each extra track against the film's own
   sound (cross-correlation at several points: a constant offset, no drift) before it is named in the
   definition.
2. Store it in @mention's Oxy Files, public, on the operator's request, under `stagedFeatureName(film)` (the
   name states the source and each track's file, stream and offset, so a changed definition is a new name
   and the stored file is never taken for another). Oxy starts the ladder when the file is uploaded.
3. Run the seed with `only=audio`, first as a `dry_run` (it says whether the file is stored), then as an
   `apply`. A run that ends before the ladder is whole says so and changes nothing else of the group; the next
   one takes the file from the library and goes straight to the wait.

The old file stays in Oxy until the account's files are pruned (`pruneCatalogAccountFiles`), which keeps
whatever a film or post names.

**Field groups.** `--only=<group>,…` limits a run to some groups of films already written: nothing
outside them is read, fetched or written (no subtitle fetch without `subtitles`, no media refresh
without `media`), and a film not written yet is skipped. Without `--only` a run takes every group.

| Group       | Fields of the film block                                                                                                                                       |
| ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `details`   | kind, title, synopsis, year, runtime, genres, age rating, sensitive content                                                                                    |
| `credits`   | director, the attribution beside the player                                                                                                                    |
| `rights`    | the license and what it allows, the rights record (source, licensor, notes), the non-monetized lock (only ever turned on), allowed countries                   |
| `catalog`   | the hero's order (`featured_rank`); the catalog status only when the definition names one                                                                      |
| `intro`     | `intro_start`, `intro_end`                                                                                                                                     |
| `subtitles` | the tracks, fetched and converted                                                                                                                              |
| `audio`     | the audio tracks, with the feature that carries them re-encoded and stored again (only when named: never part of a run without `--only`)                       |
| `art`       | logo position, scale and ink, title logos, backdrop pool, the original title logo, files named by flag, and those files added to the post's media when missing |
| `media`     | no column: Oxy's facts of the post's media (size, duration, the HLS stamp, captions)                                                                           |

The flags that name files or artwork (`--title-logos`, `--backdrop-pool`, `--*-file-id`) are `art`, so
`--only` must name it with them.

**What an operator owns.** Mention has no editor for the catalog: outside the seed a film block changes
only through the database, and the film's post through the post API as any post of `@mention` (its text,
its media's alt text, its reply and quote settings, its deletion). The seed never overrides these:

- `catalog_status`: written when a film is created, and on a film already there only when its
  definition names a `catalogStatus`. A film an operator set to `draft` stays a draft.
- the written permission (`permission_doc_url`, `permission_scope`) and the series fields (`series_id`,
  `season_number`, `episode_number`): never written.
- `non_monetized_lock`: only turned on, never off.
- title logos and a backdrop pool a definition does not name, and the card art and other files set by
  flag: left as they are.
- the post: its text and settings are written only when the film is created; a run only adds a file
  its media lacks.

Every other field of the film block is the definition's: a change made to it by hand is shown by the
next plan (old → new) and undone by the next apply that takes its group, so make it in
`catalogFilms.ts` instead.

For films already written, the GitHub workflow `run-catalog-films-seed.yml` runs it in production
(`mode=dry_run` plans; `mode=apply` with `confirm_write=SEED CATALOG FILMS`; optional `slug`; optional
`only`, the field groups comma-separated, checked against the list above). To add a new film, name the
person who operates `@mention` in `operator_oxy_user_id` (passed as `--operator-oxy-user-id`); Oxy refuses the
upload without one.
