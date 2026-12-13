/**
 * One-shot, idempotent: writes the films of Mention Watch's catalog (`services/watch/catalogFilms.ts`)
 * as posts of the official account (`OFFICIAL_CATALOG_ACCOUNT`, @mention), docs/film-catalog.md.
 *
 * For a film not in the catalog yet it downloads the film's file, cuts its 16:9 backdrop and 2:3
 * poster from frames of the film and a short muted preview (ffmpeg, in the image), stores all four
 * in @mention's Oxy Files (Mention's declared `oxy:files` for the account, ADR 0066: the large
 * upload, which resumes and deduplicates by content), then writes the film's post (type `film`,
 * visibility `catalog`, the files as its media) and its film block (`post_films`) in one
 * transaction, and asks for the media's metadata (size, duration, the HLS ladder) as any video
 * post does. For a film already there it rewrites the film block's words, credits, rights and
 * countries from the definition and refreshes the media's metadata; its files stay.
 *
 * Runnable as a one-off task of the live service (it needs the database and Oxy):
 *   bun packages/backend/dist/src/scripts/seedCatalogFilms.js                       # plan: what it would do
 *   bun packages/backend/dist/src/scripts/seedCatalogFilms.js --apply=true --confirm=seedCatalogFilms
 *   … --slug=pendatang                                                              # one film only
 *   … --operator-oxy-user-id=<id>        the person who operates @mention, on whose request the files are stored
 *   … --title-logos=<lang>:<id>:<title>,…   (with --slug) its official title logos, the original's first: they replace the
 *                                        definition's (the producer's own artwork, as published; never an adapted one)
 *   … --backdrop-pool=<key>:<id>,…        (with --slug) its backdrop pool: replaces the definition's
 *   … --video-file-id=<id> [--poster-file-id=<id>] [--backdrop-file-id=<id>] [--trailer-file-id=<id>] [--logo-file-id=<id>]
 *                                        files already in @mention's Oxy Files (with --slug): nothing is downloaded or
 *                                        uploaded; each must be @mention's own, active and of its kind, or the run stops
 *
 * Oxy acts for an account only on a person's request (ADR 0066: the principal is a personal account, and
 * when the account acted on is another one, that person holds `account:act_as` over it). @mention is not
 * a personal account, so storing in its files names the person who operates it, as the Telegram import
 * names a channel's operator; Oxy checks that they operate @mention when the upload is made.
 */

import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eq } from 'drizzle-orm';
import { PostType, PostVisibility, type MediaItem } from '@mention/shared-types';
import { connectPostgres, getDb } from '../db/postgres';
import { insertPostRecord, loadPostRecord, replacePostContent } from '../db/posts/postRepository';
import { postFilms, type StoredFilmSubtitle } from '../db/schema/films';
import {
  enqueueMediaMetadataEnrich,
  patchPostMediaMetadata,
} from '../services/media/mediaMetadataEnrichJob';
import {
  CATALOG_FILMS,
  COMMONS_TEXT_LICENSE,
  type CatalogFilmDefinition,
  type FilmTitleLogoDefinition,
} from '../services/watch/catalogFilms';
import { FILM_LICENSES, mayPublishFilm } from '../services/watch/filmLicense';
import { srtToVtt, withoutContactCues } from '../services/watch/filmSubtitles';
import pendatangKuman from '../services/watch/subtitles/pendatangKuman.json';
import pendatangMention from '../services/watch/subtitles/pendatangMention.json';
import theColorOfSpaceMention from '../services/watch/subtitles/theColorOfSpaceMention.json';
import { OFFICIAL_CATALOG_ACCOUNT } from '../services/watch/catalogPost';
import { createLargeUploadOxyClient } from '../runtime/oxyClient';
import { getServiceOxyClient } from '../utils/oxyHelpers';
import { logger } from '../utils/logger';
import { assertAdminMutationAllowed } from './lib/adminScriptSafety';
import { closeAdminScriptResources } from './lib/adminScriptLifecycle';
import { booleanArg, parseScriptArgs } from './lib/scriptArgs';

const SCRIPT_NAME = 'seedCatalogFilms';
/** Wikimedia asks automated clients to name themselves. */
const USER_AGENT = 'MentionCatalog/1.0 (https://mention.org)';

/** Run a command; its standard output, or a throw with its standard error. */
function run(command: string, args: readonly string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    child.stdout.on('data', (chunk) => {
      out += chunk;
    });
    child.stderr.on('data', (chunk) => {
      err += chunk;
    });
    child.on('error', reject);
    child.on('close', (code) =>
      code === 0
        ? resolve(out)
        : reject(new Error(`${command} exited ${code}: ${err.slice(-2000)}`)),
    );
  });
}

/** The file at `url`, streamed to `path` (never whole in memory). */
async function download(url: string, path: string): Promise<number> {
  const response = await fetch(url, { headers: { 'User-Agent': USER_AGENT }, redirect: 'follow' });
  if (!response.ok) throw new Error(`${url} answered ${response.status}`);
  await Bun.write(path, response);
  return (await stat(path)).size;
}

interface Probe {
  width: number;
  height: number;
  durationSec: number;
  /** The shape of a stored pixel (width / height); 1: square. */
  pixelAspect: number;
}

async function probe(path: string): Promise<Probe> {
  const json = JSON.parse(
    await run('ffprobe', [
      '-v',
      'error',
      '-select_streams',
      'v:0',
      '-show_entries',
      'stream=width,height,sample_aspect_ratio:format=duration',
      '-of',
      'json',
      path,
    ]),
  ) as {
    streams?: { width?: number; height?: number; sample_aspect_ratio?: string }[];
    format?: { duration?: string };
  };
  const stream = json.streams?.[0];
  const durationSec = Number(json.format?.duration);
  if (!stream?.width || !stream.height || !Number.isFinite(durationSec)) {
    throw new Error(`ffprobe could not read ${path}`);
  }
  const [num, den] = (stream.sample_aspect_ratio ?? '').split(':').map(Number);
  const pixelAspect = num && den ? num / den : 1;
  return { width: stream.width, height: stream.height, durationSec, pixelAspect };
}

/**
 * The whole film re-encoded for streaming (H.264, 8-bit), no cut: from `video`, which may be a
 * master read where it is, with its sound from `audio` when the master keeps it apart, and to
 * square pixels of `size` when given.
 */
async function encodeForStreaming(
  video: string,
  out: string,
  { size, audio }: { size?: { width: number; height: number }; audio?: string } = {},
): Promise<void> {
  const input = (from: string) => [
    ...(from.startsWith('https:')
      ? ['-reconnect', '1', '-reconnect_on_network_error', '1', '-reconnect_delay_max', '30']
      : []),
    '-i',
    from,
  ];
  await run('ffmpeg', [
    '-nostdin',
    '-loglevel',
    'error',
    '-xerror',
    ...input(video),
    ...(audio ? input(audio) : []),
    '-map',
    '0:v:0',
    '-map',
    audio ? '1:a:0' : '0:a:0?',
    ...(size ? ['-vf', `scale=${size.width}:${size.height},setsar=1`] : []),
    '-c:v',
    'libx264',
    '-preset',
    'veryfast',
    '-crf',
    '22',
    '-pix_fmt',
    'yuv420p',
    ...(audio ? ['-c:a', 'aac', '-b:a', '192k'] : ['-c:a', 'copy']),
    '-map_chapters',
    '-1',
    '-movflags',
    '+faststart',
    '-y',
    out,
  ]);
}

/**
 * The square-pixel size a source with non-square pixels (PAL DV's 720x576 at 64:45) is re-encoded
 * to, at its own height (1024x576), so no transcoder or frame cut after it can squeeze the picture.
 * Null when its pixels are square already (within the rounding a transcode leaves, under 1%).
 */
function squarePixelSize(facts: Probe): { width: number; height: number } | null {
  if (Math.abs(facts.pixelAspect - 1) <= 0.01) return null;
  return { width: Math.round((facts.width * facts.pixelAspect) / 2) * 2, height: facts.height };
}

/** The film's file as it is stored: downloaded, and re-encoded when it is a master or anamorphic. */
async function filmSource(
  film: CatalogFilmDefinition,
  dir: string,
): Promise<{ path: string; mime: string; facts: Probe }> {
  const { url, mime, master, audioUrl } = film.download;
  const encoded = join(dir, `${film.slug}-streaming.mp4`);
  if (master) {
    const expected = (await probe(url)).durationSec;
    await encodeForStreaming(url, encoded, { audio: audioUrl });
    const facts = await probe(encoded);
    if (facts.durationSec < expected - 1) {
      throw new Error(`${film.slug}: encoded ${facts.durationSec}s of a ${expected}s master`);
    }
    return { path: encoded, mime: 'video/mp4', facts };
  }
  const original = join(dir, `${film.slug}.${mime === 'video/mp4' ? 'mp4' : 'webm'}`);
  const bytes = await download(url, original);
  logger.info(`[${SCRIPT_NAME}] downloaded`, { slug: film.slug, bytes });
  const facts = await probe(original);
  const size = squarePixelSize(facts);
  if (!size) return { path: original, mime, facts };
  await encodeForStreaming(original, encoded, { size });
  return { path: encoded, mime: 'video/mp4', facts: await probe(encoded) };
}

/** The ffmpeg crop of a frame to `ratio` (width / height), centred on `centerX` (0–1). */
export function cropFilter(ratio: number, centerX = 0.5): string {
  // As wide as the frame allows at its full height, else as tall as it allows at its full width.
  const w = `min(iw\\,ih*${ratio})`;
  const h = `min(ih\\,iw/${ratio})`;
  const x = `max(0\\,min(iw-${w}\\,iw*${centerX}-${w}/2))`;
  return `crop=${w}:${h}:${x}:(ih-${h})/2`;
}

/** Frames scaled to the catalog's width, never above the film's own. */
const scaleTo = (width: number) => `scale=min(${width}\\,iw):-2`;

/** The film's artwork and preview, cut from its file into `dir`. A film with no `trailer` gets no preview. */
async function cutArtwork(source: string, dir: string, film: CatalogFilmDefinition) {
  const backdrop = join(dir, `${film.slug}-backdrop.jpg`);
  const poster = join(dir, `${film.slug}-poster.jpg`);
  const trailer = film.trailer ? join(dir, `${film.slug}-preview.mp4`) : undefined;
  const frame = (at: number, filter: string, out: string) =>
    run('ffmpeg', [
      '-nostdin',
      '-loglevel',
      'error',
      '-ss',
      String(at),
      '-i',
      source,
      '-frames:v',
      '1',
      '-vf',
      filter,
      '-q:v',
      '3',
      '-strict',
      'unofficial',
      '-y',
      out,
    ]);
  await frame(
    film.backdrop.at,
    `${cropFilter(16 / 9, film.backdrop.centerX)},${scaleTo(1920)}`,
    backdrop,
  );
  await frame(film.poster.at, `${cropFilter(2 / 3, film.poster.centerX)},${scaleTo(1000)}`, poster);
  if (!film.trailer || !trailer) return { backdrop, poster };
  // Muted (it plays on hover), H.264 so every browser and TV plays it, its start fast.
  await run('ffmpeg', [
    '-nostdin',
    '-loglevel',
    'error',
    '-ss',
    String(film.trailer.at),
    '-t',
    String(film.trailer.seconds),
    '-i',
    source,
    '-an',
    '-vf',
    `${cropFilter(16 / 9)},${scaleTo(1280)}`,
    '-c:v',
    'libx264',
    '-preset',
    'veryfast',
    '-crf',
    '25',
    '-pix_fmt',
    'yuv420p',
    '-movflags',
    '+faststart',
    '-y',
    trailer,
  ]);
  return { backdrop, poster, trailer };
}

/** How many times an upload Oxy rate-limited is sent again, a full window apart. */
const UPLOAD_ATTEMPTS = 10;
const UPLOAD_RETRY_MS = 65_000;

/**
 * `upload`, sent again when Oxy answers 429: its upload routes allow Mention 30 calls a minute,
 * shared with the service's own media, so a one-off has to wait its turn. A large upload resumes
 * and deduplicates by content, so sending it again is safe.
 */
async function whenAllowed<T>(upload: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await upload();
    } catch (error) {
      if ((error as { status?: number }).status !== 429 || attempt >= UPLOAD_ATTEMPTS) throw error;
      logger.warn(`[${SCRIPT_NAME}] upload rate limited; waiting`, { attempt });
      await new Promise((resolve) => setTimeout(resolve, UPLOAD_RETRY_MS));
    }
  }
}

/** A file stored in @mention's Oxy Files, public. */
async function store(
  accountId: string,
  path: string,
  mime: string,
  operatorId?: string,
): Promise<string> {
  const assets = createLargeUploadOxyClient().assets.actingFor({
    accountId,
    ...(operatorId ? { requesterAccountId: operatorId } : {}),
  });
  const result = await whenAllowed(() =>
    assets.uploadUserMediaLarge(accountId, path, {
      mime,
      filename: path.split('/').pop(),
      visibility: 'public',
    }),
  );
  logger.info(`[${SCRIPT_NAME}] stored`, {
    file: result.file.id,
    path: path.split('/').pop(),
    deduplicated: result.deduplicated,
  });
  return result.file.id;
}

/**
 * The film block's words, credits, rights and countries, from its definition. A written permission
 * (`permissionDocUrl`, `permissionScope`) is never set here: it is private and stays as stored.
 */
function filmFields(film: CatalogFilmDefinition) {
  const license = FILM_LICENSES[film.licenseId];
  return {
    logoPosition: film.logoPosition ?? null,
    logoScale: film.logoScale ?? null,
    logoInk: film.logoInk ?? null,
    kind: film.kind,
    title: film.title,
    synopsis: film.synopsis,
    year: film.year,
    runtimeMinutes: film.runtimeMinutes,
    director: film.director,
    genres: film.genres,
    licenseId: film.licenseId,
    licenseName: license.name,
    licenseUrl: license.url,
    sourceUrl: film.rights.sourceUrl,
    attributionText: film.attribution,
    rightsHolder: film.rights.licensor,
    allowsCommercial: license.allowsCommercial,
    allowsDerivatives: license.allowsDerivatives,
    shareAlike: license.shareAlike,
    ageRating: film.ageRating ?? null,
    sensitiveContent: film.sensitiveContent ?? false,
    introStart: film.intro?.startSec ?? null,
    introEnd: film.intro?.endSec ?? null,
    ...(film.nonMonetizedLock ? { nonMonetizedLock: true } : {}),
    attribution: film.attribution,
    rightsSourceUrl: film.rights.sourceUrl,
    rightsLicensor: film.rights.licensor,
    rightsLicense: license.name,
    rightsNotes: film.rights.notes,
    allowedCountries: film.allowedCountries,
    federate: false,
    catalogStatus: 'published' as const,
    featuredRank: film.featuredRank,
  };
}

/** One of a film's files in @mention's Oxy Files, as its post's media states it. */
interface FilmFile {
  id: string;
  width?: number;
  height?: number;
  durationSec?: number;
  mime?: string;
}

/** The film's files: the feature, and the artwork it has. */
interface FilmFiles {
  video: FilmFile;
  poster?: FilmFile;
  backdrop?: FilmFile;
  trailer?: FilmFile;
  logo?: FilmFile;
  cardLandscape?: FilmFile;
  cardPortrait?: FilmFile;
}

/** The producer's own WebVTT tracks kept with the code, by film slug and language. */
const PRODUCER_TRACKS: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  pendatang: pendatangKuman,
};

/** Mention's translated WebVTT tracks, by film slug and language. */
const TRANSLATED_TRACKS: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  pendatang: pendatangMention,
  'the-color-of-space': theColorOfSpaceMention,
};

/** A publisher's SRT, asked again while its server says to wait. */
async function fetchSrt(url: string): Promise<string> {
  for (let attempt = 1; ; attempt += 1) {
    const response = await fetch(url, { headers: { 'User-Agent': USER_AGENT } });
    const srt = response.ok ? await response.text() : '';
    if (srt.includes('-->')) return withoutContactCues(srt);
    if (response.status !== 429 || attempt >= 6)
      throw new Error(`${url} answered ${response.status}`);
    await new Promise((resolve) => setTimeout(resolve, attempt * 10_000));
  }
}

/**
 * The film's subtitle tracks as stored: Commons' TimedText and a publisher's own SRT fetched and
 * converted, the producer's tracks kept with the code read from it; each with its credit and license.
 * Null when the film defines none. A track that cannot be read stops the run: a film never ships a
 * partial set.
 */
async function buildSubtitles(film: CatalogFilmDefinition): Promise<StoredFilmSubtitle[] | null> {
  if (!film.subtitles?.length) return null;
  const tracks: StoredFilmSubtitle[] = [];
  for (const track of film.subtitles) {
    const { language, label } = track;
    if (track.source === 'commons') {
      const page = `TimedText:${track.file}.${track.code}.srt`;
      const srt = await fetchSrt(
        `https://commons.wikimedia.org/w/index.php?title=${encodeURIComponent(page)}&action=raw`,
      );
      tracks.push({
        language,
        label,
        vtt: srtToVtt(srt),
        credit: 'Wikimedia Commons contributors, CC BY-SA',
        // The file's page, which lists every track of it: one credit line per film, not one per language.
        creditUrl: `https://commons.wikimedia.org/wiki/File:${encodeURI(track.file.replaceAll(' ', '_'))}`,
        licenseName: COMMONS_TEXT_LICENSE.name,
        licenseUrl: COMMONS_TEXT_LICENSE.url,
      });
      continue;
    }
    if (track.source === 'translation' && !FILM_LICENSES[film.licenseId].allowsDerivatives) {
      throw new Error(`${film.slug}: its license allows no translation`);
    }
    const stored = track.source === 'translation' ? TRANSLATED_TRACKS : PRODUCER_TRACKS;
    const vtt =
      track.source === 'url' ? srtToVtt(await fetchSrt(track.url)) : stored[film.slug]?.[language];
    if (!vtt?.startsWith('WEBVTT')) throw new Error(`no stored track ${film.slug}/${language}`);
    tracks.push({
      language,
      label,
      vtt,
      credit: track.credit,
      // A translation is Mention's own: the film's page is where it is published.
      creditUrl:
        track.source === 'translation' ? `https://mention.org/watch/${film.slug}` : track.creditUrl,
      licenseName: track.license.name,
      licenseUrl: track.license.url,
      ...(track.source === 'translation' ? { translated: true } : {}),
    });
  }
  return tracks;
}

/** Writes a film's post (its files as its media) and its film block, in one transaction. */
async function writeFilmPost(
  film: CatalogFilmDefinition,
  accountId: string,
  files: FilmFiles,
): Promise<string> {
  const image = (file: FilmFile | undefined, alt: string): MediaItem[] =>
    file
      ? [
          {
            id: file.id,
            type: 'image',
            ...(file.width && file.height ? { width: file.width, height: file.height } : {}),
            alt,
          },
        ]
      : [];
  const video = (file: FilmFile | undefined, alt: string): MediaItem[] =>
    file
      ? [
          {
            id: file.id,
            type: 'video',
            ...(file.width && file.height ? { width: file.width, height: file.height } : {}),
            ...(file.durationSec ? { durationSec: file.durationSec } : {}),
            ...(file.mime ? { mime: file.mime } : {}),
            alt,
          },
        ]
      : [];
  const media: MediaItem[] = [
    ...video(files.video, film.title),
    ...image(files.poster, `${film.title}: a frame of the film`),
    ...image(files.backdrop, `${film.title}: a frame of the film`),
    ...video(files.trailer, `${film.title}: a preview`),
    ...image(files.logo, film.title),
    ...image(files.cardLandscape, `${film.title}: its cover`),
    ...image(files.cardPortrait, `${film.title}: its cover`),
  ];
  const english = film.synopsis.find((text) => text.language === 'en')?.text ?? '';
  const subtitles = await buildSubtitles(film);
  return getDb().transaction(async (tx) => {
    const post = await insertPostRecord(
      {
        oxyUserId: accountId,
        authorship: [{ oxyUserId: accountId, role: 'owner', status: 'accepted' }],
        type: PostType.FILM,
        visibility: PostVisibility.CATALOG,
        status: 'published',
        language: 'en',
        replyPermission: ['nobody'],
        quotesDisabled: true,
        content: {
          variants: [{ tag: 'en', source: 'author', text: `${film.title}\n\n${english}` }],
          media,
        },
      },
      tx,
    );
    await tx.insert(postFilms).values({
      postId: post.id,
      slug: film.slug,
      videoFileId: files.video.id,
      posterFileId: files.poster?.id ?? null,
      backdropFileId: files.backdrop?.id ?? null,
      trailerFileId: files.trailer?.id ?? null,
      titleLogoFileId: files.logo?.id ?? null,
      cardLandscapeFileId: files.cardLandscape?.id ?? null,
      cardPortraitFileId: files.cardPortrait?.id ?? null,
      subtitles,
      ...filmFields(film),
    });
    return post.id;
  });
}

/** Downloads a film, cuts its artwork, stores the files in @mention's Oxy Files and writes its post. */
async function createFilm(
  film: CatalogFilmDefinition,
  accountId: string,
  operatorId?: string,
): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), `catalog-${film.slug}-`));
  try {
    const { path: source, mime, facts } = await filmSource(film, dir);
    const art = await cutArtwork(source, dir, film);
    const [posterFacts, backdropFacts, trailerFacts] = await Promise.all([
      probe(art.poster).catch(() => undefined),
      probe(art.backdrop).catch(() => undefined),
      art.trailer ? probe(art.trailer) : undefined,
    ]);
    // One upload at a time: the feature is gigabytes.
    const files: FilmFiles = {
      video: {
        id: await store(accountId, source, mime, operatorId),
        ...facts,
        mime,
      },
      poster: { id: await store(accountId, art.poster, 'image/jpeg', operatorId), ...posterFacts },
      backdrop: {
        id: await store(accountId, art.backdrop, 'image/jpeg', operatorId),
        ...backdropFacts,
      },
      ...(art.trailer
        ? {
            trailer: {
              id: await store(accountId, art.trailer, 'video/mp4', operatorId),
              ...trailerFacts,
              mime: 'video/mp4',
            },
          }
        : {}),
    };
    return await writeFilmPost(film, accountId, files);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** The roles a film's existing files are named for on the command line. */
const FILE_ROLES = [
  'video',
  'poster',
  'backdrop',
  'trailer',
  'logo',
  'cardLandscape',
  'cardPortrait',
] as const;
type FileRole = (typeof FILE_ROLES)[number];

/** A role's flag: `--card-landscape-file-id`. */
function fileFlag(role: FileRole) {
  return `${role.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}-file-id`;
}

/** The film block's column for a role. */
const FILE_COLUMN = {
  video: 'videoFileId',
  poster: 'posterFileId',
  backdrop: 'backdropFileId',
  trailer: 'trailerFileId',
  logo: 'titleLogoFileId',
  cardLandscape: 'cardLandscapeFileId',
  cardPortrait: 'cardPortraitFileId',
} as const satisfies Record<FileRole, keyof typeof postFilms.$inferInsert>;

/**
 * Files already in @mention's Oxy Files, by id: each read through Oxy (Mention's service read of a
 * file's facts) and refused unless it exists, is active, is of the right kind and is @mention's own.
 * Nothing is uploaded and no one is acted for.
 */
async function checkedFiles(
  accountId: string,
  named: readonly { label: string; id: string; kind: 'video' | 'image' }[],
): Promise<Map<string, FilmFile>> {
  const facts = await getServiceOxyClient().assets.metadataByIds(named.map(({ id }) => id));
  const byId = new Map(facts.map((file) => [file.id, file]));
  const files = new Map<string, FilmFile>();
  for (const { label, id, kind } of named) {
    const file = byId.get(id);
    const problem = !file
      ? 'not found'
      : file.ownerUserId !== accountId
        ? "not @mention's file"
        : file.status !== 'active'
          ? `status ${file.status}`
          : file.mime.startsWith(`${kind}/`)
            ? null
            : `not ${kind === 'video' ? 'a video' : 'an image'} (${file.mime})`;
    logger.info(`[${SCRIPT_NAME}] existing file`, {
      role: label,
      id,
      mime: file?.mime,
      size: file?.size,
      width: file?.width,
      height: file?.height,
      durationSec: file?.durationSec,
      hlsReadyAt: file?.hlsReadyAt,
      ok: problem === null,
      problem,
    });
    if (problem || !file) throw new Error(`${label} ${id}: ${problem}`);
    files.set(id, {
      id,
      ...(file.width ? { width: file.width } : {}),
      ...(file.height ? { height: file.height } : {}),
      ...(file.durationSec ? { durationSec: file.durationSec } : {}),
      mime: file.mime,
    });
  }
  return files;
}

/** Files already in @mention's Oxy Files, named by role on the command line, as a film's files ({@link checkedFiles}). */
async function existingFilmFiles(
  accountId: string,
  ids: Partial<Record<FileRole, string>>,
): Promise<FilmFiles> {
  const named = FILE_ROLES.flatMap((role) =>
    ids[role]
      ? [
          {
            label: `--${fileFlag(role)}`,
            id: ids[role] as string,
            kind: role === 'video' || role === 'trailer' ? ('video' as const) : ('image' as const),
          },
        ]
      : [],
  );
  const checked = await checkedFiles(accountId, named);
  const files: Partial<FilmFiles> = {};
  for (const role of FILE_ROLES) {
    const id = ids[role];
    if (id) files[role] = checked.get(id);
  }
  return files as FilmFiles;
}

/**
 * A title logo of `packages/backend/assets/film-logos/`: copied into `dist/assets/` by the build (`dist/src/scripts`: `../../assets`),
 * beside the source in a checkout.
 */
function filmLogoAsset(name: string): string {
  for (const base of [join(__dirname, '../../assets'), join(__dirname, '../../../assets')]) {
    const path = join(base, 'film-logos', name);
    if (existsSync(path)) return path;
  }
  throw new Error(`no title logo asset ${name} in assets/film-logos`);
}

/**
 * The definition with each title logo it names by `asset` stored in @mention's Oxy Files and named by
 * its file: the large upload deduplicates by content, so every run names the same file.
 */
async function withStoredLogos(
  accountId: string,
  film: CatalogFilmDefinition,
  operatorId?: string,
): Promise<CatalogFilmDefinition> {
  if (!film.titleLogos?.some((logo) => 'asset' in logo)) return film;
  const titleLogos: FilmTitleLogoDefinition[] = [];
  for (const logo of film.titleLogos) {
    if (!('asset' in logo)) {
      titleLogos.push(logo);
      continue;
    }
    const { asset, ...rest } = logo;
    const fileId = await store(accountId, filmLogoAsset(asset), 'image/png', operatorId);
    titleLogos.push({ ...rest, fileId });
  }
  return { ...film, titleLogos };
}

/**
 * The title logos and backdrop pool a definition names, checked ({@link checkedFiles}); none: it names none.
 * A logo still named by its asset (a plan, before {@link withStoredLogos}) is checked to be there.
 */
async function definedArtwork(
  accountId: string,
  film: CatalogFilmDefinition,
): Promise<Map<string, FilmFile> | null> {
  const logos = film.titleLogos ?? [];
  const pool = film.backdropPool ?? [];
  if (!logos.length && !pool.length) return null;
  if (logos.filter((logo) => logo.original).length !== (logos.length ? 1 : 0)) {
    throw new Error(`${film.slug}: name exactly one original title logo`);
  }
  if (
    !FILM_LICENSES[film.licenseId]?.allowsDerivatives &&
    logos.some((l) => l.source === 'adapted')
  ) {
    throw new Error(`${film.slug}: its license allows no adapted title logo`);
  }
  for (const logo of logos) if ('asset' in logo) filmLogoAsset(logo.asset);
  return checkedFiles(accountId, [
    ...logos.flatMap((logo) =>
      'fileId' in logo
        ? [{ label: `title logo ${logo.language}`, id: logo.fileId, kind: 'image' as const }]
        : [],
    ),
    ...pool.map((variant) => ({
      label: `backdrop ${variant.key}`,
      id: variant.fileId,
      kind: 'image' as const,
    })),
  ]);
}

/**
 * Sets a definition's title logos and backdrop pool on its film: each file added to its post's media
 * when it is not one of them yet, the original logo as its title logo.
 */
async function attachArtwork(
  postId: string,
  film: CatalogFilmDefinition,
  files: Map<string, FilmFile>,
): Promise<void> {
  const record = await loadPostRecord(postId);
  if (!record) throw new Error(`film post ${postId} is gone`);
  const media = [...(record.content.media ?? [])];
  for (const file of files.values()) {
    if (media.some((item) => item.id === file.id)) continue;
    media.push({
      id: file.id,
      type: 'image',
      ...(file.width && file.height ? { width: file.width, height: file.height } : {}),
    });
  }
  // Every logo is named by its file by now ({@link withStoredLogos}).
  const logos = (film.titleLogos ?? []).flatMap((logo) => ('fileId' in logo ? [logo] : []));
  const original = logos.find((logo) => logo.original);
  await getDb().transaction(async (tx) => {
    await replacePostContent(postId, { ...record.content, media }, [], tx);
    await tx
      .update(postFilms)
      .set({
        titleLogos: logos.length
          ? logos.map(({ language, fileId, title, alt, source }) => ({
              language,
              fileId,
              title,
              alt,
              source,
            }))
          : null,
        backdropPool: film.backdropPool?.length ? film.backdropPool : null,
        ...(original ? { titleLogoFileId: original.fileId } : {}),
      })
      .where(eq(postFilms.postId, postId));
  });
}

/**
 * Sets existing files on a film already written: each in its column, and added to its post's media
 * when it is not one of them yet (so Oxy knows Mention uses it). The feature's own stays as written.
 */
async function attachFiles(postId: string, files: Partial<FilmFiles>): Promise<void> {
  const roles = FILE_ROLES.filter((role) => role !== 'video' && files[role]);
  if (!roles.length) return;
  const record = await loadPostRecord(postId);
  if (!record) throw new Error(`film post ${postId} is gone`);
  const media = [...(record.content.media ?? [])];
  for (const role of roles) {
    const file = files[role] as FilmFile;
    if (media.some((item) => item.id === file.id)) continue;
    media.push({
      id: file.id,
      type: role === 'trailer' ? 'video' : 'image',
      ...(file.width && file.height ? { width: file.width, height: file.height } : {}),
      ...(file.durationSec ? { durationSec: file.durationSec } : {}),
    });
  }
  await getDb().transaction(async (tx) => {
    await replacePostContent(postId, { ...record.content, media }, [], tx);
    await tx
      .update(postFilms)
      .set(Object.fromEntries(roles.map((role) => [FILE_COLUMN[role], files[role]?.id])))
      .where(eq(postFilms.postId, postId));
  });
}

/**
 * `--title-logos=ca:<id>:Dreceres,es:<id>:Atajos`: official title logos, the original's first (a title may not hold a comma or a
 * colon; its alt is its title).
 */
function titleLogosArg(value: string): FilmTitleLogoDefinition[] {
  return value.split(',').map((item, index) => {
    const [language, fileId, title, ...rest] = item.split(':').map((part) => part.trim());
    if (!language || !/^[a-z]{2,3}$/.test(language) || !fileId || !title || rest.length) {
      throw new Error(`--title-logos: "${item}" is not <lang>:<file id>:<title>`);
    }
    return {
      language,
      fileId,
      title,
      alt: title,
      source: 'official' as const,
      ...(index === 0 ? { original: true as const } : {}),
    };
  });
}

/** `--backdrop-pool=tree:<id>,bridge:<id>`: a backdrop pool, by key. */
function backdropPoolArg(value: string): { key: string; fileId: string }[] {
  return value.split(',').map((item) => {
    const [key, fileId, ...rest] = item.split(':').map((part) => part.trim());
    if (!key || !/^[a-z0-9-]{1,32}$/.test(key) || !fileId || rest.length) {
      throw new Error(`--backdrop-pool: "${item}" is not <key>:<file id>`);
    }
    return { key, fileId };
  });
}

async function main(): Promise<void> {
  const args = parseScriptArgs([
    'apply',
    'slug',
    'operator-oxy-user-id',
    'title-logos',
    'backdrop-pool',
    ...FILE_ROLES.map(fileFlag),
  ]);
  const flagLogos = args['title-logos']?.trim() ? titleLogosArg(args['title-logos']) : undefined;
  const flagPool = args['backdrop-pool']?.trim()
    ? backdropPoolArg(args['backdrop-pool'])
    : undefined;
  const fileIds: Partial<Record<FileRole, string>> = {};
  for (const role of FILE_ROLES) {
    const id = args[fileFlag(role)]?.trim();
    if (id) fileIds[role] = id;
  }
  const withFiles = Object.keys(fileIds).length > 0;
  const operatorId = args['operator-oxy-user-id']?.trim() || undefined;
  const apply = booleanArg('apply', args.apply, false);
  // The artwork flags, over the definition's: one film's.
  const films = CATALOG_FILMS.filter((film) => !args.slug || film.slug === args.slug).map(
    (film) => ({
      ...film,
      ...(flagLogos ? { titleLogos: flagLogos } : {}),
      ...(flagPool ? { backdropPool: flagPool } : {}),
    }),
  );
  if (!films.length) throw new Error(`no film with slug ${args.slug}`);
  if ((withFiles || flagLogos || flagPool) && (!args.slug || films.length !== 1)) {
    throw new Error('existing file ids and artwork name one film: pass --slug as well');
  }
  try {
    assertAdminMutationAllowed({ scriptName: SCRIPT_NAME, dryRun: !apply });
    await connectPostgres();
    const account = await getServiceOxyClient().users.byUsername(
      OFFICIAL_CATALOG_ACCOUNT.username,
      {
        cache: false,
      },
    );
    const accountId = String(account.id ?? '');
    if (!accountId) throw new Error(`@${OFFICIAL_CATALOG_ACCOUNT.username} did not resolve`);
    // Existing files are checked in a plan as in a run: the plan says whether they would be taken.
    const files = withFiles ? await existingFilmFiles(accountId, fileIds) : undefined;
    for (const film of films) {
      // The artwork the definition names, checked in a plan as in a run.
      const artwork = await definedArtwork(accountId, film);
      const [existing] = await getDb()
        .select({
          postId: postFilms.postId,
          permissionDocUrl: postFilms.permissionDocUrl,
          permissionScope: postFilms.permissionScope,
          nonMonetizedLock: postFilms.nonMonetizedLock,
        })
        .from(postFilms)
        .where(eq(postFilms.slug, film.slug))
        .limit(1);
      logger.info(`[${SCRIPT_NAME}] ${existing ? 'update' : 'create'}`, {
        slug: film.slug,
        apply,
        accountId,
        postId: existing?.postId,
      });
      // Refused in a plan as in a run, before anything is downloaded or written.
      const rights = {
        allowsCommercial: FILM_LICENSES[film.licenseId]?.allowsCommercial ?? false,
        permissionDocUrl: existing?.permissionDocUrl ?? null,
        permissionScope: existing?.permissionScope ?? [],
        nonMonetizedLock: film.nonMonetizedLock || existing?.nonMonetizedLock || false,
      };
      if (!FILM_LICENSES[film.licenseId] || !mayPublishFilm(rights)) {
        throw new Error(
          `${film.slug}: license ${film.licenseId} may not be published without a written permission or the non-monetized lock`,
        );
      }
      if (!apply) continue;
      let postId: string;
      if (existing) {
        // The block's words, credits, rights, countries and subtitles, from the definition; files named, set.
        const subtitles = await buildSubtitles(film);
        await getDb()
          .update(postFilms)
          .set({ ...filmFields(film), ...(subtitles ? { subtitles } : {}), updatedAt: new Date() })
          .where(eq(postFilms.postId, existing.postId));
        if (files) await attachFiles(existing.postId, files);
        postId = existing.postId;
      } else if (files) {
        if (!files.video) {
          throw new Error('--video-file-id is required to write a new film from existing files');
        }
        postId = await writeFilmPost(film, accountId, files);
      } else {
        postId = await createFilm(film, accountId, operatorId);
      }
      if (artwork) {
        // Its logos named by asset, stored now, and every file checked again as stored.
        const stored = await withStoredLogos(accountId, film, operatorId);
        await attachArtwork(postId, stored, (await definedArtwork(accountId, stored)) ?? artwork);
      }
      // Oxy's facts and the HLS stamp, now if it has them, else when its ladder is made.
      const pending = await patchPostMediaMetadata(postId).catch(() => true);
      if (pending) await enqueueMediaMetadataEnrich(postId).catch(() => false);
      logger.info(`[${SCRIPT_NAME}] done`, { slug: film.slug, postId, metadataPending: pending });
    }
  } finally {
    await closeAdminScriptResources().catch(() => undefined);
  }
}

if (require.main === module) {
  main()
    .then(() => process.exit(0))
    .catch((error) => {
      logger.error(`[${SCRIPT_NAME}] failed`, error);
      process.exit(1);
    });
}
