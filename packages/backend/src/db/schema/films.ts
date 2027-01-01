/**
 * Mention Watch's film catalog (`services/watch/filmCatalog.ts`, docs/film-catalog.md).
 *
 * A catalog film IS a post: the official account's (`OFFICIAL_CATALOG_ACCOUNT`), of type
 * `film` and visibility `catalog`, whose media are the film's files in that account's Oxy
 * Files (the video, its poster, its backdrop, its preview clip, its title logo), so the
 * files are referenced, transcoded and withheld exactly as any video post's are. The
 * `catalog` visibility keeps it out of every feed, profile, search and collection (they
 * list visibilities with an allowlist), and out of ActivityPub (`isCatalogPost`).
 *
 * `post_films` is the post's film block: one row per film post, keyed by the post, with
 * what a title page states and what its rights allow — the slug of its one official URL
 * (`/watch/<slug>`), its words, its credits, its license and attribution, the record of
 * where the file came from and who licensed it, and the countries it may be shown in.
 * A film a person or a studio posts from their own account is an ordinary `video` post,
 * with no row here.
 */

import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  date,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  real,
  text,
  uniqueIndex,
} from 'drizzle-orm/pg-core';
import { createdAt, inList, updatedAt } from '@oxy.so/db';
import {
  FILM_ARTWORK_EVENTS,
  FILM_ARTWORK_SURFACES,
  FILM_CATALOG_STATUSES,
  FILM_KINDS,
  FILM_LOGO_INKS,
  FILM_LOGO_POSITIONS,
  type FilmAudioKind,
  type FilmLocalizedText,
  RESERVED_WATCH_SLUGS,
  type FilmLogoSource,
} from '@mention/shared-types/film';

/**
 * One subtitle track of a film as stored: its WebVTT and the credit and license of its source
 * (Mention serves the text itself, `/watch/<slug>/subtitles/<lang>.vtt`).
 */
export interface StoredFilmSubtitle {
  language: string;
  label: string;
  vtt: string;
  credit: string;
  creditUrl: string;
  licenseName: string;
  licenseUrl: string;
  /** Translated by Mention from another track, never an official one. */
  translated?: boolean;
}

/**
 * One audio track of a film as stored, in the order of its feature's audio streams (the file's
 * `0:a:N`): what the player's Audio menu names, and the credit and license of its source. A film
 * with one audio track stores none.
 */
export interface StoredFilmAudioTrack {
  /** BCP 47 (`en`, `es-419`). */
  language: string;
  /** Its name in its own language, the stream's `title` (HLS `NAME`). */
  label: string;
  kind: FilmAudioKind;
  /** The film's own sound, which plays first: exactly one track, the first. */
  original: boolean;
  credit: string;
  creditUrl: string;
  licenseName: string;
  licenseUrl: string;
}

/** A title logo in one language as stored: an image file of the film's post and what it reads. */
export interface StoredFilmTitleLogo {
  /** ISO 639-1. */
  language: string;
  fileId: string;
  title: string;
  alt: string;
  /** `adapted` only for a film whose license allows derivatives (the catalog drops it otherwise). */
  source: FilmLogoSource;
  /** Its own credit, when its license asks for one beside the film's (shown on the film's page). */
  credit?: { credit: string; license: { name: string; url: string } };
}

/** One image of a film's backdrop pool as stored: an image file of the film's post, by its key. */
export interface StoredFilmBackdrop {
  key: string;
  fileId: string;
}
import { posts } from './posts';
import { FILM_MONETIZATION_SQL } from './filmMonetization';

/**
 * A series of the catalog: its title and synopsis. Its episodes are `post_films` rows of kind
 * `episode` naming it (`series_id`), each with its season and number; a card of the series is drawn
 * from its first episode's art.
 */
export const filmSeries = pgTable('film_series', {
  id: text().primaryKey(),
  title: text().notNull(),
  /** The synopsis per language (ISO 639-1), as a film's. */
  synopsis: jsonb().$type<FilmLocalizedText[]>().notNull(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const postFilms = pgTable(
  'post_films',
  {
    /** The film's post (type `film`, visibility `catalog`); the row goes with it. */
    postId: text()
      .primaryKey()
      .references(() => posts.id, { onDelete: 'cascade' }),
    /** Its one official page, `/watch/<slug>`: words with a letter past `f`, never read as a post id (`isFilmSlug`). */
    slug: text().notNull(),
    kind: text({ enum: FILM_KINDS }).notNull(),
    title: text().notNull(),
    /** The synopsis per language (ISO 639-1): every language of the app (`packages/frontend/locales`). */
    synopsis: jsonb().$type<FilmLocalizedText[]>().notNull(),
    year: integer().notNull(),
    runtimeMinutes: integer().notNull(),
    director: text().notNull(),
    /** Genre slugs (`drama`, `animation`), the catalog's rows. */
    genres: text().array().notNull().default(sql`'{}'::text[]`),
    /**
     * The Oxy file ids of the film's files, each also one of its post's media (so Oxy
     * knows Mention uses them): the feature, its 2:3 poster and 16:9 backdrop (frames of the
     * film), its short preview clip and its title logo (made by Mention, transparent).
     */
    videoFileId: text().notNull(),
    posterFileId: text(),
    backdropFileId: text(),
    trailerFileId: text(),
    titleLogoFileId: text(),
    /** The film's card art, text-free frames of the film (16:9 for rows and the hero, 2:3 for a phone's); the title logo is drawn over them. */
    cardLandscapeFileId: text(),
    cardPortraitFileId: text(),
    /**
     * Its title logos per language, the original's (`titleLogoFileId`) included; the catalog shows the
     * reader's, else the original. Null: the one title logo.
     */
    titleLogos: jsonb().$type<StoredFilmTitleLogo[]>(),
    /**
     * The backdrop pool a landscape card and the hero rotate through, one variant per reader, each
     * shown only where it is wide enough. `backdropFileId` stays the one the page, its preview and
     * the sitemap show. Null: no rotation.
     */
    backdropPool: jsonb().$type<StoredFilmBackdrop[]>(),
    /** Its title logo's place over the art (`left`, `center`; null: left) and size against each surface's (null: 1). */
    logoPosition: text({ enum: FILM_LOGO_POSITIONS }),
    logoScale: real(),
    /** Its title logo's ink (`light`, `dark`; null: it reads on any page), measured from the file. */
    logoInk: text({ enum: FILM_LOGO_INKS }),
    licenseName: text().notNull(),
    licenseUrl: text().notNull(),
    /** The credit shown beside the player, as the licensor asks for it. */
    attribution: text().notNull(),
    /** The rights record: the original file's address, who licensed it and on what terms. */
    rightsSourceUrl: text().notNull(),
    rightsLicensor: text().notNull(),
    rightsLicense: text().notNull(),
    rightsNotes: text(),
    /**
     * The license as data (`services/watch/filmLicense.ts`), written by the seed: its id, the
     * permissions it grants, the original's address, the rights holder and the credit shown beside
     * the player. `licenseUrl` above is its URL.
     */
    licenseId: text(),
    sourceUrl: text(),
    attributionText: text(),
    rightsHolder: text(),
    allowsCommercial: boolean().notNull().default(false),
    allowsDerivatives: boolean().notNull().default(false),
    shareAlike: boolean().notNull().default(false),
    /** The credit and license beside the player are owed: every license but CC0 and the public domain. Written by the seed. */
    requiresAttribution: boolean().notNull().default(true),
    /**
     * What the license, the written permission and the lock allow of monetization, DERIVED by the
     * database from the columns that decide it (`FILM_MONETIZATION_SQL`, mirrored by
     * `deriveFilmPermissions`), so they cannot drift and need no write: a film whose license is
     * noncommercial, or which is locked, has no ads, no paywall and no promotion unless its written
     * permission names them (docs/film-catalog.md "Licenses").
     */
    allowsAds: boolean().notNull().generatedAlwaysAs(sql.raw(FILM_MONETIZATION_SQL.ads)),
    allowsPaywall: boolean().notNull().generatedAlwaysAs(sql.raw(FILM_MONETIZATION_SQL.paywall)),
    allowsPromotion: boolean()
      .notNull()
      .generatedAlwaysAs(sql.raw(FILM_MONETIZATION_SQL.promotion)),
    /**
     * The minimum age it is rated for, in years (`0`: all ages; `18`: adults only); null: not rated,
     * never shown to a minor (`filmRatingAllowed`).
     */
    ageRating: text(),
    /** Graphic content: its page plays nothing until the reader reveals it. */
    sensitiveContent: boolean().notNull().default(false),
    /** An episode's series, season and number; null for a film. */
    seriesId: text().references(() => filmSeries.id, { onDelete: 'restrict' }),
    seasonNumber: integer(),
    episodeNumber: integer(),
    /** A signed written permission, stored privately: never in the public API, a page or JSON-LD. */
    permissionDocUrl: text(),
    /** What that permission covers: `ads`, `paid`, `derivatives`. */
    permissionScope: text().array().notNull().default(sql`'{}'::text[]`),
    /** Never monetized: no ads, paywall or paid promotion, whatever its license says. */
    nonMonetizedLock: boolean().notNull().default(false),
    /** Its subtitle tracks, one per language; null: none. */
    subtitles: jsonb().$type<StoredFilmSubtitle[]>(),
    /**
     * Its audio tracks, the film's own first, when its feature carries two or more audio streams
     * (the player's Audio menu); null: one audio track, nothing to choose.
     */
    audioTracks: jsonb().$type<StoredFilmAudioTrack[]>(),
    /**
     * ISO 639-1 base tags of the spoken audio language(s) of the film's original audio.
     * Available audio = spokenAudioLanguages + languages of extra audioTracks.
     * Nullable on the wire; never null in the seed (each film must declare one).
     */
    spokenAudioLanguages: text().array().notNull().default(sql`'{}'::text[]`),
    /**
     * Its opening titles, in seconds into the feature: the player offers Skip intro while the
     * playhead is between them and seeks to the end. Both set or both null (not known).
     */
    introStart: numeric({ mode: 'number' }),
    introEnd: numeric({ mode: 'number' }),
    /** ISO 3166-1 alpha-2 codes the film may be shown in; null: worldwide. */
    allowedCountries: text().array(),
    /** A catalog film never federates; the column states it, the CHECK holds it. */
    federate: boolean().notNull().default(false),
    /** `published` films are the catalog; a `draft` is the editor's alone. */
    catalogStatus: text({ enum: FILM_CATALOG_STATUSES }).notNull().default('draft'),
    /** The hero's order: the lowest featured rank is the browse page's hero; null is never featured. */
    featuredRank: integer(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    check('post_films_federate_check', sql`${t.federate} = false`),
    check('post_films_kind_check', sql`${t.kind} in (${sql.raw(inList(FILM_KINDS))})`),
    check(
      'post_films_catalog_status_check',
      sql`${t.catalogStatus} in (${sql.raw(inList(FILM_CATALOG_STATUSES))})`,
    ),
    // Words joined by hyphens, with a letter past `f`: never read as a post's id, and never one of
    // Watch's own pages (`isFilmSlug`, `RESERVED_WATCH_SLUGS`).
    check(
      'post_films_slug_check',
      sql`${t.slug} ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and ${t.slug} ~ '[g-z]' and ${t.slug} not in (${sql.raw(inList(RESERVED_WATCH_SLUGS))})`,
    ),
    check(
      'post_films_age_rating_check',
      sql`${t.ageRating} is null or ${t.ageRating} ~ '^(0|[1-9][0-9]?)$'`,
    ),
    // An episode, and only an episode, names its series and its place in it.
    check(
      'post_films_episode_check',
      sql`(${t.kind} = 'episode') = (${t.seriesId} is not null and ${t.episodeNumber} is not null)`,
    ),
    check(
      'post_films_episode_number_check',
      sql`(${t.seasonNumber} is null or ${t.seasonNumber} > 0) and (${t.episodeNumber} is null or ${t.episodeNumber} > 0)`,
    ),
    // Audio tracks exist only to be chosen between: two or more, the film's own (default) first.
    check(
      'post_films_audio_tracks_check',
      sql`${t.audioTracks} is null or (jsonb_typeof(${t.audioTracks}) = 'array' and jsonb_array_length(${t.audioTracks}) >= 2 and (${t.audioTracks} -> 0 ->> 'original') = 'true' and ${t.audioTracks} -> 0 ->> 'kind' = 'original')`,
    ),
    index('post_films_series_idx').on(t.seriesId),
    check('post_films_year_check', sql`${t.year} between 1870 and 2200`),
    check('post_films_runtime_check', sql`${t.runtimeMinutes} > 0`),
    check(
      'post_films_logo_position_check',
      sql`${t.logoPosition} is null or ${t.logoPosition} in (${sql.raw(inList(FILM_LOGO_POSITIONS))})`,
    ),
    check(
      'post_films_logo_ink_check',
      sql`${t.logoInk} is null or ${t.logoInk} in (${sql.raw(inList(FILM_LOGO_INKS))})`,
    ),
    check(
      'post_films_logo_scale_check',
      sql`${t.logoScale} is null or ${t.logoScale} between 0.5 and 1.5`,
    ),
    // An intro is known whole or not at all, and ends after it starts (no null left in a comparison, which a CHECK would pass).
    check(
      'post_films_intro_check',
      sql`(${t.introStart} is null) = (${t.introEnd} is null) and (${t.introStart} is null or (${t.introStart} >= 0 and ${t.introEnd} > ${t.introStart}))`,
    ),
    // One film per page: the slug is the page's address.
    uniqueIndex('post_films_slug_key').on(t.slug),
  ],
);

/** How long the artwork stats keep a day: long enough to compare variants over a season. */
export const FILM_ARTWORK_STATS_RETENTION_DAYS = 400;
export const FILM_ARTWORK_STATS_RETENTION_SECONDS =
  FILM_ARTWORK_STATS_RETENTION_DAYS * 24 * 60 * 60;

/**
 * The backdrop rotation's stats: per film, UTC day, variant, surface and event (a card opened, the
 * film played), a count. Nothing names the reader: the variant is all an event records.
 */
export const filmArtworkStats = pgTable(
  'film_artwork_stats',
  {
    filmPostId: text()
      .notNull()
      .references(() => postFilms.postId, { onDelete: 'cascade' }),
    day: date({ mode: 'string' }).notNull(),
    /** The backdrop variant's key (`StoredFilmBackdrop.key`). */
    artworkKey: text().notNull(),
    surface: text({ enum: FILM_ARTWORK_SURFACES }).notNull(),
    event: text({ enum: FILM_ARTWORK_EVENTS }).notNull(),
    count: integer().notNull().default(0),
  },
  (t) => [
    primaryKey({
      name: 'film_artwork_stats_pkey',
      columns: [t.filmPostId, t.day, t.artworkKey, t.surface, t.event],
    }),
    check(
      'film_artwork_stats_surface_check',
      sql`${t.surface} in (${sql.raw(inList(FILM_ARTWORK_SURFACES))})`,
    ),
    check(
      'film_artwork_stats_event_check',
      sql`${t.event} in (${sql.raw(inList(FILM_ARTWORK_EVENTS))})`,
    ),
    check('film_artwork_stats_count_check', sql`${t.count} >= 0`),
    check('film_artwork_stats_key_check', sql`${t.artworkKey} ~ '^[a-z0-9-]{1,32}$'`),
    // The expiry sweep's range predicate; the primary key leads with the film.
    index('film_artwork_stats_day_idx').on(t.day),
  ],
);
