# Mention Watch's film catalog

Platform films, with Oxy as their editor, shown by Mention Watch. Each has one official page,
`https://mention.org/watch/<slug>`, and a rights record of its own.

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
  (`movie` | `short`), title, synopsis per language (English and Spanish at least), year, runtime,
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
  the films out with `notCatalogPostSql`. Through the post API (`GET /posts/:id`, likes, replies,
  history) only its owner can read it (`postHydration/readability.ts`).
- **Never federated.** `isCatalogPost` refuses it in `filterFederatablePosts` (outbox, featured, note
  dereference, community relay), in `authorizeFederationDelivery` (every queued activity, at send time),
  in `ConnectorRegistry.deliverToEnabledConnectors` and in `FollowService.federationTargetOf` (nothing
  federated may name it as `inReplyTo` or a quote).
- **Its post's address sends to its page.** A published film's `/p/<id>` answers `301` to
  `/watch/<slug>`; a draft's answers `404`, as no post at all, and names no slug.

## Reading it

|                                  |                                                                                                                                                                  |
| -------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /watch/films?lang=es`       | The browse page: `featured` (the hero, the first featured film the reader may watch) and `rows` (a row per kind, then per genre).                                |
| `GET /watch/films/:slug?lang=es` | A film's page. `404` when there is none (or it is a draft); `451` `{ error: 'unavailable_in_country', slug, title }` where the reader's country may not show it. |

Both are public, `Cache-Control: private, max-age=60`, `Vary: CF-IPCountry`.

**Geo-blocking.** The reader's country is Cloudflare's `CF-IPCountry` (`utils/readerCountry.ts`; `XX`
and `T1` are no country), and it counts only when the request proves it crossed Mention's own zone
(`middleware/bloomEdgeIdentity.ts`): the origin admits only Cloudflare's addresses, but those are every
Cloudflare customer's, so a request-header Transform Rule of each zone sets `X-Cloudflare-Origin-Key`
on the API hosts to `ORIGIN_COUNTRY_KEY` (its own key, never the Worker's; made once with the rules
by `.github/scripts/sync-origin-country-key.sh`, docs/AWS_DEPLOYMENT.md), and without it
`CF-IPCountry` is removed. A film with
`allowed_countries` null is shown everywhere; otherwise only to a reader whose country is listed.
**A reader whose country is unknown sees the worldwide films only.** A page the Bloom web's edge
Worker asks for carries the reader's country as `X-Bloom-Client-Country`,
trusted only with the edge key (`middleware/bloomEdgeIdentity.ts`); until the Worker sends it, such a
request's country is unknown, so a country-limited film's server-rendered page is `noindex` there.

## Its page

`/watch/<slug>` (`services/webshell/filmPage.ts`, `routes/webShell.routes.ts`): a slug is never shaped
like a post id (`isFilmSlug`: words with a letter past `f`), so `/watch/<id>` stays a post's video page.

- Allowed in the reader's country: `index,follow`, canonical `/watch/<slug>`, `og:type=video.movie`,
  and JSON-LD with the film as a `Movie` (name, description, year, duration, director, genre, image,
  license, credit) and its feature as a `VideoObject` (thumbnail, upload date, ISO 8601 duration,
  `contentUrl`, license, credit). A worldwide film caches as any entity page; a country-limited one is
  `private, no-store`.
- Not allowed: `noindex,follow`, no canonical, no file named.

The app (`packages/frontend/components/Watch/FilmScreen.bloom`) draws the player with the credit, the
license link and the link to the original file beside it, and no account or profile. Watch's home shows
the catalog as a Films shelf (`FilmCatalog.bloom`); a card plays its muted preview while hovered or
focused (a TV's D-pad too), its backdrop until it starts.

## Subtitles

A film's tracks are `post_films.subtitles` (one per language, by its BCP 47 tag: its WebVTT, its
credit, the page it comes from and its license), written by the seed from the film's definition. Official tracks come first. Mention's own machine translations of one (`translated`, named so
in the menu, under its source's license) follow only for a film whose license allows derivatives,
never a NoDerivatives film; audio is never transcribed. Official tracks: Wikimedia Commons TimedText pages and a
publisher's own SRT are fetched and converted (a cue giving a person's email address is left out), a
producer's tracks may be kept with the code (`services/watch/subtitles/`). A NoDerivatives film takes
only tracks its rights holders publish. Mention serves each at
`https://mention.org/watch/<slug>/subtitles/<lang>.vtt` (`text/vtt`, same origin as the player), and
the app hands them to Bloom's player (`Video.captions`: the CC button and the Captions menu). The
catalog's reads leave the tracks' text out. Beside the player each source is credited once with its
languages and a link: a Commons file's page ("Wikimedia Commons contributors, CC BY-SA"), the
publisher's page, the producer's upload.

Pendatang: en, ms, zh-Hans, zh-Hant, it, yue from Commons; es, ta, id, ja from Kuman Pictures'
official YouTube upload (CC BY 3.0, recorded in the film's rights notes).

## Licences

A film states its `licenseId` (`services/watch/filmLicense.ts`: `CC-BY-4.0`, `CC-BY-3.0`,
`CC-BY-SA-4.0`, `CC-BY-NC-SA-4.0`, `CC-BY-NC-ND-3.0`, `CC-BY-ND-2.0`, `CC0-1.0`, `PDM`, `custom`); the block's `license_name`,
`license_url`, `allows_commercial`, `allows_derivatives` and `share_alike` come from that one table,
with `source_url`, `attribution_text`, `rights_holder` and `age_rating`. A written permission
(`permission_doc_url`, `permission_scope`: `ads`, `paid`, `derivatives`) is set on the row itself,
never in code, and is never served by the API, the page or its JSON-LD.

- A film is `published` only when its license allows commercial use, it has a written permission, or
  it has `non_monetized_lock` (which a noncommercial film needs). The seed refuses otherwise.
- `canMonetize(film, 'ads' | 'paid')` is the gate for ads, paywalls and paid promotion: never for a
  locked film; else commercial use, or a written permission whose scope names that kind.

## Sitemaps

Each published film's page is in `/sitemaps/videos.xml` (Google's video extension: title, synopsis,
the stored feature as content, duration, `family_friendly` from the age rating (an `18` film is
not), and `<video:restriction>` naming its countries when it is limited) and, when it is shown
everywhere, in `/sitemaps/static.xml`. Its thumbnail is the original landscape card or backdrop,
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

Two layers, nothing baked into an image: the card art (`card_landscape_file_id` 16:9 for rows and the
hero, `card_portrait_file_id` 2:3), text-free frames of the film, with the transparent title logo drawn
over it at the bottom left on a shade, at runtime. A film with no card art uses its backdrop (then its
poster); one with no title logo has its title set in type. The seed sets them on a film already written
with `--card-landscape-file-id`, `--card-portrait-file-id` and `--logo-file-id`, each checked to be
@mention's own.

The logo is sized per surface from its own shape (`FilmTitleOverlay`, `filmLogoWidth`): the hero
about 35% of its width at the bottom left over a shade from the left and the bottom, a landscape card
about 55% at the bottom left, a portrait card (a phone's rows) about 75% centred at the bottom; never
taller than the surface allows, drawn whole (`contain`) at most at its own size. A film may move it to
the centre (`logo_position`) and scale it (`logo_scale`, 0.5–1.5). Images are served at their own size
(a card takes a 640-wide rendition only of a wider file), never enlarged. A drop shadow that follows a
logo's alpha awaits Bloom (OxyHQ/Bloom#1989); a title set in type carries Bloom's text shadow.

Only frames of the film itself, the film's own title treatment, or artwork Mention made. Never a third party's poster or logo. The
Blender and Singularity logos are excluded from Singularity's license and are never used; its frames and
preview avoid the film's title and credit cards. A film with no title logo of Mention's own is drawn as
text.

## Adding or changing a film

Films are defined in `packages/backend/src/services/watch/catalogFilms.ts` and written by
`src/scripts/seedCatalogFilms.ts`, a one-off task of the live service (it needs the database and Oxy):

```bash
bun packages/backend/dist/src/scripts/seedCatalogFilms.js                                   # plan
bun packages/backend/dist/src/scripts/seedCatalogFilms.js --apply=true --confirm=seedCatalogFilms [--slug=<slug>] --operator-oxy-user-id=<id>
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
declared `oxy:files`, ADR 0066), and writes the post and its film block in one transaction. For a film
already there it rewrites the film block from the definition (words, credits, rights, countries, status,
hero order) and refreshes the media's metadata; its files stay. Re-running it is safe.
