import { spawn } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { CatalogFilm, FilmImage } from '@mention/shared-types';
import { safeFetch } from '@oxy.so/core/server';
import { config } from '../../config';
import { logger } from '../../utils/logger';
import { MEDIA_UPSTREAM_SOCKET_TIMEOUT_MS, mediaFetchOptions } from '../../utils/mediaFetch';
import { contentTypeFamily, MEDIA_IMAGE_TYPE_PREFIX } from '../media/mediaCache/mediaTypes';

/**
 * The share image ("OG image") of a Mention Watch title or a post's video: a 1200x630 JPEG drawn
 * from its artwork (a title whose license allows no derivatives shares its original artwork
 * instead, untouched: {@link filmShareImage}), served at `/watch/<id>/share.jpg` (a catalog film's id,
 * or a post's wide video) and
 * `/clips/<id>/share.jpg` and named by the page's `og:image`.
 *
 * Drawn by the ffmpeg the runtime image already ships: the artwork, cover-scaled, blurred and
 * darkened, fills the canvas; the artwork itself, contained, sits on top; a gradient darkens the
 * bottom, where the title logo (when there is one) stands at the left. No text is drawn.
 *
 * SANDBOX — the same as `utils/videoPoster.ts` and `utils/imageReencode.ts`: the inputs are
 * downloaded through the SSRF-guarded `safeFetch` (every hop validated, the connection pinned),
 * capped in bytes, into a private temp directory; ffmpeg reads only those local files with
 * `-protocol_whitelist file`, is launched with an argument array (no shell), is killed after a
 * wall-clock timeout, and its stdout is capped. The temp directory is removed in a `finally`.
 *
 * At most {@link MAX_CONCURRENT_RENDERS} renders run in the process; a request beyond them waits
 * briefly for a slot and then fails (the route answers 503 and the edge retries later). Concurrent
 * requests for the same image share one render.
 */

export const SHARE_IMAGE_WIDTH = 1200;
export const SHARE_IMAGE_HEIGHT = 630;
export const SHARE_IMAGE_TYPE = 'image/jpeg';

/** The share image's address beside its page: `<page>/share.jpg`. */
export function shareImageUrl(pageUrl: string): string {
  return `${pageUrl.replace(/\/+$/, '')}/share.jpg`;
}

/** The `og:image` fields of a page whose share image is drawn by this module. */
export function shareImageOg(pageUrl: string): {
  image: string;
  imageWidth: number;
  imageHeight: number;
  imageType: string;
} {
  return {
    image: shareImageUrl(pageUrl),
    imageWidth: SHARE_IMAGE_WIDTH,
    imageHeight: SHARE_IMAGE_HEIGHT,
    imageType: SHARE_IMAGE_TYPE,
  };
}

/** The artwork a title's share image is drawn from: its card art, else its backdrop, else its poster. */
export function filmShareArtwork(
  film: Pick<CatalogFilm, 'cardLandscape' | 'backdrop' | 'poster'>,
): string | undefined {
  return (film.cardLandscape ?? film.backdrop ?? film.poster)?.url;
}

/**
 * The artwork a title whose imagery may not be altered (a NoDerivatives license,
 * `filmArtworkMayBeAltered`) shares, AS PUBLISHED: its backdrop (a whole frame of the film or the
 * producers' own still, nothing added), else its poster. Never its card art, which may be a design.
 * Its file at its own size (`url`, never a rendition), so no share image is drawn for it.
 */
export function filmOriginalArtwork(
  film: Pick<CatalogFilm, 'backdrop' | 'poster'>,
): FilmImage | undefined {
  return film.backdrop ?? film.poster;
}

/**
 * The `og:image` fields of a title shared with its original artwork: the file itself, at its own
 * address, size and type (known only once its host has said it, {@link originalImageType}).
 */
export function originalArtworkOg(
  artwork: FilmImage,
  type?: string,
): { image: string; imageWidth?: number; imageHeight?: number; imageType?: string } {
  return {
    image: artwork.url,
    ...(artwork.width && artwork.height
      ? { imageWidth: artwork.width, imageHeight: artwork.height }
      : {}),
    ...(type ? { imageType: type } : {}),
  };
}

/** What `/watch/<slug>/share.jpg` answers for a title: the drawn image, or its original artwork. */
export type FilmShareImage =
  { kind: 'drawn'; source: ShareImageSource } | { kind: 'original'; artwork: FilmImage } | null;

/**
 * A title's share image: drawn from its artwork and title logo where its license lets Mention alter
 * its imagery, else its original artwork as published (sent to the file itself, never redrawn,
 * resized, cropped or letterboxed). Null: nothing to show.
 */
export function filmShareImage(
  film: Pick<CatalogFilm, 'cardLandscape' | 'backdrop' | 'poster' | 'titleLogo'>,
  artworkMayBeAltered: boolean,
): FilmShareImage {
  if (!artworkMayBeAltered) {
    const artwork = filmOriginalArtwork(film);
    return artwork ? { kind: 'original', artwork } : null;
  }
  const artworkUrl = filmShareArtwork(film);
  if (!artworkUrl) return null;
  const logoUrl = film.titleLogo?.url;
  return { kind: 'drawn', source: { artworkUrl, ...(logoUrl ? { logoUrl } : {}) } };
}

/** The image types an original artwork is stated as (`og:image:type`); any other is left unsaid. */
const ORIGINAL_IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);
/** Original artworks whose type is remembered: a file's address names one file, its type never changes. */
const MAX_REMEMBERED_TYPES = 512;
const ORIGINAL_TYPE_TIMEOUT_MS = 3_000;
const originalTypes = new Map<string, string | null>();

/**
 * The content type an original artwork's host serves it with (a `HEAD`, through the SSRF-guarded
 * fetcher, redirects followed), remembered per address; undefined when it cannot be told, and
 * the page then states no `og:image:type` rather than a wrong one.
 */
export async function originalImageType(url: string): Promise<string | undefined> {
  const known = originalTypes.get(url);
  if (known !== undefined) return known ?? undefined;
  let type: string | null = null;
  try {
    const options = mediaFetchOptions(AbortSignal.timeout(ORIGINAL_TYPE_TIMEOUT_MS));
    const { response } = await safeFetch(url, {
      ...options,
      method: 'HEAD',
      headers: { ...options.headers, Accept: IMAGE_ACCEPT },
    });
    response.destroy();
    const family = contentTypeFamily(response.headers);
    if (response.statusCode === 200 && ORIGINAL_IMAGE_TYPES.has(family)) type = family;
  } catch (error) {
    logger.warn('[ShareImage] Original artwork type unknown', {
      reason: error instanceof Error ? error.message : 'unknown',
    });
    // Not remembered: the next page asks again.
    return undefined;
  }
  if (originalTypes.size >= MAX_REMEMBERED_TYPES) originalTypes.clear();
  originalTypes.set(url, type);
  return type ?? undefined;
}

/** Renders the process runs at once. */
const MAX_CONCURRENT_RENDERS = 2;
/** Requests that may wait for a slot; more fail at once. */
const MAX_WAITING_RENDERS = 8;
/** How long a request waits for a slot before it fails. */
const RENDER_SLOT_WAIT_MS = 5_000;
/** Ceiling on downloading the inputs. */
const DOWNLOAD_TIMEOUT_MS = 15_000;
/** Cap on one downloaded input (artwork or logo). */
const MAX_INPUT_BYTES = 15 * 1024 * 1024;
/** Hard wall-clock ceiling for the ffmpeg run. */
const FFMPEG_TIMEOUT_MS = 10_000;
/** Cap on the JPEG bytes buffered from ffmpeg's stdout. */
const MAX_OUTPUT_BYTES = 4 * 1024 * 1024;
/** The types asked of the artwork's host: ffmpeg cannot rely on AVIF, which CDNs serve when `Accept` lists it. */
const IMAGE_ACCEPT = 'image/webp,image/jpeg,image/png';

/** The title logo's box at the bottom-left: about 40% of the width, never taller than this. */
const LOGO_MAX_WIDTH = 480;
const LOGO_MAX_HEIGHT = 180;
const LOGO_MARGIN_X = 64;
const LOGO_MARGIN_BOTTOM = 56;

/**
 * The ffmpeg argument array (NEVER a shell string) that draws the share image from a local
 * artwork file and, when given, a local transparent title logo.
 */
export function buildShareImageArgs(artworkPath: string, logoPath?: string): string[] {
  const w = SHARE_IMAGE_WIDTH;
  const h = SHARE_IMAGE_HEIGHT;
  const graph = [
    // The artwork, cover-scaled, blurred and darkened, fills the canvas.
    `[0:v]scale=${w}:${h}:force_original_aspect_ratio=increase,crop=${w}:${h},gblur=sigma=30,` +
      'colorchannelmixer=rr=0.45:gg=0.45:bb=0.45,setsar=1[bg]',
    // The artwork itself, contained, centred on top.
    `[0:v]scale=${w}:${h}:force_original_aspect_ratio=decrease,setsar=1[fg]`,
    '[bg][fg]overlay=x=(W-w)/2:y=(H-h)/2[base]',
    // A gradient darkens the bottom 60%.
    `color=c=black:s=${w}x${h},format=rgba,geq=r=0:g=0:b=0:a='220*pow(clip((Y-H*0.4)/(H*0.6),0,1),1.5)'[grad]`,
    `[base][grad]overlay=0:0${logoPath ? '[shade]' : ',format=yuvj420p[out]'}`,
    ...(logoPath
      ? [
          `[1:v]scale=${LOGO_MAX_WIDTH}:${LOGO_MAX_HEIGHT}:force_original_aspect_ratio=decrease[logo]`,
          `[shade][logo]overlay=x=${LOGO_MARGIN_X}:y=H-h-${LOGO_MARGIN_BOTTOM},format=yuvj420p[out]`,
        ]
      : []),
  ].join(';');
  return [
    '-loglevel',
    'error',
    '-nostdin',
    '-protocol_whitelist',
    'file',
    '-i',
    artworkPath,
    ...(logoPath ? ['-protocol_whitelist', 'file', '-i', logoPath] : []),
    '-filter_complex',
    graph,
    '-map',
    '[out]',
    '-frames:v',
    '1',
    '-c:v',
    'mjpeg',
    '-q:v',
    '3',
    '-f',
    'image2',
    '-',
  ];
}

export type ShareImageResult =
  | { ok: true; jpeg: Buffer }
  | {
      ok: false;
      reason: 'busy' | 'artwork-unavailable' | 'timeout' | 'output-too-large' | 'undecodable';
    };

export interface ShareImageSource {
  artworkUrl: string;
  logoUrl?: string;
}

const inFlight = new Map<string, Promise<ShareImageResult>>();

/**
 * The share image of `source`, drawn once for concurrent requests of the same `key` (which must
 * name the source: its URLs change when the artwork does).
 */
export function renderShareImage(key: string, source: ShareImageSource): Promise<ShareImageResult> {
  const running = inFlight.get(key);
  if (running) return running;
  const job = withRenderSlot(() => render(source)).finally(() => {
    if (inFlight.get(key) === job) inFlight.delete(key);
  });
  inFlight.set(key, job);
  return job;
}

let activeRenders = 0;
const waiting: Array<() => void> = [];

async function withRenderSlot(run: () => Promise<ShareImageResult>): Promise<ShareImageResult> {
  if (!(await acquireSlot())) return { ok: false, reason: 'busy' };
  try {
    return await run();
  } finally {
    const next = waiting.shift();
    // The slot passes to the next waiter as it is, else frees.
    if (next) next();
    else activeRenders -= 1;
  }
}

function acquireSlot(): Promise<boolean> {
  if (activeRenders < MAX_CONCURRENT_RENDERS) {
    activeRenders += 1;
    return Promise.resolve(true);
  }
  if (waiting.length >= MAX_WAITING_RENDERS) return Promise.resolve(false);
  return new Promise<boolean>((resolve) => {
    const grant = () => {
      clearTimeout(timer);
      resolve(true);
    };
    const timer = setTimeout(() => {
      const index = waiting.indexOf(grant);
      if (index >= 0) waiting.splice(index, 1);
      resolve(false);
    }, RENDER_SLOT_WAIT_MS);
    waiting.push(grant);
  });
}

async function render(source: ShareImageSource): Promise<ShareImageResult> {
  const dir = await mkdtemp(join(tmpdir(), 'mention-share-'));
  try {
    const signal = AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS);
    const [artwork, logo] = await Promise.all([
      downloadImage(source.artworkUrl, signal),
      source.logoUrl ? downloadImage(source.logoUrl, signal) : Promise.resolve(null),
    ]);
    if (!artwork) return { ok: false, reason: 'artwork-unavailable' };
    const artworkPath = join(dir, 'artwork.bin');
    await writeFile(artworkPath, artwork);
    // A logo that cannot be read leaves the image without it rather than without an image.
    let logoPath: string | undefined;
    if (logo) {
      logoPath = join(dir, 'logo.bin');
      await writeFile(logoPath, logo);
    }
    return await runFfmpeg(buildShareImageArgs(artworkPath, logoPath));
  } finally {
    await rm(dir, { recursive: true, force: true }).catch((error: unknown) => {
      logger.warn('[ShareImage] Failed to remove temp dir', {
        reason: error instanceof Error ? error.message : 'unknown',
      });
    });
  }
}

/** An image's bytes, through the SSRF-guarded fetcher and capped; null when it cannot be read. */
async function downloadImage(url: string, signal: AbortSignal): Promise<Buffer | null> {
  try {
    const options = mediaFetchOptions(signal);
    const { response } = await safeFetch(url, {
      ...options,
      headers: { ...options.headers, Accept: IMAGE_ACCEPT },
    });
    const family = contentTypeFamily(response.headers);
    if (
      response.statusCode !== 200 ||
      !family.startsWith(MEDIA_IMAGE_TYPE_PREFIX) ||
      family === 'image/svg+xml'
    ) {
      response.destroy();
      return null;
    }
    const declared = Number(response.headers['content-length']);
    if (Number.isFinite(declared) && declared > MAX_INPUT_BYTES) {
      response.destroy();
      return null;
    }
    response.setTimeout(MEDIA_UPSTREAM_SOCKET_TIMEOUT_MS, () =>
      response.destroy(new Error('upstream socket idle timeout')),
    );
    const chunks: Buffer[] = [];
    let bytes = 0;
    for await (const chunk of response) {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
      bytes += buffer.length;
      if (bytes > MAX_INPUT_BYTES) {
        response.destroy();
        return null;
      }
      chunks.push(buffer);
    }
    return bytes > 0 ? Buffer.concat(chunks) : null;
  } catch (error) {
    logger.warn('[ShareImage] Input fetch failed', {
      reason: error instanceof Error ? error.message : 'unknown',
    });
    return null;
  }
}

function runFfmpeg(args: string[]): Promise<ShareImageResult> {
  return new Promise<ShareImageResult>((resolve) => {
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(config.media.ffmpegPath, args, { stdio: ['ignore', 'pipe', 'ignore'] });
    } catch (error) {
      logger.warn('[ShareImage] ffmpeg spawn threw', {
        reason: error instanceof Error ? error.message : 'unknown',
      });
      resolve({ ok: false, reason: 'undecodable' });
      return;
    }

    const chunks: Buffer[] = [];
    let outputBytes = 0;
    let settled = false;
    const settle = (result: ShareImageResult): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };
    const timer = setTimeout(() => {
      if (!child.killed) child.kill('SIGKILL');
      logger.warn('[ShareImage] ffmpeg timed out', { timeoutMs: FFMPEG_TIMEOUT_MS });
      settle({ ok: false, reason: 'timeout' });
    }, FFMPEG_TIMEOUT_MS);

    child.on('error', (error: Error) => {
      logger.warn('[ShareImage] ffmpeg process error', { reason: error.message });
      settle({ ok: false, reason: 'undecodable' });
    });
    const stdout = child.stdout;
    if (stdout === null) {
      if (!child.killed) child.kill('SIGKILL');
      settle({ ok: false, reason: 'undecodable' });
      return;
    }
    stdout.on('data', (chunk: Buffer) => {
      if (settled) return;
      outputBytes += chunk.length;
      if (outputBytes > MAX_OUTPUT_BYTES) {
        if (!child.killed) child.kill('SIGKILL');
        settle({ ok: false, reason: 'output-too-large' });
        return;
      }
      chunks.push(chunk);
    });
    child.on('close', (code: number | null) => {
      if (code !== 0 || chunks.length === 0) {
        settle({ ok: false, reason: 'undecodable' });
        return;
      }
      settle({ ok: true, jpeg: Buffer.concat(chunks) });
    });
  });
}
