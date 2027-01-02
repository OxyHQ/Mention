/**
 * Mention Watch's film catalog: what the browse page and a film's page show, for the reader's
 * country (docs/film-catalog.md).
 *
 * A catalog film is a post of the official account (type `film`, visibility `catalog`) with a
 * row in `post_films`. Its files are its post's media, in that account's Oxy Files, resolved
 * through the same resolver every post's media goes through (`resolveMediaItems`). Watch
 * serves only finished HLS streams for catalog video.
 *
 * Geo-blocking (`filmAvailability.ts`): a film with no `allowed_countries` (null or empty) is shown
 * worldwide; otherwise only where the reader's country (Cloudflare's `CF-IPCountry`, `readerCountry`)
 * is one of them. A reader whose country is unknown (no proof, `XX`, Tor) is shown the worldwide
 * films only.
 *
 * Age: a signed-in minor (their Oxy age band, oxy ADR 0067) is shown only the titles rated for
 * their age (`filmRatingAllowed`); an unrated title never. Everyone else sees every title, an
 * adults-only one behind its 18+ cover. A reader is either shown a title everywhere (the rows, its
 * page, their history) or nowhere ({@link filmShownTo}). Oxy is asked for the band when a film is
 * read ({@link knownCatalogReader}); when it cannot answer, no film is shown.
 *
 * Audio language: browse and search list only the titles a reader can follow, one whose audio
 * (its own or a dub) is in a language they understand, or one with no dialogue (`zxx`)
 * ({@link filmListedFor}). It decides what is listed, never what may be opened: a film's page, its
 * post and the reader's history ignore it, so a shared link always opens.
 */

import { and, eq, getTableColumns, inArray, type SQL, sql } from 'drizzle-orm';
import type {
  CatalogFilm,
  CatalogFilmDetail,
  FilmArtworkEventRequest,
  FilmBackdropVariant,
  FilmCatalogResponse,
  FilmCatalogRow,
  FilmCatalogSection,
  FilmImage,
  FilmAudioTrack,
  FilmIntro,
  FilmLocalizedText,
  FilmTitleLogo,
  FilmSearchResponse,
  FilmVideo,
  MediaItem,
} from '@mention/shared-types';
import {
  filmCategories,
  filmRatingAllowed,
  isFilmSlug,
  FILM_ARTWORK_EVENTS,
  FILM_ARTWORK_SURFACES,
  WATCH_CATALOG_CATEGORIES,
} from '@mention/shared-types/film';
import { config } from '../../config';
import { type DatabaseOrTransaction, getDb } from '../../db/postgres';
import { loadPostRecords } from '../../db/posts/postRepository';
import type { PostRecord } from '../../db/posts/postRecord';
import { filmArtworkStats, filmSeries, postFilms } from '../../db/schema/films';
import { posts } from '../../db/schema/posts';
import type { ViewerAge } from '../../middleware/viewerAge';
import { ageBandOf } from '../../utils/ageBand';
import { oxyCdnUrlClient } from '../../utils/oxyCdnUrlClient';
import { resolveMediaItems, resolveMediaRef } from '../../utils/mediaResolver';
import { readerCountry } from '../../utils/readerCountry';
import { filmAllowedIn, isCountryLimited } from './filmAvailability';
import { filmArtworkMayBeAltered } from './filmLicense';
import { hlsLadderFinished } from './filmLadder';
import { filmPermissionsOf } from './filmPermissions';

/** The ISO 639-2 tag of a film with no dialogue: every reader understands it. */
export const NO_DIALOGUE = 'zxx';

/**
 * Every language a film can be heard in, as base tags (`es` of `es-419`): its own audio's
 * (`spokenAudioLanguages`) and its dubs' (`audioTracks`), in that order, without repeats.
 */
export function filmAudioLanguages(
  film: Pick<PostFilmRow, 'spokenAudioLanguages' | 'audioTracks'>,
): string[] {
  const tags = [
    ...(film.spokenAudioLanguages ?? []),
    ...(film.audioTracks ?? []).map((track) => track.language),
  ];
  return [...new Set(tags.flatMap((tag) => languageBase(tag) || []))];
}

/**
 * Whether browse and search list a film for a reader who understands `languages` (any tags, most
 * preferred first): one of its audio languages is one of theirs, or it has no dialogue. A reader
 * whose languages are not known (none) is listed every film. This is a listing rule only: a film's
 * page, its post and the reader's history never ask it, so a shared link always opens.
 */
export function filmAudioShownTo(
  film: Pick<PostFilmRow, 'spokenAudioLanguages' | 'audioTracks'>,
  languages: readonly string[] | undefined,
): boolean {
  const understood = new Set((languages ?? []).flatMap((tag) => languageBase(tag) || []));
  if (understood.size === 0) return true;
  const audio = filmAudioLanguages(film);
  return audio.includes(NO_DIALOGUE) || audio.some((tag) => understood.has(tag));
}

export type PostFilmRow = typeof postFilms.$inferSelect;

/** An episode's series, as its card and page name it. */
export interface CatalogSeries {
  id: string;
  title: string;
}

/** A published film: its film block and its post, and an episode's series. */
export interface CatalogEntry {
  film: PostFilmRow;
  post: PostRecord;
  series?: CatalogSeries | null;
  /**
   * Whether the trailer's ladder is finished (`filmLadder.ts`); false: the card and the page carry no
   * trailer yet. Absent (an entry built by hand): as the stamp says.
   */
  trailerFinished?: boolean;
}

/** Who is asking, known: their country (null: unknown) and their Oxy age band (undefined: unknown). */
export interface KnownCatalogReader {
  country: string | null;
  ageBand?: string;
  /**
   * The languages they understand, most preferred first; only browse and search read them
   * ({@link filmAudioShownTo}). None: not known, every title is listed.
   */
  audioLanguages?: readonly string[];
}

/**
 * Who is asking, as a request hands it on: a band Oxy has yet to be asked for is a function
 * ({@link ViewerAge}), which no rule below takes, so none can read it as "no age".
 * {@link knownCatalogReader} asks for it.
 */
export type CatalogReader = Omit<KnownCatalogReader, 'ageBand'> & {
  ageBand?: string | ViewerAge;
};

/** Who a request is: Cloudflare's `CF-IPCountry` and, signed in, the Oxy age band of its user. */
export function catalogReader(req: {
  headers?: Readonly<Record<string, string | readonly string[] | undefined>>;
  user?: unknown;
  viewerAge?: ViewerAge;
}): CatalogReader {
  const ageBand = ageBandOf(req.user as Record<string, unknown> | undefined) ?? req.viewerAge;
  return { country: readerCountry(req.headers?.['cf-ipcountry']), ...(ageBand ? { ageBand } : {}) };
}

/** `reader` with their age band read from Oxy when it has yet to be. Rejects when Oxy cannot say. */
export async function knownCatalogReader(reader: CatalogReader): Promise<KnownCatalogReader> {
  const ageBand = typeof reader.ageBand === 'function' ? await reader.ageBand() : reader.ageBand;
  return { ...reader, ageBand };
}

/**
 * Whether a title may be shown to a reader at all: its countries and its age rating. Its audio
 * languages never decide it ({@link filmListedFor} adds them for browse and search).
 */
export function filmShownTo(
  film: Pick<PostFilmRow, 'allowedCountries' | 'ageRating'>,
  reader: KnownCatalogReader,
): boolean {
  return (
    filmAllowedIn(film.allowedCountries, reader.country) &&
    filmRatingAllowed(film.ageRating, reader.ageBand)
  );
}

/** Whether browse and search list a title for a reader: shown to them, in a language they understand. */
export function filmListedFor(film: PostFilmRow, reader: KnownCatalogReader): boolean {
  return filmShownTo(film, reader) && filmAudioShownTo(film, reader.audioLanguages);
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

/**
 * Which of these posts are published films this reader may be shown ({@link filmShownTo}): the
 * catalog films the post API reads and acts on as any post (`postHydration/readability.ts`). A
 * draft film, and a film the reader's country or age does not allow, is not among them.
 */
export async function readableCatalogFilmIds(
  postIds: readonly string[],
  reader: CatalogReader,
  db: DatabaseOrTransaction = getDb(),
): Promise<string[]> {
  return [...(await readableCatalogFilms(postIds, reader, db)).keys()];
}

/**
 * {@link readableCatalogFilmIds} with each film's slug, by post id: what a post of a film is called
 * by in the app (`HydratedPostSummary.film`), so it opens at its one page, `/watch/<id>`.
 */
export async function readableCatalogFilms(
  postIds: readonly string[],
  reader: CatalogReader,
  db: DatabaseOrTransaction = getDb(),
): Promise<Map<string, string>> {
  const facts = await readableCatalogFilmFacts(postIds, reader, db);
  return new Map([...facts].map(([postId, film]) => [postId, film.slug]));
}

/** What a hydrated post of a readable catalog film carries: its slug and, under a NoDerivatives license, its original artwork. */
export interface ReadableCatalogFilm {
  slug: string;
  /**
   * Its original artwork's file id (its backdrop, else its poster: `filmOriginalArtwork`) when its
   * imagery may not be altered (`filmArtworkMayBeAltered`); null for every other film.
   */
  originalArtworkFileId: string | null;
}

/** {@link readableCatalogFilms} with each film's {@link ReadableCatalogFilm} facts. */
export async function readableCatalogFilmFacts(
  postIds: readonly string[],
  reader: CatalogReader,
  db: DatabaseOrTransaction = getDb(),
): Promise<Map<string, ReadableCatalogFilm>> {
  if (!postIds.length) return new Map();
  const rows = await db
    .select({
      postId: postFilms.postId,
      slug: postFilms.slug,
      allowedCountries: postFilms.allowedCountries,
      ageRating: postFilms.ageRating,
      licenseId: postFilms.licenseId,
      licenseName: postFilms.licenseName,
      licenseUrl: postFilms.licenseUrl,
      allowsDerivatives: postFilms.allowsDerivatives,
      backdropFileId: postFilms.backdropFileId,
      posterFileId: postFilms.posterFileId,
    })
    .from(postFilms)
    .innerJoin(posts, eq(posts.id, postFilms.postId))
    .where(and(publishedFilmSql(), inArray(postFilms.postId, [...postIds])));
  if (!rows.length) return new Map();
  const known = await knownCatalogReader(reader);
  const shown = rows.filter((row) => filmShownTo(row, known));
  // A post that opens at the film's page is a film only once that page is served: a film whose ladder is
  // still partly stored is a post nobody can open yet, not a redirect to a page that answers 404.
  const ready = shown.length
    ? new Set(
        (await readPublishedEntries({ postIds: shown.map((row) => row.postId) })).map(
          (entry) => entry.film.postId,
        ),
      )
    : new Set<string>();
  return new Map(
    shown
      .filter((row) => ready.has(row.postId))
      .map((row) => [
        row.postId,
        {
          slug: row.slug,
          originalArtworkFileId: filmArtworkMayBeAltered(row)
            ? null
            : (row.backdropFileId ?? row.posterFileId),
        },
      ]),
  );
}

/** The films of the catalog ({@link publishedFilmSql}), by slug, by id or by post id when asked. */
async function readPublishedEntries(
  filter: { slug?: string; id?: string; postIds?: readonly string[] } = {},
): Promise<CatalogEntry[]> {
  const rows = await getDb()
    .select({ film: FILM_COLUMNS, seriesTitle: filmSeries.title })
    .from(postFilms)
    .innerJoin(posts, eq(posts.id, postFilms.postId))
    .leftJoin(filmSeries, eq(filmSeries.id, postFilms.seriesId))
    .where(
      and(
        publishedFilmSql(),
        ...(filter.slug ? [eq(postFilms.slug, filter.slug)] : []),
        ...(filter.id ? [eq(postFilms.postId, filter.id)] : []),
        ...(filter.postIds ? [inArray(postFilms.postId, [...filter.postIds])] : []),
      ),
    );
  if (!rows.length) return [];
  const records = await loadPostRecords(rows.map((row) => row.film.postId));
  const byId = new Map(records.map((record) => [record.id, record]));
  const stamped = rows.flatMap(({ film, seriesTitle }) => {
    const post = byId.get(film.postId);
    if (!post) return [];
    const series = film.seriesId && seriesTitle ? { id: film.seriesId, title: seriesTitle } : null;
    const entry = { film, post, series };
    // A film is the catalog's only once its stream is ready, whatever reads it: a card, a search hit, the
    // sitemap and its page then agree (before, a seeded film was listed while its page answered 404).
    return filmStreamReady(entry) ? [entry] : [];
  });
  // Ready is the whole ladder, not the first rung Oxy stamps (`filmLadder.ts`): asked of the CDN, once
  // per address and in parallel, so a film joins the catalog when its last rung is stored.
  const finished = await Promise.all(
    stamped.map(async (entry): Promise<CatalogEntry | null> => {
      const feature = filmVideo(entry.post, entry.film.videoFileId);
      if (!feature?.hlsUrl || !(await hlsLadderFinished(feature.hlsUrl))) return null;
      const trailer = filmVideo(entry.post, entry.film.trailerFileId);
      return {
        ...entry,
        trailerFinished: !trailer?.hlsUrl || (await hlsLadderFinished(trailer.hlsUrl)),
      };
    }),
  );
  return finished.filter((entry): entry is CatalogEntry => entry !== null);
}

/**
 * Whether a film's stream is stamped (its page is served only then, see {@link toCatalogFilmDetail}).
 * A stamp is the first rung: {@link readPublishedEntries} also asks that the ladder be whole.
 */
export function filmStreamReady(entry: Pick<CatalogEntry, 'film' | 'post'>): boolean {
  return filmVideo(entry.post, entry.film.videoFileId) !== undefined;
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

/**
 * One published film by its id (its public address, `/watch/<id>`) or by its slug (the address
 * links shared before the id carry, and older apps still ask for), read fresh. A slug has a letter
 * past `f` and an id never does (`isFilmSlug`), so one string names at most one film.
 */
export async function publishedFilm(key: string): Promise<CatalogEntry | null> {
  const [entry] = await readPublishedEntries(isFilmSlug(key) ? { slug: key } : { id: key });
  return entry ?? null;
}

/** The published films among `postIds` that `reader` may be shown, by post id (a history's films). */
export async function catalogFilmsForReader(
  postIds: readonly string[],
  reader: CatalogReader,
  language?: string,
): Promise<Map<string, CatalogFilm>> {
  if (!postIds.length) return new Map();
  const entries = await readPublishedEntries({ postIds });
  if (!entries.length) return new Map();
  const known = await knownCatalogReader(reader);
  return new Map(
    entries
      .filter((entry) => filmShownTo(entry.film, known))
      .map((entry) => [entry.film.postId, toCatalogFilm(entry, language)]),
  );
}

/**
 * The id of the PUBLISHED film at `slug` ({@link publishedFilmSql}): where the address a link was
 * shared with goes. Null for a draft and for a slug no film has.
 */
export async function publishedFilmIdOfSlug(slug: string): Promise<string | null> {
  const [row] = await getDb()
    .select({ id: postFilms.postId })
    .from(postFilms)
    .innerJoin(posts, eq(posts.id, postFilms.postId))
    .where(and(eq(postFilms.slug, slug), publishedFilmSql()))
    .limit(1);
  return row?.id ?? null;
}

/**
 * Whether `postId` is a PUBLISHED catalog film's post whose page is served (its stream is whole,
 * {@link readPublishedEntries}): false for a draft, for a film still encoding and for any other post.
 */
export async function isPublishedFilmPost(postId: string): Promise<boolean> {
  return (await readPublishedEntries({ id: postId })).length > 0;
}

/**
 * A film's page, `https://mention.org/watch/<id>`. Its id is its post's, a UUID that never changes
 * (the seed writes a film once and updates it in place), unlike its slug, which names it for people.
 */
export function filmPageUrl(id: string): string {
  return `${config.web.origin}/watch/${encodeURIComponent(id)}`;
}

/** A language tag's base, lowercase: `es` of `es-ES`. */
export function languageBase(language?: string): string | undefined {
  return language?.toLowerCase().split(/[-_]/)[0];
}

/** The synopsis in `language` (its base, `es` of `es-ES`), else English, else the first written. */
export function synopsisIn(texts: readonly FilmLocalizedText[], language?: string): string {
  const base = languageBase(language);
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
  if (item?.type !== 'image') return undefined;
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
  // Catalog responses and the public page's metadata only advertise the finished
  // stream. Never use the stored original as a fallback while a transcode is pending.
  if (!item?.hlsUrl) return undefined;
  return {
    url: item.hlsUrl,
    hlsUrl: item.hlsUrl,
    mime: 'application/vnd.apple.mpegurl',
    ...(item.posterUrl ? { posterUrl: item.posterUrl } : {}),
    ...(item.durationSec ? { durationSec: item.durationSec } : {}),
    ...(item.width ? { width: item.width } : {}),
    ...(item.height ? { height: item.height } : {}),
  };
}

/**
 * A film's title logos whose file is one of its post's media, the original's (`titleLogoFileId`)
 * first. An adapted logo is shown only when the film's license allows derivatives.
 */
function filmTitleLogos({ film, post }: CatalogEntry): (FilmTitleLogo & { fileId: string })[] {
  const logos = (film.titleLogos ?? []).flatMap((logo) => {
    if (logo.source === 'adapted' && !filmArtworkMayBeAltered(film)) return [];
    const image = filmImage(post, logo.fileId);
    if (!image) return [];
    const { fileId, language, title, alt, source, credit } = logo;
    return [{ fileId, language, title, alt, source, image, ...(credit ? { credit } : {}) }];
  });
  return logos.sort(
    (a, b) => Number(b.fileId === film.titleLogoFileId) - Number(a.fileId === film.titleLogoFileId),
  );
}

/** A film's backdrop pool, each variant whose file is one of its post's media. */
function filmBackdrops({ film, post }: CatalogEntry): FilmBackdropVariant[] {
  return (film.backdropPool ?? []).flatMap((variant) => {
    const image = filmImage(post, variant.fileId);
    return image ? [{ key: variant.key, image }] : [];
  });
}

/** The title logo a reader is shown: their language's, else the original's. */
function shownTitleLogo(entry: CatalogEntry, language?: string) {
  const logos = filmTitleLogos(entry);
  return (
    logos.find((item) => item.language === languageBase(language)) ??
    logos.find((item) => item.fileId === entry.film.titleLogoFileId)
  );
}

/** A film as a card or the hero draws it. */
export function toCatalogFilm(entry: CatalogEntry, language?: string): CatalogFilm {
  const { film, post, series } = entry;
  // A film whose license allows no derivatives shows its original artwork everywhere: its backdrop (a
  // whole frame or the producers' still) stands in for its poster (a crop) and its card art.
  const permissions = filmPermissionsOf(film);
  const noDerivatives = !permissions.allowsDerivatives;
  const backdrop = filmImage(post, film.backdropFileId);
  const poster = noDerivatives
    ? (backdrop ?? filmImage(post, film.posterFileId))
    : filmImage(post, film.posterFileId);
  const logos = filmTitleLogos(entry);
  // The reader's language's logo, else the original's.
  const logo = shownTitleLogo(entry, language);
  const titleLogo = logo?.image ?? filmImage(post, film.titleLogoFileId);
  const backdrops = filmBackdrops(entry);
  const trailer = entry.trailerFinished === false ? undefined : filmVideo(post, film.trailerFileId);
  const cardLandscape = noDerivatives ? undefined : filmImage(post, film.cardLandscapeFileId);
  const cardPortrait = noDerivatives ? undefined : filmImage(post, film.cardPortraitFileId);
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
    ...(series
      ? {
          series: {
            id: series.id,
            title: series.title,
            ...(film.seasonNumber ? { season: film.seasonNumber } : {}),
            ...(film.episodeNumber ? { episode: film.episodeNumber } : {}),
          },
        }
      : {}),
    ...(poster ? { poster } : {}),
    ...(backdrop ? { backdrop } : {}),
    ...(titleLogo ? { titleLogo } : {}),
    ...(titleLogo && logo ? { titleLogoAlt: logo.alt } : {}),
    ...(logos.length ? { titleLogos: logos.map(({ fileId: _, ...item }) => item) } : {}),
    ...(backdrops.length ? { backdrops } : {}),
    ...(film.logoPosition ? { logoPosition: film.logoPosition } : {}),
    ...(film.logoScale ? { logoScale: film.logoScale } : {}),
    ...(film.logoInk ? { logoInk: film.logoInk } : {}),
    ...(trailer ? { trailer } : {}),
    ...(cardLandscape ? { cardLandscape } : {}),
    ...(cardPortrait ? { cardPortrait } : {}),
    spokenAudioLanguages: filmAudioLanguages(film),
    url: filmPageUrl(film.postId),
    ...(noDerivatives ? { noDerivatives: true } : {}),
    permissions,
  };
}

/** A film's page, or null when its feature is withheld or the stream is not ready. */
export function toCatalogFilmDetail(
  entry: CatalogEntry,
  language?: string,
): CatalogFilmDetail | null {
  const video = filmVideo(entry.post, entry.film.videoFileId);
  if (!video) return null;
  const { film } = entry;
  // The credit of the logo the page shows (`FilmLogoCredit`), beside the film's own.
  const logoCredit = shownTitleLogo(entry, language)?.credit;
  return {
    ...toCatalogFilm(entry, language),
    video,
    synopses: film.synopsis,
    license: { name: film.licenseName, url: film.licenseUrl },
    attribution: film.attribution,
    ...(logoCredit ? { titleLogoCredit: logoCredit } : {}),
    sourceUrl: film.rightsSourceUrl,
    rightsHolder: film.rightsHolder ?? film.rightsLicensor,
    subtitles: (film.subtitles ?? []).map((track) => ({
      language: track.language,
      label: track.label,
      url: filmSubtitleUrl(film.postId, track.language),
      credit: track.credit,
      // A translation Mention made credits its own page, stored with the address it had under its slug.
      creditUrl:
        track.creditUrl === filmPageUrl(film.slug) ? filmPageUrl(film.postId) : track.creditUrl,
      license: { name: track.licenseName, url: track.licenseUrl },
      ...(track.translated ? { translated: true } : {}),
    })),
    ...filmAudioTracks(film),
    ...filmIntro(film),
  };
}

/** A film's audio tracks as the page states them, when it has two or more (one is nothing to choose). */
export function filmAudioTracks(
  film: Pick<PostFilmRow, 'audioTracks'>,
): { audioTracks: FilmAudioTrack[] } | Record<string, never> {
  const tracks = film.audioTracks;
  if (!tracks || tracks.length < 2) return {};
  return {
    audioTracks: tracks.map((track) => ({
      language: track.language,
      label: track.label,
      kind: track.kind,
      original: track.original,
      credit: track.credit,
      creditUrl: track.creditUrl,
      license: { name: track.licenseName, url: track.licenseUrl },
    })),
  };
}

/** A film's intro window, only when both ends are known and it ends after it starts. */
export function filmIntro(
  film: Pick<PostFilmRow, 'introStart' | 'introEnd'>,
): { intro: FilmIntro } | Record<string, never> {
  const { introStart: startSec, introEnd: endSec } = film;
  if (startSec === null || endSec === null || !(startSec >= 0 && endSec > startSec)) return {};
  return { intro: { startSec, endSec } };
}

/** Where Mention serves a film's subtitle track: on the web origin, so the player reads it as its own. */
export function filmSubtitleUrl(id: string, language: string): string {
  return `${filmPageUrl(id)}/subtitles/${encodeURIComponent(language)}.vtt`;
}

/** A film's subtitle track as a reader is given it: its WebVTT and whether the film is shown in some countries only. */
export interface FilmSubtitleTrack {
  vtt: string;
  /** The answer is this reader's own: no cache shared with another country may keep it. */
  countryLimited: boolean;
}

/**
 * A published film's subtitle track in `language` (its BCP 47 tag, any case) for a reader in
 * `country` (a proven one, `readerCountry`; null: unknown), or null: no such film or track, and a
 * film the reader's country may not be shown answers exactly as one with no such track, so the
 * address names nothing. The text is the film's dialogue, so it is held to the film's countries.
 */
export async function filmSubtitle(
  id: string,
  language: string,
  country: string | null,
): Promise<FilmSubtitleTrack | null> {
  const wanted = language.toLowerCase();
  const [row] = await getDb()
    .select({
      allowedCountries: postFilms.allowedCountries,
      vtt: sql<
        string | null
      >`(select track ->> 'vtt' from jsonb_array_elements(${postFilms.subtitles}) as track where lower(track ->> 'language') = ${wanted} limit 1)`,
    })
    .from(postFilms)
    .innerJoin(posts, eq(posts.id, postFilms.postId))
    .where(and(publishedFilmSql(), eq(postFilms.postId, id)))
    .limit(1);
  if (!row?.vtt || !filmAllowedIn(row.allowedCountries, country)) return null;
  return { vtt: row.vtt, countryLimited: isCountryLimited(row.allowedCountries) };
}

/** The hero first, then by year (newest first), then by title. */
function catalogOrder(a: PostFilmRow, b: PostFilmRow): number {
  const rank =
    (a.featuredRank ?? Number.MAX_SAFE_INTEGER) - (b.featuredRank ?? Number.MAX_SAFE_INTEGER);
  if (rank !== 0) return rank;
  if (a.year !== b.year) return b.year - a.year;
  return a.title.localeCompare(b.title);
}

/** An episode's place in its series: season, then number (a season-less episode first). */
function episodeOrder(a: PostFilmRow, b: PostFilmRow): number {
  return (
    (a.seasonNumber ?? 0) - (b.seasonNumber ?? 0) || (a.episodeNumber ?? 0) - (b.episodeNumber ?? 0)
  );
}

/**
 * The catalog's sections (`WATCH_CATALOG_CATEGORIES`), each with its titles in catalog order; a
 * series stands once in its section, as its first episode the reader may watch, and an episode
 * counts toward Kids by its own rating. A section with no title is left out.
 */
export function catalogSections(
  shown: readonly CatalogEntry[],
  language?: string,
): FilmCatalogSection[] {
  const firstEpisodes = new Map<string, CatalogEntry>();
  for (const entry of shown) {
    const seriesId = entry.film.seriesId;
    if (entry.film.kind !== 'episode' || !seriesId) continue;
    const known = firstEpisodes.get(seriesId);
    if (!known || episodeOrder(entry.film, known.film) < 0) firstEpisodes.set(seriesId, entry);
  }
  const listed = shown.filter(
    (entry) =>
      entry.film.kind !== 'episode' || firstEpisodes.get(entry.film.seriesId ?? '') === entry,
  );
  return WATCH_CATALOG_CATEGORIES.flatMap((category): FilmCatalogSection[] => {
    const films = listed
      .filter((entry) => filmCategories(entry.film).includes(category))
      .map((entry) => toCatalogFilm(entry, language));
    return films.length ? [{ category, films }] : [];
  });
}

/**
 * The browse page for `reader`: the hero (the first featured film they may watch), a row per
 * kind (movies, then shorts), a row per genre (the fullest first) and the catalog's sections. Only
 * the titles their country and age allow, in a language they understand ({@link filmListedFor});
 * when none is, every title their country and age allow, rather than an empty page.
 */
export function buildCatalog(
  entries: readonly CatalogEntry[],
  reader: KnownCatalogReader,
  language?: string,
): FilmCatalogResponse {
  const allowed = entries.filter((entry) => filmShownTo(entry.film, reader));
  const understood = allowed.filter((entry) => filmAudioShownTo(entry.film, reader.audioLanguages));
  const shown = (understood.length ? understood : allowed).sort((a, b) =>
    catalogOrder(a.film, b.film),
  );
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
  // A genre row lists films; a series stands in the sections, never once per episode.
  for (const entry of shown.filter((shownEntry) => shownEntry.film.kind !== 'episode')) {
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
  return {
    ...(featured ? { featured: toCatalogFilm(featured, language) } : {}),
    rows,
    sections: catalogSections(shown, language),
  };
}

/** The event a request names, or null when it is not one. */
export function artworkEventOf(body: unknown): FilmArtworkEventRequest | null {
  const { event, surface, artwork } = (body ?? {}) as Record<string, unknown>;
  if (!FILM_ARTWORK_EVENTS.includes(event as never)) return null;
  if (!FILM_ARTWORK_SURFACES.includes(surface as never)) return null;
  if (typeof artwork !== 'string' || !/^[a-z0-9-]{1,32}$/.test(artwork)) return null;
  return { event, surface, artwork } as FilmArtworkEventRequest;
}

/** Today's UTC day, as the artwork stats key it. */
function utcDay(now: Date): string {
  return now.toISOString().slice(0, 10);
}

/**
 * Counts one artwork event of a published film (named by its id or its slug): its backdrop variant,
 * where it was shown, and whether the card was opened or the film played. False when no published
 * film has that id or slug or its pool has no such variant (nothing is counted).
 */
export async function recordFilmArtworkEvent(
  key: string,
  event: FilmArtworkEventRequest,
  now = new Date(),
): Promise<boolean> {
  const [film] = await getDb()
    .select({ postId: postFilms.postId, backdropPool: postFilms.backdropPool })
    .from(postFilms)
    .innerJoin(posts, eq(posts.id, postFilms.postId))
    .where(and(eq(isFilmSlug(key) ? postFilms.slug : postFilms.postId, key), publishedFilmSql()))
    .limit(1);
  if (!film?.backdropPool?.some((variant) => variant.key === event.artwork)) return false;
  await getDb()
    .insert(filmArtworkStats)
    .values({
      filmPostId: film.postId,
      day: utcDay(now),
      artworkKey: event.artwork,
      surface: event.surface,
      event: event.event,
      count: 1,
    })
    .onConflictDoUpdate({
      target: [
        filmArtworkStats.filmPostId,
        filmArtworkStats.day,
        filmArtworkStats.artworkKey,
        filmArtworkStats.surface,
        filmArtworkStats.event,
      ],
      set: { count: sql`${filmArtworkStats.count} + 1` },
    });
  return true;
}

/** The most films one search answers with. */
export const FILM_SEARCH_LIMIT = 30;

/** Words as a search compares them: lowercase, without accents, letters and digits only. */
export function filmSearchWords(text: string): string[] {
  return text
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word.length > 0);
}

/** Whether every word typed begins one of `words` (`dom` finds "Dominion", `sci fi` "science-fiction"). */
function matchesAll(typed: readonly string[], words: readonly string[]): boolean {
  return typed.every((part) => words.some((word) => word.startsWith(part)));
}

/**
 * The titles `reader` may watch in a language they understand ({@link filmListedFor}) that match `query`,
 * in their language: every word typed begins a word of the title, director, kind, genres or its
 * synopsis in any language it is written in. A series' episodes are left out (the series stands in
 * the catalog's sections). The titles whose title matches come first, then the rest; each group
 * in the catalog's order. Nothing typed is no title.
 */
export function searchCatalog(
  entries: readonly CatalogEntry[],
  query: string,
  reader: KnownCatalogReader,
  language?: string,
  limit = FILM_SEARCH_LIMIT,
): FilmSearchResponse {
  const typed = filmSearchWords(query);
  if (!typed.length) return { films: [] };
  const shown = entries
    .filter((entry) => entry.film.kind !== 'episode' && filmListedFor(entry.film, reader))
    .sort((a, b) => catalogOrder(a.film, b.film));
  const byTitle: CatalogEntry[] = [];
  const byRest: CatalogEntry[] = [];
  for (const entry of shown) {
    const { film } = entry;
    if (matchesAll(typed, filmSearchWords(film.title))) {
      byTitle.push(entry);
      continue;
    }
    const about = [
      film.title,
      film.director,
      film.kind,
      ...film.genres,
      ...film.synopsis.map((text) => text.text),
    ];
    if (matchesAll(typed, filmSearchWords(about.join(' ')))) byRest.push(entry);
  }
  return {
    films: [...byTitle, ...byRest].slice(0, limit).map((entry) => toCatalogFilm(entry, language)),
  };
}
