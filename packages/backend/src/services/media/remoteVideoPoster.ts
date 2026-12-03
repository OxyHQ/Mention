import type { IncomingMessage } from 'node:http';
import { SsrfRejection, safeFetch, type SafeFetchResult } from '@oxy.so/core/server';
import { isRefusedMediaHost } from '../../connectors/shared/blockedMediaHost';
import { logger } from '../../utils/logger';
import { mediaFetchOptions, MEDIA_UPSTREAM_SOCKET_TIMEOUT_MS } from '../../utils/mediaFetch';
import { extractPosterFrame } from '../../utils/videoPoster';
import { contentTypeFamily } from './mediaCache/mediaTypes';

/** Ceiling on the download and decode, even while new viewers keep joining. */
export const POSTER_MAX_REQUEST_DURATION_MS = 20_000;
/** Stop once there's enough video to look for an early keyframe. */
const POSTER_MAX_FETCH_BYTES = 24 * 1024 * 1024;

type RemotePoster =
  | { status: 'ready'; finalUrl: string; jpeg: Buffer }
  | { status: 'blocked' | 'unsupported'; finalUrl: string }
  | { status: 'forbidden'; finalUrl?: never }
  | { status: 'unavailable'; finalUrl?: string };

interface PosterJob {
  controller: AbortController;
  viewers: number;
  result: Promise<RemotePoster>;
}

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
    if (signal.aborted) return { status: 'unavailable' };
    if (error instanceof SsrfRejection) {
      logger.warn('[MediaPoster] Rejected redirect target', { reason: error.message });
      return { status: 'forbidden' };
    }
    logger.warn('[MediaPoster] Upstream fetch failed', {
      reason: error instanceof Error ? error.message : 'unknown',
    });
    return { status: 'unavailable' };
  }

  const { response, finalUrl } = upstream;
  if (signal.aborted) {
    response.destroy();
    return { status: 'unavailable', finalUrl };
  }
  if (isRefusedMediaHost(finalUrl)) {
    response.destroy();
    return { status: 'blocked', finalUrl };
  }
  if (response.statusCode !== 200) {
    response.destroy();
    logger.warn('[MediaPoster] Upstream returned non-OK status', { status: response.statusCode });
    return { status: 'unavailable', finalUrl };
  }

  const family = contentTypeFamily(response.headers);
  if (!family.startsWith('video/')) {
    response.destroy();
    logger.warn('[MediaPoster] Upstream is not a video', { contentType: family || 'unknown' });
    return { status: 'unsupported', finalUrl };
  }

  let prefix: Buffer;
  try {
    prefix = await readVideoPrefix(response, signal);
  } catch (error) {
    if (!signal.aborted) {
      logger.warn('[MediaPoster] Failed to read upstream prefix', {
        reason: error instanceof Error ? error.message : 'unknown',
      });
    }
    return { status: 'unavailable', finalUrl };
  }
  if (prefix.length === 0 || signal.aborted) return { status: 'unavailable', finalUrl };

  // ffmpeg only receives the local prefix. Its network and output caps still
  // apply, and cancellation can now stop a decode with no viewers.
  try {
    const poster = await extractPosterFrame(prefix, signal);
    if (signal.aborted) return { status: 'unavailable', finalUrl };
    if (poster.ok) return { status: 'ready', finalUrl, jpeg: poster.jpeg };
    logger.warn('[MediaPoster] Frame extraction failed', { reason: poster.reason });
  } catch (error) {
    if (!signal.aborted) throw error;
  }
  return { status: 'unavailable', finalUrl };
}

/** Keep a leading prefix and close the body on completion, failure or cancellation. */
function readVideoPrefix(response: IncomingMessage, signal: AbortSignal): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let settled = false;

    const finish = (buffer: Buffer): void => {
      if (settled) return;
      settled = true;
      signal.removeEventListener('abort', abort);
      resolve(buffer);
    };
    const fail = (error: unknown): void => {
      if (settled) return;
      settled = true;
      signal.removeEventListener('abort', abort);
      if (!response.destroyed) response.destroy();
      reject(error);
    };
    const abort = () => fail(signal.reason);

    response.setTimeout(MEDIA_UPSTREAM_SOCKET_TIMEOUT_MS, () =>
      fail(new Error('upstream socket idle timeout')),
    );
    response.on('data', (chunk: Buffer) => {
      if (settled) return;
      chunks.push(chunk);
      size += chunk.length;
      if (size >= POSTER_MAX_FETCH_BYTES) {
        finish(Buffer.concat(chunks, POSTER_MAX_FETCH_BYTES));
        response.destroy();
      }
    });
    response.once('end', () => finish(Buffer.concat(chunks, size)));
    response.once('close', () => fail(new Error('upstream video closed before completion')));
    response.once('error', fail);
    signal.addEventListener('abort', abort, { once: true });
  });
}
