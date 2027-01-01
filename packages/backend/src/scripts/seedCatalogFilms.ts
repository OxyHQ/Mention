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
 * post does. For a film already there it compares the definition with the stored film block, field
 * by field, and writes only what differs (`lib/catalogFilmChanges.ts`); a plan prints each change
 * (old → new), and an apply with nothing changed writes nothing and says so. Its files stay, and its
 * catalog status stays as an operator set it unless the definition names one.
 *
 * A film that defines `audioTracks` (the film's own sound and official dubs or audio descriptions, each
 * with its source, credit and license) is encoded with every track as an AAC stream of one MP4, tagged
 * with its language and name, which Oxy serves as HLS audio renditions (docs/film-catalog.md "Audio
 * tracks"). A film already in the catalog takes them only when `--only` names `audio`, which rebuilds
 * and stores its feature again and names it only once its whole ladder is stored: the film keeps
 * playing (and stays listed) until then (docs/film-catalog.md "Replacing a feature").
 *
 * Runnable as a one-off task of the live service (it needs the database and Oxy):
 *   bun packages/backend/dist/src/scripts/seedCatalogFilms.js                       # plan: what it would change
 *   bun packages/backend/dist/src/scripts/seedCatalogFilms.js --apply=true --confirm=seedCatalogFilms
 *   … --slug=pendatang                                                              # one film only
 *   … --only=intro,subtitles             only these field groups (details, credits, rights, catalog, intro,
 *                                        subtitles, audio, art, media) of films already written; nothing else is
 *                                        read, fetched or written, and a film not written yet is skipped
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
  refreshPostMediaMetadata,
} from '../services/media/mediaMetadataEnrichJob';
import {
  CATALOG_FILMS,
  COMMONS_TEXT_LICENSE,
  type CatalogFilmDefinition,
  type FilmHdrSource,
  type FilmTitleLogoDefinition,
} from '../services/watch/catalogFilms';
import {
  assertFilmAudioTracks,
  isExtraAudio,
  iso6392,
  storedAudioTracks,
} from '../services/watch/filmAudio';
import {
  FILM_LICENSES,
  filmArtworkMayBeAltered,
  licenseAllowsDerivatives,
  mayPublishFilm,
} from '../services/watch/filmLicense';
import { verifyStoredFilmPermissions } from '../services/watch/filmPermissions';
import {
  decodeSubtitleFile,
  srtToVtt,
  subtitleToVtt,
  withoutContactCues,
} from '../services/watch/filmSubtitles';
import apollo13HomeSafeNasa from '../services/watch/subtitles/apollo13HomeSafeNasa.json';
import kdeDocumentaryKde from '../services/watch/subtitles/kdeDocumentaryKde.json';
import meridianNetflix from '../services/watch/subtitles/meridianNetflix.json';
import pendatangKuman from '../services/watch/subtitles/pendatangKuman.json';
import scp096Klay from '../services/watch/subtitles/scp096Klay.json';
import pendatangMention from '../services/watch/subtitles/pendatangMention.json';
import spriteFrightBlender from '../services/watch/subtitles/spriteFrightBlender.json';
import theColorOfSpaceMention from '../services/watch/subtitles/theColorOfSpaceMention.json';
import x59Nasa from '../services/watch/subtitles/x59Nasa.json';
import laJovenTierraEn from '../services/watch/subtitles/la-joven-tierra.en.json';
import valkaamaValkaama from '../services/watch/subtitles/valkaamaValkaama.json';
import { OFFICIAL_CATALOG_ACCOUNT } from '../services/watch/catalogPost';
import { isCountryLimited, publishableCountries } from '../services/watch/filmAvailability';
import { createLargeUploadOxyClient } from '../runtime/oxyClient';
import { oxyCdnUrlClient } from '../utils/oxyCdnUrlClient';
import { inspectLadder, type FetchLike } from '../services/watch/filmLadder';
import { getServiceOxyClient } from '../utils/oxyHelpers';
import { logger } from '../utils/logger';
import { assertAdminMutationAllowed } from './lib/adminScriptSafety';
import {
  applyFileCountries,
  type FileCountriesAction,
  type FileCountriesRestore,
  fileCountriesAction,
  filmFileIds,
} from './lib/filmFileCountries';
import { closeAdminScriptResources } from './lib/adminScriptLifecycle';
import {
  artFields,
  definedFilmFields,
  describeChange,
  FILE_ROLES,
  type FileRole,
  type FilmFieldChange,
  type FilmFieldGroup,
  type FilmFieldScope,
  filmChanges,
  inScope,
  parseOnlyArg,
  plannedLogos,
  sameValue,
} from './lib/catalogFilmChanges';
import {
  audioProblems,
  type ExtraAudioInput,
  type ProbedAudio,
  streamingEncodeArgs,
} from './lib/filmEncoding';
import { booleanArg, parseScriptArgs } from './lib/scriptArgs';
import {
  awaitLadder,
  type FeatureFile,
  replacedFeatureMedia,
  stagedFeatureId,
  stagedFeatureName,
} from './lib/featureSwap';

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
  // A web page is not a file: a source that lives behind one (YouTube) is stored by an operator under the
  // name the seed looks for (`stagedFeatureName`), not fetched.
  if (response.headers.get('content-type')?.startsWith('text/html')) {
    throw new Error(
      `${url} answered a web page, not a file: store the file made from it under its staged name (docs/film-catalog.md "Replacing a feature")`,
    );
  }
  await Bun.write(path, response);
  return (await stat(path)).size;
}

interface Probe {
  width: number;
  height: number;
  durationSec: number;
  /** The shape of a stored pixel (width / height); 1: square. */
  pixelAspect: number;
  /** The picture's codec and pixel format (`h264`, `yuv420p`). */
  videoCodec?: string;
  pixelFormat?: string;
}

async function probe(path: string): Promise<Probe> {
  const json = JSON.parse(
    await run('ffprobe', [
      '-v',
      'error',
      '-select_streams',
      'v:0',
      '-show_entries',
      'stream=width,height,sample_aspect_ratio,codec_name,pix_fmt:format=duration',
      '-of',
      'json',
      path,
    ]),
  ) as {
    streams?: {
      width?: number;
      height?: number;
      sample_aspect_ratio?: string;
      codec_name?: string;
      pix_fmt?: string;
    }[];
    format?: { duration?: string };
  };
  const stream = json.streams?.[0];
  const durationSec = Number(json.format?.duration);
  if (!stream?.width || !stream.height || !Number.isFinite(durationSec)) {
    throw new Error(`ffprobe could not read ${path}`);
  }
  const [num, den] = (stream.sample_aspect_ratio ?? '').split(':').map(Number);
  const pixelAspect = num && den ? num / den : 1;
  return {
    width: stream.width,
    height: stream.height,
    durationSec,
    pixelAspect,
    videoCodec: stream.codec_name,
    pixelFormat: stream.pix_fmt,
  };
}

/** Every audio stream of a file, in order, as its container tags it. */
async function probeAudio(path: string): Promise<ProbedAudio[]> {
  const json = JSON.parse(
    await run('ffprobe', [
      '-v',
      'error',
      '-select_streams',
      'a',
      '-show_entries',
      'stream=codec_name,channels:stream_tags=language,title,handler_name:stream_disposition=default',
      '-of',
      'json',
      path,
    ]),
  ) as {
    streams?: {
      codec_name?: string;
      channels?: number;
      tags?: { language?: string; title?: string; handler_name?: string };
      disposition?: { default?: number };
    }[];
  };
  return (json.streams ?? []).map((stream) => ({
    codec: stream.codec_name ?? 'unknown',
    ...(stream.tags?.language ? { language: stream.tags.language } : {}),
    // An MP4 names a stream by its handler name.
    ...((stream.tags?.title ?? stream.tags?.handler_name)
      ? { title: stream.tags?.title ?? stream.tags?.handler_name }
      : {}),
    default: stream.disposition?.default === 1,
    ...(stream.channels ? { channels: stream.channels } : {}),
  }));
}

/**
 * The whole film re-encoded for streaming (H.264, 8-bit), cut only of the `trimStartSec` of its head
 * (a distributor's logo; `artwork` is then cut from this trimmed file): from `video`, which may be a
 * master read where it is, with its sound from `audio` when the master keeps it apart, and to
 * square pixels of `size` when given. With `audioTracks` the feature's own sound and each extra
 * track are muxed as AAC streams tagged with their language and name (`lib/filmEncoding.ts`), and
 * the result is checked to carry exactly them.
 */
async function encodeForStreaming(
  video: string,
  out: string,
  {
    size,
    audio,
    audioLayout,
    tracks,
    copyVideo,
    durationSec,
    hdr,
    trimStartSec,
  }: {
    size?: { width: number; height: number };
    audio?: string;
    audioLayout?: 'stereo';
    tracks?: { film: CatalogFilmDefinition; extras: ExtraAudioInput[] };
    copyVideo?: boolean;
    durationSec?: number;
    hdr?: FilmHdrSource;
    trimStartSec?: number;
  } = {},
): Promise<void> {
  const definitions = tracks?.film.audioTracks;
  // The film's own sound is its first track and the file's first audio stream: copied when it is AAC already.
  const originalIsAac = !!definitions && !audio && (await probeAudio(video))[0]?.codec === 'aac';
  await run(
    'ffmpeg',
    streamingEncodeArgs({
      video,
      out,
      size,
      audio,
      audioLayout,
      copyVideo,
      durationSec,
      hdr,
      trimStartSec,
      originalIsAac,
      ...(definitions && tracks ? { tracks: { definitions, extras: tracks.extras } } : {}),
    }),
  );
  if (definitions) {
    const problems = audioProblems(definitions, await probeAudio(out));
    if (problems.length) {
      throw new Error(
        `${tracks?.film.slug}: the encoded feature's audio is not as defined: ${problems.join('; ')}`,
      );
    }
  }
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

/** The extra audio tracks of a film's definition, each downloaded into `dir` (a track is small beside the feature). */
async function downloadExtraAudio(
  film: CatalogFilmDefinition,
  dir: string,
): Promise<ExtraAudioInput[]> {
  const extras: ExtraAudioInput[] = [];
  for (const [index, track] of (film.audioTracks ?? []).filter(isExtraAudio).entries()) {
    const from = join(dir, `${film.slug}-audio-${index}`);
    const bytes = await download(track.url, from);
    logger.info(`[${SCRIPT_NAME}] downloaded audio`, {
      slug: film.slug,
      language: track.language,
      bytes,
    });
    extras.push({ from, stream: track.stream ?? 0, offsetSec: track.offsetSec ?? 0 });
  }
  return extras;
}

/**
 * The film's file as it is stored: downloaded, and re-encoded when it is a master, anamorphic, or
 * carries several audio tracks (its picture is then kept as it is when it is H.264 already).
 */
async function filmSource(
  film: CatalogFilmDefinition,
  dir: string,
): Promise<{ path: string; mime: string; facts: Probe }> {
  const { url, mime, master, audioUrl, audioLayout, audioLanguage, trimStartSec } = film.download;
  const encoded = join(dir, `${film.slug}-streaming.mp4`);
  // Refused before anything is downloaded.
  assertFilmAudioTracks(film);
  if (trimStartSec !== undefined && (!Number.isFinite(trimStartSec) || trimStartSec < 0)) {
    throw new Error(`${film.slug}: trimStartSec is a number of seconds, never negative`);
  }
  if (trimStartSec && master) {
    throw new Error(`${film.slug}: trimStartSec is for a downloaded file, not a master`);
  }
  const withAudio = film.audioTracks
    ? async () => ({ film, extras: await downloadExtraAudio(film, dir) })
    : undefined;
  if (master) {
    const expected = (await probe(url)).durationSec;
    await encodeForStreaming(url, encoded, {
      audio: audioUrl,
      audioLayout,
      tracks: await withAudio?.(),
      durationSec: film.audioTracks ? expected : undefined,
      hdr: film.hdr,
    });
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
  const hasAudioTag =
    !film.audioTracks && audioLanguage
      ? await remuxAudioLanguage(
          original,
          mime === 'video/mp4' ? 'mp4' : 'webm',
          audioLanguage,
          dir,
        )
      : false;
  const source = hasAudioTag
    ? join(dir, `${film.slug}-remux.${mime === 'video/mp4' ? 'mp4' : 'webm'}`)
    : original;
  // An MP4 with nothing else to change: its lossless remux (only the audio tag differs) is the stored file, the picture untouched.
  if (
    !size &&
    !film.audioTracks &&
    !film.hdr &&
    !trimStartSec &&
    (!hasAudioTag || mime === 'video/mp4')
  ) {
    return { path: source, mime, facts: hasAudioTag ? await probe(source) : facts };
  }
  await encodeForStreaming(source, encoded, {
    size: size ?? undefined,
    tracks: await withAudio?.(),
    // The picture is kept when nothing asks to change it: H.264, 8-bit, square pixels, SDR.
    copyVideo:
      !!film.audioTracks &&
      !trimStartSec &&
      !size &&
      !film.hdr &&
      facts.videoCodec === 'h264' &&
      facts.pixelFormat === 'yuv420p',
    durationSec: film.audioTracks ? facts.durationSec - (trimStartSec ?? 0) : undefined,
    hdr: film.hdr,
    trimStartSec,
  });
  const encodedFacts = await probe(encoded);
  const keptSec = facts.durationSec - (trimStartSec ?? 0);
  if (film.audioTracks && encodedFacts.durationSec < keptSec - 1) {
    throw new Error(`${film.slug}: encoded ${encodedFacts.durationSec}s of a ${keptSec}s feature`);
  }
  // The stored file is the trimmed one: a cut that left nothing (or all of it) is a wrong offset.
  if (trimStartSec && (keptSec <= 0 || encodedFacts.durationSec > keptSec + 1)) {
    throw new Error(
      `${film.slug}: trimming ${trimStartSec}s of a ${facts.durationSec}s file left ${encodedFacts.durationSec}s`,
    );
  }
  return { path: encoded, mime: 'video/mp4', facts: encodedFacts };
}

/**
 * Remux losslessly to set the audio stream's language tag; verified with ffprobe.
 * Keeps the same container as the input (WebM → WebM, MP4 → MP4). The tag value
 * is the ISO 639-2 code (e.g. `spa` for `es`, `cat` for `ca`).
 * Returns true when the tag was set (and `remuxed` is the result).
 */
async function remuxAudioLanguage(
  input: string,
  ext: 'webm' | 'mp4',
  language: string,
  dir: string,
): Promise<boolean> {
  const remuxedPath = join(
    dir,
    `${input
      .split('/')
      .pop()!
      .replace(/\.\w+$/, '')}-remux.${ext}`,
  );
  // Convert BCP 47 to ISO 639-2 (e.g. `es` → `spa`, `ca` → `cat`).
  const iso = iso6392(language);
  // For MP4 we add `-movflags +faststart` so the file can be streamed before fully downloaded.
  await run('ffmpeg', [
    '-nostdin',
    '-loglevel',
    'error',
    '-i',
    input,
    '-map',
    '0',
    '-c',
    'copy',
    ...(ext === 'mp4' ? ['-movflags', '+faststart'] : []),
    '-metadata:s:a:0',
    `language=${iso}`,
    '-y',
    remuxedPath,
  ]);
  // Verify the tag took: ffprobe must return the ISO 639-2 code.
  const json = JSON.parse(
    await run('ffprobe', [
      '-v',
      'error',
      '-select_streams',
      'a:0',
      '-show_entries',
      'stream_tags=language',
      '-of',
      'json',
      remuxedPath,
    ]),
  ) as { streams?: { tags?: { language?: string } }[] };
  const tag = json.streams?.[0]?.tags?.language;
  if (tag !== iso) {
    throw new Error(
      `${input}: remux audioLanguage expected ISO 639-2 ${iso}, got ${tag ?? 'none'}`,
    );
  }
  return true;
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

/** The type of a frame {@link cutArtwork} wrote, by its extension. */
const imageMime = (path: string): string => (path.endsWith('.png') ? 'image/png' : 'image/jpeg');

/** Whether the seed may crop and scale a film's frames into its artwork (`filmArtworkMayBeAltered`). */
export function framesMayBeCut(film: Pick<CatalogFilmDefinition, 'licenseId'>): boolean {
  const license = FILM_LICENSES[film.licenseId];
  return filmArtworkMayBeAltered({
    licenseId: film.licenseId,
    licenseName: license.name,
    licenseUrl: license.url,
    allowsDerivatives: license.allowsDerivatives,
  });
}

/**
 * The film's artwork and preview, cut from its file into `dir`. A film with no `trailer` gets no
 * preview. A film whose license allows no derivatives gets its frames whole, at the film's own size
 * and losslessly (PNG): never cropped to a card's shape or scaled (its poster too is a whole frame,
 * at its own `at`; no `centerX` is read), and never a preview cut from it.
 */
async function cutArtwork(source: string, dir: string, film: CatalogFilmDefinition) {
  const whole = !framesMayBeCut(film);
  const ext = whole ? 'png' : 'jpg';
  const backdrop = join(dir, `${film.slug}-backdrop.${ext}`);
  const poster = join(dir, `${film.slug}-poster.${ext}`);
  if (whole && film.trailer) {
    throw new Error(
      `${film.slug}: its license allows no derivatives, so no preview is cut from it`,
    );
  }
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
      ...(whole ? [] : ['-vf', filter, '-q:v', '3']),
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
  filename = path.split('/').pop(),
): Promise<string> {
  const assets = createLargeUploadOxyClient().assets.actingFor({
    accountId,
    ...(operatorId ? { requesterAccountId: operatorId } : {}),
  });
  const result = await whenAllowed(() =>
    assets.uploadUserMediaLarge(accountId, path, {
      mime,
      filename,
      visibility: 'public',
    }),
  );
  logger.info(`[${SCRIPT_NAME}] stored`, {
    file: result.file.id,
    path: filename,
    deduplicated: result.deduplicated,
  });
  return result.file.id;
}

/**
 * Limits a film's files to its countries, or lifts the limit (`lib/filmFileCountries.ts`), as @mention
 * on the operator's request, the way {@link store} stores them. It runs BEFORE the film's block says
 * the film is limited (or worldwide again) and throws when Oxy refuses or does not finish, so a film is
 * never written while its files are playable outside its countries.
 */
async function limitFiles(
  accountId: string,
  operatorId: string | undefined,
  fileIds: readonly string[],
  action: FileCountriesAction,
): Promise<FileCountriesRestore> {
  if (action.kind === 'none') return async () => undefined;
  const assets = getServiceOxyClient().assets.actingFor({
    accountId,
    ...(operatorId ? { requesterAccountId: operatorId } : {}),
  });
  const restore = await applyFileCountries(assets, accountId, fileIds, action, {
    run: whenAllowed,
  });
  logger.info(`[${SCRIPT_NAME}] files ${action.kind === 'restrict' ? 'limited' : 'released'}`, {
    files: fileIds.length,
    ...(action.kind === 'restrict' ? { countries: action.countries } : {}),
  });
  return restore;
}

/**
 * Runs the write that follows a change of the film's files; when it fails the files are put back as
 * they were (the block, unwritten, still says what they said), so no run is left to find files limited
 * under a block that is not.
 */
async function writtenOrRestored<T>(
  restore: FileCountriesRestore,
  write: () => Promise<T>,
): Promise<T> {
  try {
    return await write();
  } catch (error) {
    await restore().catch((restoreError) =>
      logger.error(`[${SCRIPT_NAME}] could not put the files back`, restoreError),
    );
    throw error;
  }
}

/** One of a film's files in @mention's Oxy Files, as its post's media states it. */
type FilmFile = FeatureFile;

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
export const PRODUCER_TRACKS: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  pendatang: pendatangKuman,
  'x-59-quesst': x59Nasa,
  'apollo-13-home-safe': apollo13HomeSafeNasa,
  '096-scp-short-film': scp096Klay,
  'kde-the-documentary': kdeDocumentaryKde,
  meridian: meridianNetflix,
  'sprite-fright': spriteFrightBlender,
  'la-joven-tierra': laJovenTierraEn,
  valkaama: valkaamaValkaama,
};

/** Mention's translated WebVTT tracks, by film slug and language. */
export const TRANSLATED_TRACKS: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  pendatang: pendatangMention,
  'the-color-of-space': theColorOfSpaceMention,
};

/**
 * A publisher's subtitle file (SRT or WebVTT), asked again while its server says to wait; `encoding` is
 * the character encoding it was saved in when that is not UTF-8.
 */
async function fetchSubtitleFile(url: string, encoding?: string): Promise<string> {
  for (let attempt = 1; ; attempt += 1) {
    const response = await fetch(url, { headers: { 'User-Agent': USER_AGENT } });
    const srt = response.ok
      ? decodeSubtitleFile(new Uint8Array(await response.arrayBuffer()), encoding)
      : '';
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
      const srt = await fetchSubtitleFile(
        `https://commons.wikimedia.org/w/index.php?title=${encodeURIComponent(page)}&action=raw`,
      );
      tracks.push({
        language,
        label,
        vtt: srtToVtt(srt),
        credit: `Wikimedia Commons contributors${track.contributors ? ` (${track.contributors})` : ''}, CC BY-SA 4.0`,
        // The file's page, which lists every track of it: one credit line per film, not one per language.
        creditUrl: `https://commons.wikimedia.org/wiki/File:${encodeURI(track.file.replaceAll(' ', '_'))}`,
        licenseName: COMMONS_TEXT_LICENSE.name,
        licenseUrl: COMMONS_TEXT_LICENSE.url,
      });
      continue;
    }
    if (track.source === 'translation' && !licenseAllowsDerivatives(film.licenseId)) {
      throw new Error(`${film.slug}: its license allows no translation`);
    }
    const stored = track.source === 'translation' ? TRANSLATED_TRACKS : PRODUCER_TRACKS;
    const vtt =
      track.source === 'url'
        ? subtitleToVtt(await fetchSubtitleFile(track.url, track.encoding))
        : stored[film.slug]?.[language];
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
  operatorId?: string,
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
  // The film is not written (so not shown) until its files are limited to its countries.
  const restore = await limitFiles(
    accountId,
    operatorId,
    filmFileIds({
      videoFileId: files.video.id,
      posterFileId: files.poster?.id,
      backdropFileId: files.backdrop?.id,
      trailerFileId: files.trailer?.id,
      titleLogoFileId: files.logo?.id,
      cardLandscapeFileId: files.cardLandscape?.id,
      cardPortraitFileId: files.cardPortrait?.id,
    }),
    fileCountriesAction(null, publishableCountries(film)),
  );
  return writtenOrRestored(restore, () =>
    getDb().transaction(async (tx) => {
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
        audioTracks: storedAudioTracks(film),
        ...definedFilmFields(film, { creating: true }),
      });
      // What it was written with allows exactly what its license, permission and lock say, or none of it is kept.
      await verifyStoredFilmPermissions(post.id, tx);
      return post.id;
    }),
  );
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
      poster: {
        id: await store(accountId, art.poster, imageMime(art.poster), operatorId),
        ...posterFacts,
      },
      backdrop: {
        id: await store(accountId, art.backdrop, imageMime(art.backdrop), operatorId),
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
    return await writeFilmPost(film, accountId, files, operatorId);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** A role's flag: `--card-landscape-file-id`. */
function fileFlag(role: FileRole) {
  return `${role.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}-file-id`;
}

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
 *
 * `limitTo`: the countries the film is limited to. Oxy stores a file public (its upload takes no
 * countries and no service call makes a private user-media file public afterwards), so each logo is
 * limited in the very next call, before anything else of the run reads or writes, which keeps the
 * time its address answers anyone to that one call; the run limits every file of the film again
 * before the film's block is written.
 */
async function withStoredLogos(
  accountId: string,
  film: CatalogFilmDefinition,
  operatorId?: string,
  limitTo?: readonly string[],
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
    if (limitTo?.length) {
      await limitFiles(accountId, operatorId, [fileId], {
        kind: 'restrict',
        countries: [...limitTo],
      });
    }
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
  if (!licenseAllowsDerivatives(film.licenseId) && logos.some((l) => l.source === 'adapted')) {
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

type StoredFilm = typeof postFilms.$inferSelect;
type PostContent = NonNullable<Awaited<ReturnType<typeof loadPostRecord>>>['content'];

/** What a run writes on a film already in the catalog ({@link planFilm}). */
interface FilmPlan {
  postId: string;
  /** The film block's fields in scope that differ from the definition. */
  changes: FilmFieldChange[];
  /** Files named for the film that its post's media does not list yet (so Oxy knows Mention uses them). */
  newMedia: MediaItem[];
  /**
   * Files its post's media lists with no size, now known (Oxy measures a small image after it is stored, so a
   * run can record it before its size exists): their width and height. A logo with no size is drawn in a
   * guessed shape, too small or distorted.
   */
  sizedMedia: MediaItem[];
  /** The feature's media item as the post lists it, replaced by the re-encoded one (the `audio` group). */
  replacedMedia?: { from: string; to: MediaItem };
  /** What a plan says that no field shows: the feature is rebuilt on apply. */
  notes: string[];
  /** The post's content, which the new media are added to. */
  content: PostContent | null;
}

/**
 * The files `named` for a film that its post's media lists without a size and whose size is now known:
 * once each, with their width and height.
 */
export function mediaToSize(
  listed: readonly MediaItem[],
  named: readonly MediaItem[],
): MediaItem[] {
  const unsized = new Set(
    listed.filter((media) => !media.width || !media.height).map((media) => media.id),
  );
  return named.filter(
    (media, index) =>
      unsized.has(media.id) &&
      Boolean(media.width && media.height) &&
      named.findIndex((other) => other.id === media.id) === index,
  );
}

/** Whether `scope` names the group: a group that rebuilds the feature is never part of a run that names none. */
function namedScope(scope: FilmFieldScope, group: FilmFieldGroup): boolean {
  return scope !== null && scope.has(group);
}

/** A plan's line, plain (one per change), for the workflow's output. */
function say(line: string): void {
  console.log(line);
}

/**
 * A film's countries as a run that writes `rights` takes them: refused when a code is not a country (it
 * would show the film to nobody) or while the film's files could still be played from any country
 * (`publishableCountries`, docs/film-catalog.md "Geo-blocking"). A run that does not write `rights` never
 * reads them.
 */
function filmCountries(film: CatalogFilmDefinition, scope: FilmFieldScope): string[] | null {
  return inScope(scope, 'rights') ? publishableCountries(film) : null;
}

/**
 * Compares a film's definition (and the files and artwork named for it) with what is stored, in the
 * field groups of `scope`: only a group in scope is read, so subtitles are fetched only for
 * `subtitles`, and the post is read only for `art`.
 */
async function planFilm(
  film: CatalogFilmDefinition,
  stored: StoredFilm,
  scope: FilmFieldScope,
  artwork: Map<string, FilmFile> | null,
  files: Partial<FilmFiles> | undefined,
  feature?: FilmFile,
): Promise<FilmPlan> {
  const subtitles =
    inScope(scope, 'subtitles') && film.subtitles?.length ? await buildSubtitles(film) : null;
  // The audio group is named, never implied: it rebuilds the feature (gigabytes) when its tracks change.
  const audio = namedScope(scope, 'audio')
    ? {
        audioTracks: storedAudioTracks(film),
        ...(feature ? { videoFileId: feature.id } : {}),
      }
    : {};
  const wanted = {
    ...definedFilmFields(film, { creating: false, scope }),
    ...artFields(film, files),
    ...(subtitles ? { subtitles } : {}),
    ...audio,
  };
  const changes = filmChanges(wanted, stored, scope);
  const notes =
    namedScope(scope, 'audio') &&
    !feature &&
    changes.some((change) => change.field === 'audioTracks')
      ? [
          "audio.videoFileId: the feature is encoded with its audio tracks and stored again on apply; the film keeps its current one until the new one's whole ladder is stored, then names it",
        ]
      : [];
  if (!inScope(scope, 'art') && !feature) {
    return { postId: stored.postId, changes, newMedia: [], sizedMedia: [], notes, content: null };
  }
  const record = await loadPostRecord(stored.postId);
  if (!record) throw new Error(`film post ${stored.postId} is gone`);
  const listedMedia = record.content.media ?? [];
  const old = feature ? listedMedia.find((media) => media.id === stored.videoFileId) : undefined;
  const replacedMedia =
    feature && old ? { from: old.id, to: replacedFeatureMedia(old, feature) } : undefined;
  const item = (file: FilmFile, type: 'image' | 'video'): MediaItem => ({
    id: file.id,
    type,
    ...(file.width && file.height ? { width: file.width, height: file.height } : {}),
    ...(type === 'video' && file.durationSec ? { durationSec: file.durationSec } : {}),
  });
  const named = inScope(scope, 'art')
    ? [
        ...FILE_ROLES.flatMap((role) => {
          const file = files?.[role];
          return role !== 'video' && file
            ? [item(file, role === 'trailer' ? 'video' : 'image')]
            : [];
        }),
        ...[...(artwork?.values() ?? [])].map((file) => item(file, 'image')),
      ]
    : [];
  const listed = new Set(listedMedia.map((media) => media.id));
  const newMedia = named.filter(
    (media, index) =>
      !listed.has(media.id) && named.findIndex((other) => other.id === media.id) === index,
  );
  const sizedMedia = mediaToSize(listedMedia, named);
  return {
    postId: stored.postId,
    changes,
    newMedia,
    sizedMedia,
    ...(replacedMedia ? { replacedMedia } : {}),
    notes,
    content: record.content,
  };
}

/**
 * The definition with the title logos it names by asset resolved, and its artwork checked again: on
 * apply each asset stored ({@link withStoredLogos}); in a plan, which uploads nothing, the file stored
 * for its language ({@link plannedLogos}).
 */
async function resolveArt(
  accountId: string,
  film: CatalogFilmDefinition,
  storedLogos: StoredFilm['titleLogos'],
  {
    apply,
    operatorId,
    artwork,
    limitTo,
  }: {
    apply: boolean;
    operatorId?: string;
    artwork: Map<string, FilmFile> | null;
    /** The countries the film's files are limited to, when it has a list. */
    limitTo?: readonly string[];
  },
): Promise<{ film: CatalogFilmDefinition; artwork: Map<string, FilmFile> | null }> {
  if (!film.titleLogos?.some((logo) => 'asset' in logo)) return { film, artwork };
  const resolved = apply
    ? await withStoredLogos(accountId, film, operatorId, limitTo)
    : plannedLogos(film, storedLogos);
  return { film: resolved, artwork: (await definedArtwork(accountId, resolved)) ?? artwork };
}

/**
 * Every file of the film once `plan` is applied: the ones its block names (with the plan's changes laid
 * over them) and the ones its post lists, the files the plan adds to the post and the feature it
 * replaces included. What a limit on the film's countries has to cover.
 */
async function filmFilesAfter(stored: StoredFilm, plan: FilmPlan): Promise<string[]> {
  const changed = Object.fromEntries(plan.changes.map((change) => [change.field, change.to]));
  const content = plan.content ?? (await loadPostRecord(stored.postId))?.content ?? null;
  return filmFileIds({ ...stored, ...changed }, [
    ...(content?.media ?? []),
    ...plan.newMedia,
    ...(plan.replacedMedia ? [plan.replacedMedia.to] : []),
  ]);
}

/** A plan's line for the files (`count`: how many, once the film's files are known), or none when they are not touched. */
function fileLines(action: FileCountriesAction, count?: number): string[] {
  const files = count === undefined ? 'its files' : `${count} file(s)`;
  if (action.kind === 'restrict') {
    return [`files: ${files} limited to ${action.countries.join(', ')} before the film is written`];
  }
  return action.kind === 'release'
    ? [`files: ${files} released from their country limit before the film is written`]
    : [];
}

/** A plan's lines: `group.field: old → new`, and each file added to the post's media. */
function planLines(plan: FilmPlan): string[] {
  return [
    ...plan.changes.flatMap(describeChange),
    ...plan.notes,
    ...(plan.replacedMedia
      ? [`audio.postMedia ~${plan.replacedMedia.from} → ${plan.replacedMedia.to.id} (feature)`]
      : []),
    ...plan.newMedia.map((media) => `art.postMedia +${media.id} (${media.type})`),
    ...plan.sizedMedia.map(
      (media) => `art.postMedia ~${media.id} (${media.width}x${media.height})`,
    ),
  ];
}

/** Writes a plan: only the fields that differ and the files missing from the post, in one transaction. */
async function applyPlan(plan: FilmPlan): Promise<void> {
  if (
    !plan.changes.length &&
    !plan.newMedia.length &&
    !plan.sizedMedia.length &&
    !plan.replacedMedia
  ) {
    return;
  }
  await getDb().transaction(async (tx) => {
    if (plan.changes.length) {
      await tx
        .update(postFilms)
        .set({
          ...(Object.fromEntries(
            plan.changes.map((change) => [change.field, change.to]),
          ) as Partial<typeof postFilms.$inferInsert>),
          updatedAt: new Date(),
        })
        .where(eq(postFilms.postId, plan.postId));
      await verifyStoredFilmPermissions(plan.postId, tx);
    }
    if ((plan.newMedia.length || plan.sizedMedia.length || plan.replacedMedia) && plan.content) {
      const sizes = new Map(plan.sizedMedia.map((media) => [media.id, media]));
      const media = [
        ...(plan.content.media ?? []).map((item) => {
          if (plan.replacedMedia?.from === item.id) return plan.replacedMedia.to;
          const sized = sizes.get(item.id);
          return sized ? { ...item, width: sized.width, height: sized.height } : item;
        }),
        ...plan.newMedia,
      ];
      await replacePostContent(plan.postId, { ...plan.content, media }, [], tx);
    }
  });
}

/** Oxy's facts and the HLS stamp, now if it has them, else when its ladder is made. */
async function refreshMedia(postId: string): Promise<{ pending: boolean; written: boolean }> {
  const result = await refreshPostMediaMetadata(postId).catch(() => ({
    pending: true,
    written: false,
  }));
  if (result.pending) await enqueueMediaMetadataEnrich(postId).catch(() => false);
  return result;
}

/** The one-shot task's own bound (`run-catalog-films-seed.yml`: `timeout 3300`), which a wait for a ladder keeps inside. */
const ONE_SHOT_BOUND_MS = 3_300_000;
/** What a run keeps for writing the swap and reporting after its last look at the ladder. */
const SWAP_MARGIN_MS = 240_000;
const LADDER_POLL_MS = 60_000;

/** The files of @mention's Oxy library (not the trash), as Oxy lists them. */
async function libraryFiles(accountId: string, operatorId?: string) {
  const assets = getServiceOxyClient().assets.actingFor({
    accountId,
    ...(operatorId ? { requesterAccountId: operatorId } : {}),
  });
  const files: { id: string; status: string; originalName?: string | null; createdAt?: string }[] =
    [];
  for (let offset = 0; ; offset += 100) {
    const page = await assets.listUserMedia(accountId, { limit: 100, offset });
    files.push(...(page.files as unknown as typeof files));
    if (!page.hasMore) return files;
  }
}

/** A file's facts as Oxy holds them now. */
async function featureFacts(id: string): Promise<FilmFile | undefined> {
  const [file] = await getServiceOxyClient().assets.metadataByIds([id]);
  if (!file) return undefined;
  return {
    id,
    ...(file.width ? { width: file.width } : {}),
    ...(file.height ? { height: file.height } : {}),
    ...(file.durationSec ? { durationSec: file.durationSec } : {}),
    mime: file.mime,
    ...(file.hlsReadyAt ? { hlsReadyAt: file.hlsReadyAt } : {}),
  };
}

/**
 * The feature an earlier run stored for this definition and no film names yet. Oxy knows its size, height
 * and length only once it has probed the file, which it does when it starts the ladder: a file stored
 * moments ago has none of them yet, and is the same file.
 */
async function stagedFeature(
  film: CatalogFilmDefinition,
  accountId: string,
  operatorId?: string,
): Promise<FilmFile | undefined> {
  const id = stagedFeatureId(await libraryFiles(accountId, operatorId), stagedFeatureName(film));
  return id ? await featureFacts(id) : undefined;
}

/**
 * The feature of a film already in the catalog, encoded again from its definition (its audio tracks, or
 * none) and stored: a new file. It is NOT named here: the film keeps playing its old file until this
 * one's whole ladder is stored (`ready`), because the catalog shows a film only with its whole ladder
 * and Oxy publishes it rung by rung. A run that ends before the ladder does leaves the file in the
 * library under a name that states what it is made of ({@link stagedFeatureName}), and the next run
 * takes it from there with nothing downloaded, encoded or sent again.
 */
async function rebuildFeature(
  film: CatalogFilmDefinition,
  accountId: string,
  operatorId?: string,
): Promise<{ file: FilmFile; ready: boolean; heights: number[] }> {
  let file = await stagedFeature(film, accountId, operatorId);
  if (file) {
    logger.info(`[${SCRIPT_NAME}] feature already stored`, { slug: film.slug, file: file.id });
  } else {
    const dir = await mkdtemp(join(tmpdir(), `catalog-${film.slug}-audio-`));
    try {
      const { path, mime, facts } = await filmSource(film, dir);
      // One upload at a time: the feature is gigabytes.
      const id = await store(accountId, path, mime, operatorId, stagedFeatureName(film));
      file = { id, ...facts, mime };
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
  const stored = file;
  const started = Date.now() - process.uptime() * 1000;
  const { ready, heights } = await awaitLadder(
    {
      read: async () => {
        const facts = await featureFacts(stored.id);
        return {
          hlsUrl: facts?.hlsReadyAt
            ? oxyCdnUrlClient.assets.publicUrl(stored.id, 'hls_master', undefined, {
                revision: facts.hlsReadyAt,
              })
            : null,
          height: facts?.height,
        };
      },
      inspect: (url) => inspectLadder(url, fetch as unknown as FetchLike),
      sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
      now: Date.now,
    },
    {
      height: stored.height,
      deadline: started + ONE_SHOT_BOUND_MS - SWAP_MARGIN_MS,
      intervalMs: LADDER_POLL_MS,
    },
    (line) => say(`  ${film.slug}: ${line}`),
  );
  return { file: { ...stored, ...(await featureFacts(stored.id)) }, ready, heights };
}

async function main(): Promise<void> {
  const args = parseScriptArgs([
    'apply',
    'slug',
    'only',
    'operator-oxy-user-id',
    'title-logos',
    'backdrop-pool',
    ...FILE_ROLES.map(fileFlag),
  ]);
  const scope = parseOnlyArg(args.only);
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
  if (withFiles && fileIds.video) {
    // The seed encodes a feature's audio tracks itself and checks the result; a file named by its id cannot be.
    const named = CATALOG_FILMS.find((film) => film.slug === args.slug);
    if (named?.audioTracks) {
      throw new Error(
        `${named.slug}: a film with audioTracks is encoded by the seed; do not name its feature`,
      );
    }
  }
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
  // Before anything is written: an error in one film's countries must not stop a run that has already
  // changed the films before it.
  for (const film of films) filmCountries(film, scope);
  if ((withFiles || flagLogos || flagPool) && (!args.slug || films.length !== 1)) {
    throw new Error('existing file ids and artwork name one film: pass --slug as well');
  }
  if ((withFiles || flagLogos || flagPool) && !inScope(scope, 'art')) {
    throw new Error('existing file ids and artwork are the art group: name art in --only as well');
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
    say(
      `[${SCRIPT_NAME}] ${apply ? 'apply' : 'dry run'}: ${films.length} film(s), ${
        scope ? `only ${[...scope].join(',')}` : 'every field group'
      }`,
    );
    // Existing files are checked in a plan as in a run: the plan says whether they would be taken.
    const files = withFiles ? await existingFilmFiles(accountId, fileIds) : undefined;
    const tally = {
      created: 0,
      changed: 0,
      fields: 0,
      unchanged: 0,
      skipped: 0,
      media: 0,
      files: 0,
      staged: 0,
    };
    for (const film of films) {
      // The artwork the definition names, checked in a plan as in a run.
      const artwork = inScope(scope, 'art') ? await definedArtwork(accountId, film) : null;
      const [stored] = await getDb()
        .select()
        .from(postFilms)
        .where(eq(postFilms.slug, film.slug))
        .limit(1);
      // Refused in a plan as in a run, before anything is downloaded or written.
      const rights = {
        allowsCommercial: FILM_LICENSES[film.licenseId]?.allowsCommercial ?? false,
        permissionDocUrl: stored?.permissionDocUrl ?? null,
        permissionScope: stored?.permissionScope ?? [],
        nonMonetizedLock: film.nonMonetizedLock || stored?.nonMonetizedLock || false,
      };
      if (!FILM_LICENSES[film.licenseId] || !mayPublishFilm(rights)) {
        throw new Error(
          `${film.slug}: license ${film.licenseId} may not be published without a written permission or the non-monetized lock`,
        );
      }
      // Refused in a plan as in a run, before anything is downloaded or encoded.
      assertFilmAudioTracks(film);
      const countries = filmCountries(film, scope);
      if (countries) say(`${film.slug}: shown only in ${countries.join(', ')}`);
      // Its files follow its countries (docs/film-catalog.md "Geo-blocking"): the definition's when the run
      // writes `rights`, else the stored ones. Checked in a plan as in a run, before anything is uploaded.
      const action = fileCountriesAction(
        stored?.allowedCountries,
        inScope(scope, 'rights')
          ? countries
          : isCountryLimited(stored?.allowedCountries)
            ? stored.allowedCountries
            : null,
      );
      if (action.kind !== 'none' && !operatorId && (stored || !scope)) {
        throw new Error(
          `${film.slug}: its files are limited to its countries on the operator's request (ADR 0066): pass --operator-oxy-user-id`,
        );
      }
      if (!stored) {
        if (scope) {
          // A new film needs every field: --only changes films already written.
          say(`${film.slug}: not in the catalog; skipped (--only writes films already there)`);
          tally.skipped += 1;
          continue;
        }
        say(`${film.slug}: create, ${film.catalogStatus ?? 'published'}`);
        for (const line of fileLines(action)) say(`  ${line}`);
        tally.created += 1;
        if (!apply) continue;
        let postId: string;
        if (files) {
          if (!files.video) {
            throw new Error('--video-file-id is required to write a new film from existing files');
          }
          postId = await writeFilmPost(film, accountId, files, operatorId);
        } else {
          postId = await createFilm(film, accountId, operatorId);
        }
        // The artwork the definition names, on the film just written.
        const [written] = await getDb()
          .select()
          .from(postFilms)
          .where(eq(postFilms.postId, postId))
          .limit(1);
        if (written && inScope(scope, 'art')) {
          const art = await resolveArt(accountId, film, null, {
            apply,
            operatorId,
            artwork,
            ...(isCountryLimited(written.allowedCountries)
              ? { limitTo: written.allowedCountries }
              : {}),
          });
          const artPlan = await planFilm(art.film, written, new Set(['art']), art.artwork, files);
          // The artwork added to the film is limited like the rest before the post lists it.
          const restore = await limitFiles(
            accountId,
            operatorId,
            await filmFilesAfter(written, artPlan),
            fileCountriesAction(null, written.allowedCountries),
          );
          await writtenOrRestored(restore, () => applyPlan(artPlan));
        }
        const media = await refreshMedia(postId);
        logger.info(`[${SCRIPT_NAME}] done`, {
          slug: film.slug,
          postId,
          metadataPending: media.pending,
        });
        continue;
      }
      const art = inScope(scope, 'art')
        ? await resolveArt(accountId, film, stored.titleLogos, {
            apply,
            operatorId,
            artwork,
            ...(action.kind === 'restrict' ? { limitTo: action.countries } : {}),
          })
        : { film, artwork };
      // The audio group, named, rebuilds the feature when its tracks differ from the stored ones. The film keeps
      // its old feature until the new one's whole ladder is stored: then, and only then, the swap is written.
      const audioChanges =
        namedScope(scope, 'audio') && !sameValue(stored.audioTracks, storedAudioTracks(film));
      const rebuilt =
        apply && audioChanges ? await rebuildFeature(film, accountId, operatorId) : undefined;
      const feature = rebuilt?.ready ? rebuilt.file : undefined;
      let filmScope = scope;
      if (rebuilt && !rebuilt.ready) {
        say(
          `${film.slug}: the new feature ${rebuilt.file.id} is stored but its ladder is not whole yet (renditions ${
            rebuilt.heights.join(', ') || 'none'
          }): the film keeps playing its current one; run again to swap`,
        );
        tally.staged += 1;
        // The other groups of the run are written; the audio tracks wait with the feature that carries them.
        filmScope = new Set([...(scope ?? [])].filter((group) => group !== 'audio'));
        if (!filmScope.size) continue;
      }
      const plan = await planFilm(art.film, stored, filmScope, art.artwork, files, feature);
      if (!apply && audioChanges && operatorId) {
        const staged = await stagedFeature(film, accountId, operatorId);
        say(
          `${film.slug}: ${
            staged
              ? `the new feature is stored already (${staged.id}${staged.height ? `, ${staged.width}x${staged.height}` : ', not probed by Oxy yet'}); apply waits for its whole ladder, then swaps`
              : 'the new feature is not stored yet; apply encodes and stores it, waits for its whole ladder, then swaps'
          }`,
        );
      }
      const lines = planLines(plan);
      if (lines.length) {
        say(`${film.slug}: ${lines.length} change(s)`);
        for (const line of lines) say(`  ${line}`);
        tally.changed += 1;
        tally.fields += lines.length;
      } else {
        say(`${film.slug}: no changes`);
        tally.unchanged += 1;
      }
      // Its files first, then its block: a film is never written limited (or worldwide) while its files
      // say otherwise, and a failure of Oxy stops the run before the block changes (a rerun marks again).
      let restore: FileCountriesRestore = async () => undefined;
      if (action.kind !== 'none') {
        const fileIds = await filmFilesAfter(stored, plan);
        for (const line of fileLines(action, fileIds.length)) say(`  ${line}`);
        if (apply) {
          restore = await limitFiles(accountId, operatorId, fileIds, action);
          tally.files += 1;
        }
      }
      if (apply) await writtenOrRestored(restore, () => applyPlan(plan));
      // A feature just swapped in has its facts refreshed whatever the run's groups: the post names a new file.
      if (!inScope(scope, 'media') && !feature) continue;
      if (!apply) {
        say("  media: Oxy's facts of its files are read on apply, written only where they changed");
        continue;
      }
      const media = await refreshMedia(plan.postId);
      if (media.written) tally.media += 1;
      say(
        `  media: ${media.written ? "Oxy's facts written" : 'unchanged'}${
          media.pending ? ' (Oxy still preparing a file: queued)' : ''
        }`,
      );
    }
    const counts = `${tally.changed} film(s) with ${tally.fields} change(s), ${tally.created} to create, ${tally.unchanged} unchanged, ${tally.skipped} skipped`;
    if (!apply) say(`[${SCRIPT_NAME}] dry run, nothing written: ${counts}`);
    else if (!tally.changed && !tally.created && !tally.media && !tally.files && !tally.staged) {
      say(`[${SCRIPT_NAME}] nothing to write: every film matches its definition (${counts})`);
    } else {
      say(
        `[${SCRIPT_NAME}] written: ${counts}; media facts updated on ${tally.media}; files of ${tally.files} film(s) marked or released; ${tally.staged} feature(s) stored and waiting for their ladder`,
      );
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
