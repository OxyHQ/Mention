/**
 * Mention Watch's film catalog (`GET /watch/films`, `GET /watch/films/:id`; docs/film-catalog.md).
 *
 * A catalog film is a post of the official account (type `film`, visibility `catalog`) with a
 * film block: a platform title with Oxy as its editor and a rights record of its own, shown
 * only by Mention Watch at its one official page, `/watch/<id>`, in the countries its rights
 * allow. It is never federated and never listed as a post, but once published it is a post like
 * any other to act on: liked, reposted, quoted, replied to and saved through the post API.
 */

import type { PostEngagementSummary } from './post';

/** A feature, a short, or one episode of a series (`series` names it). */
export const FILM_KINDS = ['movie', 'short', 'episode'] as const;
export type FilmKind = (typeof FILM_KINDS)[number];

/**
 * A title's age rating is the minimum age it is rated for, in whole years, as a string (`0`: all
 * ages; `8`, `13`, `15`, `18`…); none: not rated. Whether its page covers it until revealed is a
 * separate fact, `sensitiveContent`.
 */
export const FILM_AGE_RATING_PATTERN = /^(0|[1-9][0-9]?)$/;

/** The highest rating a Kids row lists. */
export const KIDS_MAX_FILM_AGE = 8;
/** The highest rating an under-13 reader is shown (Oxy's `under13` band), and a teen's. */
export const UNDER13_MAX_FILM_AGE = 12;
export const TEEN_MAX_FILM_AGE = 17;

/** A rating as its minimum age in years, or null when it is absent or not one. */
export function filmMinimumAge(rating: string | null | undefined): number | null {
  return rating && FILM_AGE_RATING_PATTERN.test(rating) ? Number(rating) : null;
}

/**
 * Whether a reader in Oxy age band `band` (oxy ADR 0067: `under13`, `teen`, `adult`) may be shown a
 * title rated `rating`. A reader with no band (signed out, or no date of birth) is not treated as a
 * minor: they see every title, one with graphic content behind its cover. A minor sees only titles
 * rated for their age; a title with no rating is never shown to them.
 */
export function filmRatingAllowed(
  rating: string | null | undefined,
  band: string | null | undefined,
): boolean {
  if (band !== 'under13' && band !== 'teen') return true;
  const age = filmMinimumAge(rating);
  if (age === null) return false;
  return age <= (band === 'under13' ? UNDER13_MAX_FILM_AGE : TEEN_MAX_FILM_AGE);
}

/**
 * The catalog's sections, each a row of Watch's home and a page of its own: films (features and
 * shorts that are not documentaries), documentaries, series (one card per series) and kids (titles
 * rated for children, `KIDS_MAX_FILM_AGE` or under, any kind).
 */
export const WATCH_CATALOG_CATEGORIES = ['films', 'documentaries', 'series', 'kids'] as const;
export type WatchCatalogCategory = (typeof WATCH_CATALOG_CATEGORIES)[number];

/** The sections a title belongs to (`WATCH_CATALOG_CATEGORIES`). */
export function filmCategories(film: {
  kind: string;
  genres: readonly string[];
  ageRating?: string | null;
}): WatchCatalogCategory[] {
  const out: WatchCatalogCategory[] = [];
  if (film.kind === 'episode') out.push('series');
  else out.push(film.genres.includes('documentary') ? 'documentaries' : 'films');
  const age = filmMinimumAge(film.ageRating);
  if (age !== null && age <= KIDS_MAX_FILM_AGE) out.push('kids');
  return out;
}

/**
 * Watch's tabs, each its own page: All is `/watch`, the others `/watch/<slug>`
 * ({@link WATCH_TAB_SLUGS}), with English slugs as every route of the app has.
 */
export const WATCH_TABS = ['all', 'films', 'documentaries', 'series', 'videos', 'clips'] as const;
export type WatchTab = (typeof WATCH_TABS)[number];

/** Each tab's one canonical address segment (`/watch/<slug>`); All is bare `/watch`. */
export const WATCH_TAB_SLUGS: Readonly<Record<Exclude<WatchTab, 'all'>, string>> = {
  films: 'films',
  documentaries: 'documentaries',
  series: 'series',
  videos: 'videos',
  clips: 'clips',
};

/**
 * Localized aliases of a tab's address (Spanish: `/watch/peliculas`, `/watch/documentales`), each
 * answered with a permanent redirect to the tab's canonical page.
 */
export const WATCH_TAB_ALIASES: Readonly<Record<string, Exclude<WatchTab, 'all'>>> = {
  peliculas: 'films',
  documentales: 'documentaries',
};

/**
 * Segments under `/watch/` that are pages of Watch, never a title's slug: every tab, every alias
 * and the sections kept for later pages. `isFilmSlug` refuses them and `post_films_slug_check`
 * holds it in the database.
 */
export const RESERVED_WATCH_SLUGS = [
  'films',
  'documentaries',
  'series',
  'videos',
  'clips',
  'peliculas',
  'documentales',
  'kids',
  'history',
  'later',
  'playlists',
  'search',
] as const;

/** The tab a `/watch/<segment>` names: canonical (its own slug) or an alias to redirect. */
export function watchTabOfSegment(
  segment: string,
): { tab: Exclude<WatchTab, 'all'>; canonical: boolean } | undefined {
  for (const [tab, slug] of Object.entries(WATCH_TAB_SLUGS)) {
    if (slug === segment) return { tab: tab as Exclude<WatchTab, 'all'>, canonical: true };
  }
  const alias = WATCH_TAB_ALIASES[segment];
  return alias ? { tab: alias, canonical: false } : undefined;
}

/** `published` films are the catalog; a `draft` is the editor's alone. */
export const FILM_CATALOG_STATUSES = ['draft', 'published'] as const;
export type FilmCatalogStatus = (typeof FILM_CATALOG_STATUSES)[number];

/** A text in one language (ISO 639-1). */
export interface FilmLocalizedText {
  language: string;
  text: string;
}

/** An image of the film, at the sizes the catalog draws it. */
export interface FilmImage {
  /** The file at its own size (never enlarged). */
  url: string;
  /** A card's rendition: at most 640 wide, the file itself when it is no wider. */
  thumbUrl?: string;
  /** Its size in pixels, when known (a logo is sized by its shape). */
  width?: number;
  height?: number;
}

/** Where a film's title logo sits over its art: at the bottom left, or centred at the bottom. */
export const FILM_LOGO_POSITIONS = ['left', 'center'] as const;
export type FilmLogoPosition = (typeof FILM_LOGO_POSITIONS)[number];

/**
 * A title logo's ink, measured from its file: `light` reads on a dark ground and not on a light page
 * (its contrast there under 3:1), `dark` the other way round. A logo that reads on both has none.
 * Where a logo is drawn on the page itself (a film page's title), it is given a ground only where its
 * ink needs one; over art it needs none.
 */
export const FILM_LOGO_INKS = ['light', 'dark'] as const;
export type FilmLogoInk = (typeof FILM_LOGO_INKS)[number];

/** Where a title logo comes from: the producer's own artwork as published, or Mention's adaptation (only of a film whose license allows derivatives). */
export const FILM_LOGO_SOURCES = ['official', 'adapted'] as const;
export type FilmLogoSource = (typeof FILM_LOGO_SOURCES)[number];

/**
 * The credit a title logo carries when its license asks for one apart from the film's own credit line
 * (which stays as the licensor approved it): who made it and the license it is under, linked.
 */
export interface FilmLogoCredit {
  /** `La Educación Prohibida, German Doin`: the licensor's name for it, without the license. */
  credit: string;
  license: { name: string; url: string };
}

/** A film's title logo in one language: the original's, or the title it is released under there (`Atajos`). */
export interface FilmTitleLogo {
  /** ISO 639-1 (`ca`, `es`). */
  language: string;
  /** The title it reads. */
  title: string;
  /** What a screen reader says for it. */
  alt: string;
  source: FilmLogoSource;
  image: FilmImage;
  /** Its own credit, when its license asks for one beside the film's. */
  credit?: FilmLogoCredit;
}

/** One image of a film's backdrop pool, by its key: what a card rotates through (`filmArtwork` in the app) and its stats count. */
export interface FilmBackdropVariant {
  key: string;
  image: FilmImage;
}

/** What the artwork stats count, per backdrop variant: a card opened, the film played. */
export const FILM_ARTWORK_EVENTS = ['click', 'play'] as const;
export type FilmArtworkEvent = (typeof FILM_ARTWORK_EVENTS)[number];

/** Where the variant was shown: the hero, a landscape card, the film's page (a play). */
export const FILM_ARTWORK_SURFACES = ['hero', 'landscape', 'page'] as const;
export type FilmArtworkSurface = (typeof FILM_ARTWORK_SURFACES)[number];

/** `POST /watch/films/:slug/artwork-events`: one event, with the variant the reader was shown. */
export interface FilmArtworkEventRequest {
  event: FilmArtworkEvent;
  surface: FilmArtworkSurface;
  artwork: string;
}

/** A playable file of the film: its adaptive stream when Oxy has one, and the file itself. */
export interface FilmVideo {
  /** The catalog playback address. Only a ready HLS stream is published here. */
  url: string;
  /** Oxy's HLS master playlist, once the file's ladder is ready. */
  hlsUrl?: string;
  posterUrl?: string;
  durationSec?: number;
  width?: number;
  height?: number;
  mime?: string;
}

/**
 * What a film's license, its written permission and its lock allow, derived on the server
 * (`services/watch/filmLicense.ts`, docs/film-catalog.md "Licenses") and stored on its film block.
 * A surface asks this before it draws or serves anything the license may forbid; where a field is
 * `false` the film never has it, whatever a client asks.
 */
export interface FilmPermissions {
  /** Display ads on or around the film and its page. NoCommercial licenses: never. */
  allowsAds: boolean;
  /** Behind a paywall, a payment gateway or any paid access. NoCommercial licenses: never. */
  allowsPaywall: boolean;
  /** In campaigns, promotions, Boost and promoted posts. NoCommercial licenses: never. */
  allowsPromotion: boolean;
  /** Mention may make derivatives of it: subtitles, dubs, edits, altered artwork. NoDerivatives: never. */
  allowsDerivatives: boolean;
  /** A derivative must carry the same license (ShareAlike). */
  requiresShareAlike: boolean;
  /** The credit and license beside the player are owed (every license but CC0 and the public domain). */
  requiresAttribution: boolean;
}

/** A film as a row of the catalog draws it. */
export interface CatalogFilm {
  /** The film's post. */
  id: string;
  slug: string;
  kind: FilmKind;
  title: string;
  /** The synopsis in the language asked for (`?lang=`), else English. */
  synopsis: string;
  year: number;
  runtimeMinutes: number;
  director: string;
  /** Genre slugs. */
  genres: string[];
  /**
   * The minimum age it is rated for, in years (`0`: all ages; `18`: adults only); none: not rated,
   * never shown to a minor (`filmRatingAllowed`).
   */
  ageRating?: string;
  /** Graphic content: its page plays nothing until the reader reveals it. */
  sensitiveContent?: boolean;
  /** The series an episode belongs to, with its season and number. */
  series?: FilmSeriesRef;
  /** 2:3, a frame of the film. */
  poster?: FilmImage;
  /** 16:9, a frame of the film. */
  backdrop?: FilmImage;
  /** The title logo in the language asked for (`?lang=`), else the original's; transparent. None: the title is drawn as text. */
  titleLogo?: FilmImage;
  /** What a screen reader says for that logo; none: the title. */
  titleLogoAlt?: string;
  /** Every title logo, the original's first. */
  titleLogos?: FilmTitleLogo[];
  /** The backdrop pool a landscape card and the hero rotate through, one variant per reader; none: the card art or backdrop. */
  backdrops?: FilmBackdropVariant[];
  /** Its 16:9 card art, a text-free frame (rows, the hero); the title logo is drawn over it. None: the backdrop. */
  cardLandscape?: FilmImage;
  /** Its 2:3 card art, a text-free frame; the title logo is drawn over it. None: the poster. */
  cardPortrait?: FilmImage;
  /** Where its title logo sits on the hero and a landscape card (a portrait card centres it); none: left. */
  logoPosition?: FilmLogoPosition;
  /** Its title logo's size against each surface's own (1: as designed, 0.5–1.5). */
  logoScale?: number;
  /** Its title logo's ink (`FILM_LOGO_INKS`); none: it reads on a light page and a dark one alike. */
  logoInk?: FilmLogoInk;
  /** A short muted preview, played while a card is hovered or focused. */
  trailer?: FilmVideo;
  /**
   * Every language it can be heard in, as base tags (`es` of `es-419`): its own audio's and its
   * dubs'. `zxx`: it has no dialogue. Browse and search list a title only to readers of one of them.
   */
  spokenAudioLanguages: string[];
  /** `https://mention.org/watch/<id>`: the film's id, never its slug. */
  url: string;
  /**
   * Its license allows no derivatives (CC BY-ND, CC BY-NC-ND): its artwork is shown whole and as
   * published, never cropped, zoomed, shaded or with its title logo over it; its title is set as
   * text beside it. Its `poster` is then its original artwork too, and it has no card art.
   */
  noDerivatives?: boolean;
  /** What its license allows; a surface that would show an ad, a paywall or a Boost asks this first. */
  permissions: FilmPermissions;
}

/**
 * A subtitle track of a film: WebVTT served by Mention at `url` (`/watch/<id>/subtitles/<lang>.vtt`),
 * with the credit and license its source asks for, shown beside the player.
 */
export interface FilmSubtitle {
  /** BCP 47 (`en`, `zh-Hans`). */
  language: string;
  /** Its name in its own language (`Español`). */
  label: string;
  url: string;
  /** Who made it and on what terms (`Wikimedia Commons contributors, CC BY-SA`). */
  credit: string;
  /** Where the track is published (its Commons TimedText page, the producer's upload). */
  creditUrl: string;
  license: { name: string; url: string };
  /** A machine translation by Mention, listed after the official tracks. */
  translated?: boolean;
}

/** What a film's audio track is: the film's own sound, a dub in another language, or an audio description. */
export const FILM_AUDIO_KINDS = ['original', 'dub', 'audio-description'] as const;
export type FilmAudioKind = (typeof FILM_AUDIO_KINDS)[number];

/**
 * An audio track of a film that has more than one: carried by its HLS playlist as an audio
 * rendition (the player's Audio menu lists them), with the credit and license its source asks for,
 * shown beside the player. A film with one audio track states none.
 */
export interface FilmAudioTrack {
  /** BCP 47 (`en`, `es-419`). */
  language: string;
  /** Its name in its own language (`Español`), as the player's Audio menu says it. */
  label: string;
  kind: FilmAudioKind;
  /** The film's own sound, which plays first: exactly one track. */
  original: boolean;
  /** Who made it and on what terms (`Kuman Pictures, CC BY 3.0`). */
  credit: string;
  /** Where the track is published. */
  creditUrl: string;
  license: { name: string; url: string };
}

/** An episode's series: its id and title, and where the episode sits in it. */
export interface FilmSeriesRef {
  id: string;
  title: string;
  season?: number;
  episode?: number;
}

/**
 * A film's opening titles, in seconds into its feature: while the playhead is between them the
 * player offers Skip intro, which seeks to `endSec`.
 */
export interface FilmIntro {
  startSec: number;
  endSec: number;
}

/** A film's page (`GET /watch/films/:id`, or the slug of an older link). */
export interface CatalogFilmDetail extends CatalogFilm {
  video: FilmVideo;
  /** Every language the synopsis is written in. */
  synopses: FilmLocalizedText[];
  license: { name: string; url: string };
  /** The credit shown beside the player, as the licensor asks for it. */
  attribution: string;
  /**
   * The credit of the title logo the film shows, when it carries one of its own: shown under the credit
   * line wherever the film's page is, beside the film's own credit and never instead of it.
   */
  titleLogoCredit?: FilmLogoCredit;
  /** Where the original file is published. */
  sourceUrl: string;
  /** Who holds its rights (the credit line under its title: `Kuman Pictures · CC BY 3.0`). */
  rightsHolder: string;
  /** Its subtitle tracks, one per language. */
  subtitles: FilmSubtitle[];
  /**
   * Its audio tracks, the film's own first, when it has two or more (the player offers them in its Audio
   * menu); absent when it has one.
   */
  audioTracks?: FilmAudioTrack[];
  /** Its opening titles, which the player offers to skip; absent when they are not known. */
  intro?: FilmIntro;
  /**
   * Its post's counts (likes, reposts, replies, saves, quotes), exactly as `GET /posts/:id` draws
   * them for any post: a count its owner hides is `null`. Absent when they could not be read.
   */
  engagement?: PostEngagementSummary;
}

/** What a row of the browse page groups: a kind of film or a genre. */
export const FILM_ROW_KINDS = ['kind', 'genre'] as const;
export type FilmRowKind = (typeof FILM_ROW_KINDS)[number];

export interface FilmCatalogRow {
  /** `kind:movie`, `genre:drama`. */
  id: string;
  rowKind: FilmRowKind;
  /** The kind or the genre slug. */
  key: string;
  films: CatalogFilm[];
}

/** One section of the catalog (`WATCH_CATALOG_CATEGORIES`) and its titles; a series once, by its first episode. */
export interface FilmCatalogSection {
  category: WatchCatalogCategory;
  films: CatalogFilm[];
}

/** `GET /watch/films`: the browse page, for the reader's country and age. */
export interface FilmCatalogResponse {
  /** The hero: the first featured film the reader may watch. */
  featured?: CatalogFilm;
  rows: FilmCatalogRow[];
  /**
   * Every section that has a title for this reader, in `WATCH_CATALOG_CATEGORIES` order. Optional on
   * the wire so an app newer than the server reads an older answer as having none.
   */
  sections?: FilmCatalogSection[];
}

/**
 * `GET /search/films?q=`: the films of the catalog that match what was typed, for the reader's
 * country, in their language; the ones whose title matches first, then in the catalog's order.
 */
export interface FilmSearchResponse {
  films: CatalogFilm[];
}

/** `GET /watch/films/:id` (or `:slug`) answered 451: the film exists, and the reader's country may not show it. */
export interface FilmBlockedResponse {
  error: 'unavailable_in_country';
  slug: string;
  title: string;
}

/**
 * Whether a `/watch/<key>` address is a film's slug (the address a link shared before ids carries)
 * rather than a post's id, which is a film's id too (`isFilmId`): a film's slug is lowercase words
 * joined by hyphens with at least one letter past `f` (`post_films_slug_check` holds it), so it never
 * reads as a post's id, whatever spelling Oxy's ids take, and never one of Watch's own pages
 * ({@link RESERVED_WATCH_SLUGS}).
 */
export function isFilmSlug(value: string): boolean {
  return (
    value.length <= 80 &&
    /^[a-z0-9]+(-[a-z0-9]+)*$/.test(value) &&
    /[g-z]/.test(value) &&
    !(RESERVED_WATCH_SLUGS as readonly string[]).includes(value)
  );
}

/**
 * Whether `value` has the shape of a film's id: its post's UUID, the one public address of the film
 * (`/watch/<id>`), which never changes however its slug or its files do. Never a slug
 * (`isFilmSlug`: a UUID has no letter past `f`).
 */
export function isFilmId(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
}
