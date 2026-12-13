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

## Artwork

Only frames of the film itself, or artwork Mention made. Never a third party's poster or logo. The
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

For a new film it downloads the file, cuts the backdrop, the poster and the preview with ffmpeg (in the
image), stores them in `@mention`'s Oxy Files (the large upload, acting for the account under Mention's
declared `oxy:files`, ADR 0066), and writes the post and its film block in one transaction. For a film
already there it rewrites the film block from the definition (words, credits, rights, countries, status,
hero order) and refreshes the media's metadata; its files stay. Re-running it is safe.
