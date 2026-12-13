import type { IncomingMessage } from 'node:http';
import { SsrfRejection, safeFetch, type SafeFetchResult } from '@oxy.so/core/server';
import { logger } from '../../utils/logger';
import { mediaFetchOptions, MEDIA_UPSTREAM_SOCKET_TIMEOUT_MS } from '../../utils/mediaFetch';
import { extractPosterFrame } from '../../utils/videoPoster';
import { contentTypeFamily } from './mediaCache/mediaTypes';

/** Ceiling on the download and decode, even while new viewers keep joining. */
export const POSTER_MAX_REQUEST_DURATION_MS = 20_000;
/** Stop once there's enough video to look for an early keyframe. */
const POSTER_MAX_FETCH_BYTES = 24 * 1024 * 1024;

/**
 * Why no frame came, for the negative memo: `lasting` when the same source would
 * fail the same way next time (gone, refused, no decodable frame in its prefix),
 * `passing` when it may not (unreachable, too slow, ffmpeg could not run).
 */
export type PosterFailure = 'lasting' | 'passing';

type RemotePoster =
  | { status: 'ready'; finalUrl: string; jpeg: Buffer }
  | { status: 'unsupported'; finalUrl: string }
  | { status: 'forbidden'; finalUrl?: never }
  | { status: 'unavailable'; finalUrl?: string; failure: PosterFailure };

/** Upstream statuses that say the source itself is unavailable, as the proxy's memo reads them. */
const LASTING_UPSTREAM_STATUSES = new Set([401, 403, 404, 410, 451]);

interface PosterJob {
  controller: AbortController;
  viewers: number;
  result: Promise<RemotePoster>;
}

class VideoPrefixReadError extends Error {}

const inFlight = new Map<string, PosterJob>();

/** Share an active attempt for the exact source URL. The HTTP caller owns access
 * checks and response headers. Finished results live only in the existing caches.
 */
export async function loadRemoteVideoPoster(
  url: string,
  signal: AbortSignal,
): Promise<RemotePoster | undefined> {
  if (signal.aborted) return undefined;

  let job = inFlight.get(url);
  if (!job) {
    const controller = new AbortController();
    const jobSignal = AbortSignal.any([
      controller.signal,
      AbortSignal.timeout(POSTER_MAX_REQUEST_DURATION_MS),
    ]);
    const entry: PosterJob = {
      controller,
      viewers: 0,
      result: loadPoster(url, jobSignal).finally(() => {
        if (inFlight.get(url) === entry) inFlight.delete(url);
      }),
    };
    inFlight.set(url, entry);
    job = entry;
  }

  job.viewers += 1;
  let cancelWait = () => {};
  const cancelled = new Promise<undefined>((resolve) => {
    cancelWait = () => resolve(undefined);
    signal.addEventListener('abort', cancelWait, { once: true });
  });
  try {
    return await Promise.race([job.result, cancelled]);
  } finally {
    signal.removeEventListener('abort', cancelWait);
    job.viewers -= 1;
    if (job.viewers === 0 && inFlight.get(url) === job) {
      inFlight.delete(url);
      job.controller.abort();
    }
  }
}

async function loadPoster(url: string, signal: AbortSignal): Promise<RemotePoster> {
  let upstream: SafeFetchResult;
  try {
    // Every redirect still passes through the media proxy's pinned-address fetch.
    upstream = await safeFetch(url, mediaFetchOptions(signal));
  } catch (error) {
    if (signal.aborted) return { status: 'unavailable', failure: 'passing' };
    if (error instanceof SsrfRejection) {
      logger.warn('[MediaPoster] Rejected redirect target', { reason: error.message });
      return { status: 'forbidden' };
    }
    logger.warn('[MediaPoster] Upstream fetch failed', {
      reason: error instanceof Error ? error.message : 'unknown',
    });
    return { status: 'unavailable', failure: 'passing' };
  }

  const { response, finalUrl } = upstream;
  if (signal.aborted) {
    response.destroy();
    return { status: 'unavailable', finalUrl, failure: 'passing' };
  }
  if (response.statusCode !== 200) {
    response.destroy();
    logger.warn('[MediaPoster] Upstream returned non-OK status', { status: response.statusCode });
    const lasting = LASTING_UPSTREAM_STATUSES.has(response.statusCode ?? 0);
    return { status: 'unavailable', finalUrl, failure: lasting ? 'lasting' : 'passing' };
  }

  const family = contentTypeFamily(response.headers);
  if (!family.startsWith('video/')) {
    response.destroy();
    logger.warn('[MediaPoster] Upstream is not a video', { contentType: family || 'unknown' });
    return { status: 'unsupported', finalUrl };
  }

  const prefix = readVideoPrefix(response, signal);
  try {
    // Start reading before opening the temp file so the stream has an error
    // listener and an idle timeout from the moment we take ownership of it.
    const first = await prefix.next();
    if (signal.aborted) return { status: 'unavailable', finalUrl, failure: 'passing' };
    if (first.done) return { status: 'unavailable', finalUrl, failure: 'lasting' };

    // Keep only the stream's buffered chunks in memory. ffmpeg still sees the
    // same seekable local file and the same capped prefix.
    const poster = await extractPosterFrame(prependChunk(first.value, prefix), signal);
    if (signal.aborted) return { status: 'unavailable', finalUrl, failure: 'passing' };
    if (poster.ok) return { status: 'ready', finalUrl, jpeg: poster.jpeg };
    logger.warn('[MediaPoster] Frame extraction failed', { reason: poster.reason });
    // The same bytes give the same answer; a decoder that timed out or could not start may not.
    const lasting = poster.reason === 'no-frame' || poster.reason === 'output-too-large';
    return { status: 'unavailable', finalUrl, failure: lasting ? 'lasting' : 'passing' };
  } catch (error) {
    if (!signal.aborted) {
      if (!(error instanceof VideoPrefixReadError)) throw error;
      logger.warn('[MediaPoster] Failed to read upstream prefix', {
        reason: error.message,
      });
    }
  } finally {
    await prefix.return();
  }
  return { status: 'unavailable', finalUrl, failure: 'passing' };
}

async function* prependChunk(first: Buffer, rest: AsyncIterable<Buffer>): AsyncGenerator<Buffer> {
  yield first;
  yield* rest;
}

/** Keep a leading prefix and close the body on completion, failure or cancellation. */
async function* readVideoPrefix(
  response: IncomingMessage,
  signal: AbortSignal,
): AsyncGenerator<Buffer, void> {
  const abort = () => response.destroy(new Error('upstream video cancelled'));
  signal.addEventListener('abort', abort, { once: true });
  try {
    response.setTimeout(MEDIA_UPSTREAM_SOCKET_TIMEOUT_MS, () =>
      response.destroy(new Error('upstream socket idle timeout')),
    );
    let remaining = POSTER_MAX_FETCH_BYTES;
    for await (const chunk of response as AsyncIterable<Buffer>) {
      if (chunk.length >= remaining) {
        yield chunk.subarray(0, remaining);
        break;
      }
      remaining -= chunk.length;
      yield chunk;
    }
  } catch (error) {
    throw new VideoPrefixReadError(error instanceof Error ? error.message : 'unknown');
  } finally {
    signal.removeEventListener('abort', abort);
    if (!response.destroyed) response.destroy();
  }
}
