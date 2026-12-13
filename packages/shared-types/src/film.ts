/**
 * Mention Watch's film catalog (`GET /watch/films`, `GET /watch/films/:slug`; docs/film-catalog.md).
 *
 * A catalog film is a post of the official account (type `film`, visibility `catalog`) with a
 * film block: a platform title with Oxy as its editor and a rights record of its own, shown
 * only by Mention Watch at its one official page, `/watch/<slug>`, in the countries its rights
 * allow. It is never federated and never listed as a post.
 */

export const FILM_KINDS = ['movie', 'short'] as const;
export type FilmKind = (typeof FILM_KINDS)[number];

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

/** A playable file of the film: its adaptive stream when Oxy has one, and the file itself. */
export interface FilmVideo {
  /** The progressive file (what plays when there is no stream yet). */
  url: string;
  /** Oxy's HLS master playlist, once the file's ladder is ready. */
  hlsUrl?: string;
  posterUrl?: string;
  durationSec?: number;
  width?: number;
  height?: number;
  mime?: string;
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
  /** The minimum age it is rated for, in years (`0`: all ages); none: not rated. */
  ageRating?: string;
  /** Graphic content: its page plays nothing until the reader reveals it. */
  sensitiveContent?: boolean;
  /** 2:3, a frame of the film. */
  poster?: FilmImage;
  /** 16:9, a frame of the film. */
  backdrop?: FilmImage;
  /** The title set in type by Mention, transparent; none: the title is drawn as text. */
  titleLogo?: FilmImage;
  /** Its 16:9 card art, a text-free frame (rows, the hero); the title logo is drawn over it. None: the backdrop. */
  cardLandscape?: FilmImage;
  /** Its 2:3 card art, a text-free frame; the title logo is drawn over it. None: the poster. */
  cardPortrait?: FilmImage;
  /** Where its title logo sits on the hero and a landscape card (a portrait card centres it); none: left. */
  logoPosition?: FilmLogoPosition;
  /** Its title logo's size against each surface's own (1: as designed, 0.5–1.5). */
  logoScale?: number;
  /** A short muted preview, played while a card is hovered or focused. */
  trailer?: FilmVideo;
  /** `https://mention.org/watch/<slug>`. */
  url: string;
}

/**
 * A subtitle track of a film: WebVTT served by Mention at `url` (`/watch/<slug>/subtitles/<lang>.vtt`),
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

/** A film's page (`GET /watch/films/:slug`). */
export interface CatalogFilmDetail extends CatalogFilm {
  video: FilmVideo;
  /** Every language the synopsis is written in. */
  synopses: FilmLocalizedText[];
  license: { name: string; url: string };
  /** The credit shown beside the player, as the licensor asks for it. */
  attribution: string;
  /** Where the original file is published. */
  sourceUrl: string;
  /** Who holds its rights (the credit line under its title: `Kuman Pictures · CC BY 3.0`). */
  rightsHolder: string;
  /** Its subtitle tracks, one per language. */
  subtitles: FilmSubtitle[];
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

/** `GET /watch/films`: the browse page, for the reader's country. */
export interface FilmCatalogResponse {
  /** The hero: the first featured film the reader may watch. */
  featured?: CatalogFilm;
  rows: FilmCatalogRow[];
}

/** `GET /watch/films/:slug` answered 451: the film exists, and the reader's country may not show it. */
export interface FilmBlockedResponse {
  error: 'unavailable_in_country';
  slug: string;
  title: string;
}

/**
 * Whether a `/watch/<id>` address names a film rather than a post: a film's slug is lowercase
 * words joined by hyphens with at least one letter past `f` (`post_films_slug_check` holds it), so
 * it never reads as a post's id, whatever spelling Oxy's ids take.
 */
export function isFilmSlug(value: string): boolean {
  return value.length <= 80 && /^[a-z0-9]+(-[a-z0-9]+)*$/.test(value) && /[g-z]/.test(value);
}
