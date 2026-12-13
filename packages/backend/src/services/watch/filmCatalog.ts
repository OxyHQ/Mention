/**
 * Mention Watch's film catalog: what the browse page and a film's page show, for the reader's
 * country (docs/film-catalog.md).
 *
 * A catalog film is a post of the official account (type `film`, visibility `catalog`) with a
 * row in `post_films`. Its files are its post's media, in that account's Oxy Files, resolved
 * through the same resolver every post's media goes through (`resolveMediaItems`): the HLS
 * ladder once Oxy has made it, the progressive file before.
 *
 * Geo-blocking: a film with `allowed_countries` null is shown worldwide; otherwise only where
 * the reader's country (Cloudflare's `CF-IPCountry`, `readerCountry`) is one of them. A reader
 * whose country is unknown (no header, `XX`, Tor) is shown the worldwide films only.
 */

import { and, eq, type SQL, getTableColumns, sql } from 'drizzle-orm';
import type {
  CatalogFilm,
  CatalogFilmDetail,
  FilmCatalogResponse,
  FilmCatalogRow,
  FilmImage,
  FilmLocalizedText,
  FilmVideo,
  MediaItem,
} from '@mention/shared-types';
import { config } from '../../config';
import { getDb } from '../../db/postgres';
import { loadPostRecords } from '../../db/posts/postRepository';
import type { PostRecord } from '../../db/posts/postRecord';
import { postFilms } from '../../db/schema/films';
import { posts } from '../../db/schema/posts';
import { oxyCdnUrlClient } from '../../utils/oxyCdnUrlClient';
import { resolveMediaItems, resolveMediaRef } from '../../utils/mediaResolver';

export type PostFilmRow = typeof postFilms.$inferSelect;

/** A published film: its film block and its post. */
export interface CatalogEntry {
  film: PostFilmRow;
  post: PostRecord;
}

/** Whether a film may be shown to a reader in `country` (null: unknown, worldwide films only). */
export function filmAllowedIn(
  allowedCountries: readonly string[] | null,
  country: string | null,
): boolean {
  if (allowedCountries === null) return true;
  if (!country) return false;
  return allowedCountries.includes(country.toUpperCase());
}

/** A published film: its block published, on a published `film` post of visibility `catalog`. */
function publishedFilmSql(): SQL {
  return and(
    eq(postFilms.catalogStatus, 'published'),
    eq(posts.type, 'film'),
    eq(posts.visibility, 'catalog'),
    eq(posts.status, 'published'),
  ) as SQL;
}

/**
 * A film's block as the catalog reads it: its subtitle tracks without their text, which only a
 * track's own address serves (a film may carry dozens).
 */
const FILM_COLUMNS = {
  ...getTableColumns(postFilms),
  subtitles: sql<
    PostFilmRow['subtitles']
  >`(select jsonb_agg(track.value - 'vtt' order by track.position) from jsonb_array_elements(${postFilms.subtitles}) with ordinality as track(value, position))`.mapWith(
    (value) => (typeof value === 'string' ? JSON.parse(value) : value),
  ),
};

/** The films of the catalog ({@link publishedFilmSql}). */
async function readPublishedEntries(slug?: string): Promise<CatalogEntry[]> {
  const rows = await getDb()
    .select({ film: FILM_COLUMNS })
    .from(postFilms)
    .innerJoin(posts, eq(posts.id, postFilms.postId))
    .where(and(publishedFilmSql(), ...(slug ? [eq(postFilms.slug, slug)] : [])));
  if (!rows.length) return [];
  const records = await loadPostRecords(rows.map((row) => row.film.postId));
  const byId = new Map(records.map((record) => [record.id, record]));
  return rows.flatMap(({ film }) => {
    const post = byId.get(film.postId);
    return post ? [{ film, post }] : [];
  });
}

/** How long one process keeps the catalog it read: a handful of rows, changed by a seed. */
const CATALOG_MEMO_MS = 60_000;
let memo: { at: number; entries: Promise<CatalogEntry[]> } | undefined;

/** Every published film, read at most once a minute per process. */
export function publishedCatalog(now = Date.now()): Promise<CatalogEntry[]> {
  if (!memo || now - memo.at > CATALOG_MEMO_MS) {
    const entries = readPublishedEntries();
    memo = { at: now, entries };
    entries.catch(() => {
      if (memo?.entries === entries) memo = undefined;
    });
  }
  return memo.entries;
}

/** One published film by its slug, read fresh. */
export async function publishedFilm(slug: string): Promise<CatalogEntry | null> {
  const [entry] = await readPublishedEntries(slug);
  return entry ?? null;
}

/**
 * The slug of a PUBLISHED film's page ({@link publishedFilmSql}); null for a draft and for any
 * other post, so nothing names a film before it is published.
 */
export async function publishedFilmSlugOfPost(postId: string): Promise<string | null> {
  const [row] = await getDb()
    .select({ slug: postFilms.slug })
    .from(postFilms)
    .innerJoin(posts, eq(posts.id, postFilms.postId))
    .where(and(eq(postFilms.postId, postId), publishedFilmSql()))
    .limit(1);
  return row?.slug ?? null;
}

/** A film's page, `https://mention.org/watch/<slug>`. */
export function filmPageUrl(slug: string): string {
  return `${config.web.origin}/watch/${encodeURIComponent(slug)}`;
}

/** The synopsis in `language` (its base, `es` of `es-ES`), else English, else the first written. */
export function synopsisIn(texts: readonly FilmLocalizedText[], language?: string): string {
  const base = language?.toLowerCase().split(/[-_]/)[0];
  return (
    texts.find((text) => text.language === base)?.text ??
    texts.find((text) => text.language === 'en')?.text ??
    texts[0]?.text ??
    ''
  );
}

function postMedia(post: PostRecord): MediaItem[] {
  return post.content.media ?? [];
}

/** A file of the film's post, resolved as any post's media is. */
function resolvedMedia(post: PostRecord, fileId: string | null): MediaItem | undefined {
  if (!fileId) return undefined;
  const item = postMedia(post).find((media) => media.id === fileId);
  if (!item) return undefined;
  return resolveMediaItems([item], { createdAt: post.createdAt })[0];
}

/** A card's rendition width: twice a 300-point card. */
const CARD_RENDITION_WIDTH = 640;

function filmImage(post: PostRecord, fileId: string | null): FilmImage | undefined {
  const item = resolvedMedia(post, fileId);
  if (!item) return undefined;
  // The file itself (never a variant wider than it); a card's 640-wide rendition only when it is wider.
  const url = resolveMediaRef(item.id).url || item.url;
  if (!url) return undefined;
  const thumbUrl =
    item.width && item.width > CARD_RENDITION_WIDTH
      ? oxyCdnUrlClient.assets.publicUrl(item.id, `w${CARD_RENDITION_WIDTH}`)
      : url;
  return {
    url,
    thumbUrl,
    ...(item.width && item.height ? { width: item.width, height: item.height } : {}),
  };
}

function filmVideo(post: PostRecord, fileId: string | null): FilmVideo | undefined {
  const item = resolvedMedia(post, fileId);
  if (!item?.url) return undefined;
  return {
    url: item.url,
    ...(item.hlsUrl ? { hlsUrl: item.hlsUrl } : {}),
    ...(item.posterUrl ? { posterUrl: item.posterUrl } : {}),
    ...(item.durationSec ? { durationSec: item.durationSec } : {}),
    ...(item.width ? { width: item.width } : {}),
    ...(item.height ? { height: item.height } : {}),
    ...(item.mime ? { mime: item.mime } : {}),
  };
}

/** A film as a card or the hero draws it. */
export function toCatalogFilm({ film, post }: CatalogEntry, language?: string): CatalogFilm {
  const poster = filmImage(post, film.posterFileId);
  const backdrop = filmImage(post, film.backdropFileId);
  const titleLogo = filmImage(post, film.titleLogoFileId);
  const trailer = filmVideo(post, film.trailerFileId);
  const cardLandscape = filmImage(post, film.cardLandscapeFileId);
  const cardPortrait = filmImage(post, film.cardPortraitFileId);
  return {
    id: film.postId,
    slug: film.slug,
    kind: film.kind,
    title: film.title,
    synopsis: synopsisIn(film.synopsis, language),
    year: film.year,
    runtimeMinutes: film.runtimeMinutes,
    director: film.director,
    genres: film.genres,
    ...(film.ageRating ? { ageRating: film.ageRating } : {}),
    ...(film.sensitiveContent ? { sensitiveContent: true } : {}),
    ...(poster ? { poster } : {}),
    ...(backdrop ? { backdrop } : {}),
    ...(titleLogo ? { titleLogo } : {}),
    ...(film.logoPosition ? { logoPosition: film.logoPosition } : {}),
    ...(film.logoScale ? { logoScale: film.logoScale } : {}),
    ...(trailer ? { trailer } : {}),
    ...(cardLandscape ? { cardLandscape } : {}),
    ...(cardPortrait ? { cardPortrait } : {}),
    url: filmPageUrl(film.slug),
  };
}

/** A film's page, or null when its feature cannot be played (its file withheld). */
export function toCatalogFilmDetail(
  entry: CatalogEntry,
  language?: string,
): CatalogFilmDetail | null {
  const video = filmVideo(entry.post, entry.film.videoFileId);
  if (!video) return null;
  const { film } = entry;
  return {
    ...toCatalogFilm(entry, language),
    video,
    synopses: film.synopsis,
    license: { name: film.licenseName, url: film.licenseUrl },
    attribution: film.attribution,
    sourceUrl: film.rightsSourceUrl,
    rightsHolder: film.rightsHolder ?? film.rightsLicensor,
    subtitles: (film.subtitles ?? []).map((track) => ({
      language: track.language,
      label: track.label,
      url: filmSubtitleUrl(film.slug, track.language),
      credit: track.credit,
      creditUrl: track.creditUrl,
      license: { name: track.licenseName, url: track.licenseUrl },
      ...(track.translated ? { translated: true } : {}),
    })),
  };
}

/** Where Mention serves a film's subtitle track: on the web origin, so the player reads it as its own. */
export function filmSubtitleUrl(slug: string, language: string): string {
  return `${config.web.origin}/watch/${encodeURIComponent(slug)}/subtitles/${encodeURIComponent(language)}.vtt`;
}

/** A published film's subtitle track in `language` (its BCP 47 tag, any case), or null. */
export async function filmSubtitle(slug: string, language: string): Promise<string | null> {
  const wanted = language.toLowerCase();
  const [row] = await getDb()
    .select({
      vtt: sql<
        string | null
      >`(select track ->> 'vtt' from jsonb_array_elements(${postFilms.subtitles}) as track where lower(track ->> 'language') = ${wanted} limit 1)`,
    })
    .from(postFilms)
    .innerJoin(posts, eq(posts.id, postFilms.postId))
    .where(and(publishedFilmSql(), eq(postFilms.slug, slug)))
    .limit(1);
  return row?.vtt ?? null;
}

/** The hero first, then by year (newest first), then by title. */
function catalogOrder(a: PostFilmRow, b: PostFilmRow): number {
  const rank =
    (a.featuredRank ?? Number.MAX_SAFE_INTEGER) - (b.featuredRank ?? Number.MAX_SAFE_INTEGER);
  if (rank !== 0) return rank;
  if (a.year !== b.year) return b.year - a.year;
  return a.title.localeCompare(b.title);
}

/**
 * The browse page for a reader in `country`: the hero (the first featured film they may
 * watch), a row per kind (movies, then shorts) and a row per genre (the fullest first).
 */
export function buildCatalog(
  entries: readonly CatalogEntry[],
  country: string | null,
  language?: string,
): FilmCatalogResponse {
  const shown = entries
    .filter((entry) => filmAllowedIn(entry.film.allowedCountries, country))
    .sort((a, b) => catalogOrder(a.film, b.film));
  const featured = shown.find((entry) => entry.film.featuredRank !== null);
  const rows: FilmCatalogRow[] = [];
  for (const kind of ['movie', 'short'] as const) {
    const films = shown.filter((entry) => entry.film.kind === kind);
    if (films.length) {
      rows.push({
        id: `kind:${kind}`,
        rowKind: 'kind',
        key: kind,
        films: films.map((entry) => toCatalogFilm(entry, language)),
      });
    }
  }
  const genres = new Map<string, CatalogEntry[]>();
  for (const entry of shown) {
    for (const genre of entry.film.genres) genres.set(genre, [...(genres.get(genre) ?? []), entry]);
  }
  for (const [genre, films] of [...genres].sort(
    ([a, x], [b, y]) => y.length - x.length || a.localeCompare(b),
  )) {
    rows.push({
      id: `genre:${genre}`,
      rowKind: 'genre',
      key: genre,
      films: films.map((entry) => toCatalogFilm(entry, language)),
    });
  }
  return { ...(featured ? { featured: toCatalogFilm(featured, language) } : {}), rows };
}
