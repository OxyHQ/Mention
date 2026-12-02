import { createWriteStream } from 'node:fs';
import {
  databaseNow,
  recordFederatedPoster,
  reviveFederatedFiles,
} from '../../../db/federation/mediaDeletionRepository';
import { mkdtemp, open, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import type { IncomingMessage } from 'node:http';

import {
  findDueMediaCacheEntries,
  incrementMediaCacheFailCount,
  markMediaCacheFailed,
  scheduleMediaCacheRetry,
} from '../../../db/federation/mediaCacheRepository';
import { logger } from '../../../utils/logger';
import { SsrfRejection, safeFetch } from '@oxy.so/core/server';
import { mediaFetchOptions } from '../../../utils/mediaFetch';
import { extractPosterFrame } from '../../../utils/videoPoster';
import { reencodeFirstFrame } from '../../../utils/imageReencode';
import {
  IMAGE_SNIFF_BYTES,
  isAnimatedImage,
  isWebSafeImageType,
  sniffImageMime,
} from './imageSniff';
import { CachedFileGoneError, recordCachedMedia, releaseCacheFiles } from './cacheFileGuard';
import { contentTypeFamily } from './mediaTypes';
import {
  MEDIA_CACHE_POSTER_PREFIX_BYTES,
  MEDIA_CACHE_WORKER_BATCH_SIZE,
  MEDIA_CACHE_WORKER_CONCURRENCY,
} from './constants';
import {
  classifyFailure,
  isAllowedByDownloadPolicy,
  isVideoType,
  maxBytesForDownload,
  type MediaDownloadPolicy,
} from './policy';
import {
  MediaStoreUnavailableError,
  isMediaCacheEnabled,
  uploadCachedMedia,
  uploadFederatedMedia,
  type CachedMediaSource,
  type UploadedAsset,
  isMediaStoreThrottled,
  OxyMediaOwnedElsewhereError,
} from './oxyMediaStore';

/** Random bytes for temp filenames (collision resistance). */
const TEMP_NAME_RANDOM_BYTES = 16;
/** Per-download temp directory prefix under the OS tmpdir. */
const TEMP_DIR_PREFIX = 'mention-media-cache-';
/** Idle socket timeout while streaming the body to a temp file. */
const DOWNLOAD_SOCKET_TIMEOUT_MS = 30_000;
/** HTTP status that carries a full body we can cache. */
const HTTP_OK = 200;
/** MIME type for the extracted video poster image uploaded to Oxy. */
const POSTER_CONTENT_TYPE = 'image/jpeg';
/** Derived filename for the extracted video poster image. */
const POSTER_FILENAME = 'poster.jpg';

interface DownloadResult {
  filePath: string;
  contentType: string;
  sizeBytes: number;
}

type DownloadOutcome =
  | { ok: true; download: DownloadResult }
  | { ok: false; reason: 'not-media' | 'too-large' | 'upstream-error' | 'ssrf'; status?: number };

type MediaUploader = (source: CachedMediaSource) => Promise<UploadedAsset>;

type SniffedImageOutcome =
  | { ok: true; download: DownloadResult; reencoded: boolean }
  | { ok: false; reason: 'not-media' | 'undecodable' | 'too-large' | 'reencode-failed' };

/**
 * For a download whose policy sniffs (`MediaDownloadPolicy.sniffImage`): decide
 * what the downloaded file IS from its magic bytes, and produce the file to
 * store.
 *
 *  - not a raster image (HTML, SVG, XML, anything unrecognised) → `not-media`,
 *    whatever the host declared;
 *  - a web-format still within `maxStoredBytes` → stored as-is, typed by its
 *    bytes (so a JPEG served as `text/plain` is stored as `image/jpeg`);
 *  - larger, animated, or in a format browsers do not render → re-encoded as a
 *    first-frame still (`utils/imageReencode.ts`) and stored instead — never
 *    dropped. An animated web-format image within the cap whose re-encode fails
 *    is stored as-is (it still renders); otherwise a decode failure is
 *    `undecodable`, and an ffmpeg that could not run (timeout, spawn) is the
 *    transient `reencode-failed`.
 */
async function prepareSniffedImage(
  download: DownloadResult,
  dir: string,
  maxStoredBytes: number,
): Promise<SniffedImageOutcome> {
  const head = await readFilePrefix(download.filePath, IMAGE_SNIFF_BYTES);
  const mime = sniffImageMime(head);
  if (!mime) {
    logger.info('[MediaCache] Sniffed download is not a raster image', {
      declared: download.contentType || 'unknown',
    });
    return { ok: false, reason: 'not-media' };
  }
  const storableAsIs = isWebSafeImageType(mime) && download.sizeBytes <= maxStoredBytes;
  if (storableAsIs && !isAnimatedImage(head, mime)) {
    return { ok: true, download: { ...download, contentType: mime }, reencoded: false };
  }

  const reencoded = await reencodeFirstFrame(download.filePath);
  if (!reencoded.ok) {
    if (storableAsIs) {
      // Animated, and its first frame could not be taken: the original renders.
      return { ok: true, download: { ...download, contentType: mime }, reencoded: false };
    }
    return {
      ok: false,
      reason:
        reencoded.reason === 'timeout' || reencoded.reason === 'spawn-failed'
          ? 'reencode-failed'
          : 'undecodable',
    };
  }
  if (reencoded.buffer.length > maxStoredBytes) return { ok: false, reason: 'too-large' };
  const filePath = join(dir, `${randomBytes(TEMP_NAME_RANDOM_BYTES).toString('hex')}.img`);
  await writeFile(filePath, reencoded.buffer);
  return {
    ok: true,
    download: { filePath, contentType: reencoded.contentType, sizeBytes: reencoded.buffer.length },
    reencoded: true,
  };
}

/**
 * Stream a remote media body to a local temp file, enforcing the per-type size
 * cap. Never buffers the whole body in memory. The caller owns cleanup of the
 * temp directory (passed in) in its `finally`.
 *
 * `policy` optionally NARROWS the accepted content types and the byte cap for
 * call sites whose media is tighter than "any federated media" (see
 * {@link MediaDownloadPolicy}); omitting it applies the generic rules unchanged.
 */
async function downloadToTempFile(
  remoteUrl: string,
  dir: string,
  policy?: MediaDownloadPolicy,
): Promise<DownloadOutcome> {
  const abortController = new AbortController();
  let response: IncomingMessage | null = null;

  try {
    const upstream = await safeFetch(remoteUrl, mediaFetchOptions(abortController.signal));
    response = upstream.response;
  } catch (error) {
    if (error instanceof SsrfRejection) {
      logger.warn('[MediaCache] Worker rejected SSRF target', { reason: error.message });
      return { ok: false, reason: 'ssrf' };
    }
    logger.warn('[MediaCache] Worker upstream fetch failed', {
      reason: error instanceof Error ? error.message : 'unknown',
    });
    return { ok: false, reason: 'upstream-error' };
  }

  const status = response.statusCode ?? 0;
  if (status !== HTTP_OK) {
    response.resume();
    logger.warn('[MediaCache] Worker upstream returned non-OK', { status });
    return { ok: false, reason: 'upstream-error', status };
  }

  const contentType = contentTypeFamily(response.headers);
  // A sniffing policy decides from the BYTES after the download (see
  // `prepareSniffedImage`); the declared type is not trusted in either direction.
  if (!policy?.sniffImage && !isAllowedByDownloadPolicy(contentType, policy)) {
    response.destroy();
    logger.info('[MediaCache] Worker skipping non-cacheable media type', {
      contentType: contentType || 'unknown',
    });
    return { ok: false, reason: 'not-media' };
  }

  const maxBytes = maxBytesForDownload(contentType, policy);

  // Reject over-large declared bodies up front (streamed bytes are capped too).
  const declared = Number(response.headers['content-length']);
  if (Number.isFinite(declared) && declared > maxBytes) {
    response.destroy();
    logger.info('[MediaCache] Worker skipping over-cap media (declared)', {
      declared,
      maxBytes,
      contentType,
    });
    return { ok: false, reason: 'too-large' };
  }

  const filePath = join(dir, `${randomBytes(TEMP_NAME_RANDOM_BYTES).toString('hex')}.bin`);

  response.setTimeout(DOWNLOAD_SOCKET_TIMEOUT_MS, () => {
    response?.destroy(new Error('upstream socket idle timeout'));
  });

  // Enforce the byte cap mid-stream: destroy the socket the moment we exceed it
  // rather than silently truncating (LOG the skip, never store a partial file).
  let streamed = 0;
  let overCap = false;
  response.on('data', (chunk: Buffer) => {
    streamed += chunk.length;
    if (streamed > maxBytes && !overCap) {
      overCap = true;
      logger.info('[MediaCache] Worker aborting over-cap media (streamed)', {
        streamed,
        maxBytes,
        contentType,
      });
      response?.destroy(new Error('media exceeds size cap'));
    }
  });

  const out = createWriteStream(filePath);
  try {
    await pipeline(response, out);
  } catch (error) {
    if (overCap) {
      return { ok: false, reason: 'too-large' };
    }
    logger.warn('[MediaCache] Worker stream-to-disk failed', {
      reason: error instanceof Error ? error.message : 'unknown',
    });
    return { ok: false, reason: 'upstream-error' };
  }

  const { size } = await stat(filePath);
  return { ok: true, download: { filePath, contentType, sizeBytes: size } };
}

/** Read a bounded leading prefix of a local file (for poster extraction). */
async function readFilePrefix(filePath: string, maxBytes: number): Promise<Buffer> {
  const handle = await open(filePath, 'r');
  try {
    const buffer = Buffer.alloc(maxBytes);
    const { bytesRead } = await handle.read(buffer, 0, maxBytes, 0);
    return buffer.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

/**
 * Process a single `pending` cache entry: download → upload to Oxy → (video)
 * extract+upload poster → mark `cached`. On failure, apply backoff or give up
 * (`failed`) per the policy. Idempotent and self-cleaning (temp dir removed in
 * `finally`). Best-effort cleanup of an orphaned media upload if the poster
 * step throws after the media upload succeeded.
 *
 * Answers `'budget-spent'` when Oxy refused the write because this app's
 * media-write budget for the window is gone. That is not a property of this
 * entry, and the caller uses it to stop the sweep rather than buying one
 * refusal per remaining entry (the failure is handled here either way, so the
 * signal is a RETURN value and not a rejection).
 */
async function processEntry(remoteUrl: string): Promise<'done' | 'budget-spent'> {
  const dir = await mkdtemp(join(tmpdir(), TEMP_DIR_PREFIX));
  let uploadedMediaFileId: string | undefined;
  let budgetSpent = false;

  try {
    const outcome = await downloadToTempFile(remoteUrl, dir);

    if (!outcome.ok) {
      // not-media / too-large / gone media are permanent for this URL → mark failed (proxy-only).
      if (isPermanentCacheFailure(outcome)) {
        await markMediaCacheFailed(remoteUrl);
        return 'done';
      }
      // Transient (upstream-error / ssrf) → backoff or give up.
      await applyFailureBackoff(remoteUrl);
      return 'done';
    }

    const { filePath, contentType, sizeBytes } = outcome.download;
    const media = await uploadCachedMedia({
      filePath,
      contentType,
      originalName: deriveFilename(remoteUrl, contentType),
      sizeBytes,
    });
    uploadedMediaFileId = media.oxyFileId;

    let posterFileId: string | undefined;
    if (isVideoType(contentType)) {
      posterFileId = await extractAndUploadPoster(filePath, dir, uploadCachedMedia);
    }

    // Under the files' locks, and only if Oxy still has them (`cacheFileGuard.ts`).
    await recordCachedMedia(remoteUrl, {
      oxyFileId: media.oxyFileId,
      posterFileId,
      contentType,
      sizeBytes,
    });
    return 'done';
  } catch (error) {
    if (error instanceof MediaStoreUnavailableError) {
      // Upload capability is not available — do NOT churn failCount toward a
      // permanent `failed`; just log. The job-level guard prevents reaching here.
      logger.error('[MediaCache] Media store unavailable during caching', {
        reason: error.message,
      });
    } else if (isMediaStoreThrottled(error)) {
      // The budget for this window is spent, which says nothing about THIS
      // entry: no failure is counted against it (a fail count would push a
      // perfectly good URL toward `failed` for being queued at a busy minute)
      // and no warn line is emitted — the store logs the pause once per window.
      logger.debug('[MediaCache] Entry deferred; media-write budget spent', { remoteUrl });
      budgetSpent = true;
    } else if (error instanceof CachedFileGoneError) {
      // Oxy handed back an existing file (content-hash dedupe) that an eviction
      // deleted before this entry could record it. Nothing is wrong with the
      // URL: back off, and the next attempt uploads a new file.
      logger.info('[MediaCache] Upload deduplicated onto a file evicted meanwhile; retrying', {
        remoteUrl,
      });
      await applyFailureBackoff(remoteUrl);
    } else {
      logger.warn('[MediaCache] Worker entry failed', {
        reason: error instanceof Error ? error.message : 'unknown',
      });
      await applyFailureBackoff(remoteUrl);
    }

    // Clean up an orphaned media upload if a later step threw — unless another
    // record holds the same file: Oxy keeps one cache row per content hash, so
    // this upload may have been handed an id another entry (or a GIF) already
    // shows. A cleanup that fails, or is skipped, leaves at worst an orphan
    // nothing holds, which Oxy's retention collects (`mediaCacheHolders.ts`).
    if (uploadedMediaFileId) {
      await releaseUnheldUpload(uploadedMediaFileId, remoteUrl).catch((cleanupError: unknown) => {
        logger.warn('[MediaCache] Failed to clean up orphaned media upload', {
          oxyFileId: uploadedMediaFileId,
          reason: cleanupError instanceof Error ? cleanupError.message : 'unknown',
        });
      });
    }
  } finally {
    await rm(dir, { recursive: true, force: true }).catch((error: unknown) => {
      logger.warn('[MediaCache] Failed to remove worker temp dir', {
        reason: error instanceof Error ? error.message : 'unknown',
      });
    });
  }

  return budgetSpent ? 'budget-spent' : 'done';
}

/**
 * Delete an upload this entry will not record, if no other record holds its
 * file — under the file's lock (`releaseCacheFiles`), like every cache delete.
 */
async function releaseUnheldUpload(oxyFileId: string, remoteUrl: string): Promise<void> {
  const release = await releaseCacheFiles([oxyFileId], { excludeRemoteUrls: [remoteUrl] });
  if (release.outcome === 'failed') throw release.reason;
  if (release.outcome === 'budget-spent') throw new Error('media-write budget spent');
}

/**
 * Extract a poster frame from the local video file and upload it to Oxy. The
 * (small, bounded) JPEG is written to a temp file inside the worker's `dir` and
 * streamed to Oxy, keeping the upload boundary uniformly file-stream based.
 */
async function extractAndUploadPoster(
  filePath: string,
  dir: string,
  upload: MediaUploader,
): Promise<string | undefined> {
  const prefix = await readFilePrefix(filePath, MEDIA_CACHE_POSTER_PREFIX_BYTES);
  if (prefix.length === 0) return undefined;

  const poster = await extractPosterFrame(prefix);
  if (!poster.ok) {
    logger.info('[MediaCache] Poster extraction yielded no frame', { reason: poster.reason });
    return undefined;
  }

  const posterPath = join(dir, `${randomBytes(TEMP_NAME_RANDOM_BYTES).toString('hex')}.jpg`);
  await writeFile(posterPath, poster.jpeg);
  const uploaded = await upload({
    filePath: posterPath,
    contentType: POSTER_CONTENT_TYPE,
    originalName: POSTER_FILENAME,
    sizeBytes: poster.jpeg.byteLength,
  });
  return uploaded.oxyFileId;
}

export interface PersistedFederatedMedia {
  oxyFileId: string;
  posterFileId?: string;
  contentType: string;
  sizeBytes: number;
}

type FederatedMediaPersistFailureReason =
  | Extract<DownloadOutcome, { ok: false }>['reason']
  /** A sniffing download whose bytes could not be decoded into a still. */
  | 'undecodable'
  /** A sniffing download whose re-encoder could not run (timeout, spawn) — transient. */
  | 'reencode-failed'
  | 'disabled'
  | 'store-unavailable'
  /**
   * Oxy's media-write budget for this app is spent for the window. Not a
   * property of the file: the caller defers it by `retryAfterMs` and counts no
   * attempt against it.
   */
  | 'budget-spent'
  | 'upload-failed'
  /** 409 `FEDERATED_MEDIA_OWNED_ELSEWHERE` — permanent: the bytes are someone else's in Oxy. */
  | 'owned-elsewhere';

export type PersistFederatedMediaResult =
  | { ok: true; media: PersistedFederatedMedia }
  | {
      ok: false;
      reason: FederatedMediaPersistFailureReason;
      status?: number;
      permanent: boolean;
      /** Set with `budget-spent`: how long until Oxy will accept writes again. */
      retryAfterMs?: number;
    };

function isPermanentCacheFailure(outcome: Extract<DownloadOutcome, { ok: false }>): boolean {
  if (outcome.reason === 'not-media' || outcome.reason === 'too-large') return true;
  return isPermanentlyUnavailableDownloadFailure(outcome);
}

function isPermanentlyUnavailableDownloadFailure(
  outcome: Extract<DownloadOutcome, { ok: false }>,
): boolean {
  if (outcome.reason === 'upstream-error' && (outcome.status === 404 || outcome.status === 410)) {
    return true;
  }
  return false;
}

/**
 * Download a remote ActivityPub media URL and persist it as a normal public Oxy
 * asset owned by the resolved federated Oxy user. This deliberately bypasses
 * `FederatedMediaCache`: persisted post media must not be evicted by the cache
 * TTL job while a Mention post still references its file id.
 *
 * `downloadPolicy` narrows what this specific call site will accept (content-type
 * families and byte ceiling) on top of the generic federated-media rules — see
 * {@link MediaDownloadPolicy}. Post media legitimately spans image/video/audio and
 * passes no policy; a profile banner passes `FEDERATED_BANNER_DOWNLOAD_POLICY`.
 */
/**
 * When an upload STARTS, on the DATABASE clock — compared with `settled_at`,
 * which the database writes. `null` if it cannot be read: no revive is then
 * attempted, which only leaves a tombstone in place (the insert refuses and the
 * import retries), never re-opens a file that may have been deleted after.
 */
async function uploadClock(): Promise<Date | null> {
  try {
    return await databaseNow();
  } catch {
    return null;
  }
}

function reviveFailed(error: unknown): void {
  logger.warn('[MediaCache] Could not re-open a reactivated federated file', {
    reason: error instanceof Error ? error.message : 'unknown',
  });
}

export async function persistRemoteMediaForFederatedOwnerDetailed(
  remoteUrl: string,
  ownerUserId: string,
  metadata?: Record<string, unknown>,
  downloadPolicy?: MediaDownloadPolicy,
): Promise<PersistFederatedMediaResult> {
  if (!isMediaCacheEnabled()) {
    logger.debug('[MediaCache] Durable federation upload skipped — media writes disabled');
    return { ok: false, reason: 'disabled', permanent: false };
  }

  const dir = await mkdtemp(join(tmpdir(), TEMP_DIR_PREFIX));
  try {
    const outcome = await downloadToTempFile(remoteUrl, dir, downloadPolicy);
    if (!outcome.ok) {
      return {
        ok: false,
        reason: outcome.reason,
        status: outcome.status,
        permanent:
          isPermanentlyUnavailableDownloadFailure(outcome) ||
          // Over the sniffing policy's hard DOWNLOAD ceiling: those bytes will
          // not shrink on a retry (the caller may still retry on its own clock).
          (Boolean(downloadPolicy?.sniffImage) && outcome.reason === 'too-large'),
      };
    }

    let stored = outcome.download;
    if (downloadPolicy?.sniffImage) {
      const sniffed = await prepareSniffedImage(
        stored,
        dir,
        downloadPolicy.sniffImage.maxStoredBytes,
      );
      if (!sniffed.ok) {
        // What the bytes ARE is final for these bytes; only a re-encoder that
        // could not run is worth an early retry.
        return {
          ok: false,
          reason: sniffed.reason,
          permanent: sniffed.reason !== 'reencode-failed',
        };
      }
      stored = sniffed.download;
    }

    const { filePath, contentType, sizeBytes } = stored;
    // Taken BEFORE the upload: an upload that STARTS after Oxy confirmed a
    // deletion of the id it returns has reactivated that file (dedupe).
    const uploadStartedAt = await uploadClock();
    const media = await uploadFederatedMedia({
      filePath,
      contentType,
      originalName: deriveFilename(remoteUrl, contentType, Boolean(downloadPolicy?.sniffImage)),
      sizeBytes,
      ownerUserId,
      metadata,
    });

    // Best-effort: a revive that fails only leaves the tombstone, so the post
    // insert refuses the id and the import retries — never a dangling reference.
    if (uploadStartedAt)
      await reviveFederatedFiles([media.oxyFileId], uploadStartedAt).catch(reviveFailed);

    let posterFileId: string | undefined;
    const posterUploadStartedAt = await uploadClock();
    if (isVideoType(contentType)) {
      posterFileId = await extractAndUploadPoster(filePath, dir, (source) =>
        uploadFederatedMedia({
          ...source,
          ownerUserId,
          metadata: {
            ...(metadata || {}),
            role: 'poster',
          },
        }),
      );
    }

    if (posterFileId) {
      // Best-effort: a revive that fails only leaves the tombstone, so the post
      // insert refuses the id and the import retries — never a dangling reference.
      if (posterUploadStartedAt)
        await reviveFederatedFiles([posterFileId], posterUploadStartedAt).catch(reviveFailed);
      // The poster is a durable Oxy file too, and nothing else records it: without
      // this row it could never be deleted along with its video.
      await recordFederatedPoster(media.oxyFileId, posterFileId).catch((error: unknown) => {
        logger.warn('[MediaCache] Failed to record a federated video poster', {
          reason: error instanceof Error ? error.message : 'unknown',
        });
      });
    }

    return {
      ok: true,
      media: {
        oxyFileId: media.oxyFileId,
        posterFileId,
        contentType,
        sizeBytes,
      },
    };
  } catch (error) {
    if (error instanceof OxyMediaOwnedElsewhereError) {
      // The bytes are another owner's (or another app's) in Oxy: the same answer
      // on every retry, so permanent for this item.
      logger.info('[MediaCache] Durable federation upload refused: content owned elsewhere');
      return { ok: false, reason: 'owned-elsewhere', permanent: true };
    }
    if (error instanceof MediaStoreUnavailableError) {
      logger.error('[MediaCache] Durable federation upload unavailable', {
        reason: error.message,
      });
      return { ok: false, reason: 'store-unavailable', permanent: false };
    } else if (isMediaStoreThrottled(error)) {
      // Logged once per window by the store, not once per refused file.
      return {
        ok: false,
        reason: 'budget-spent',
        permanent: false,
        retryAfterMs: error.retryAfterMs,
      };
    } else {
      logger.warn('[MediaCache] Durable federation upload failed', {
        reason: error instanceof Error ? error.message : 'unknown',
      });
      return { ok: false, reason: 'upload-failed', permanent: false };
    }
  } finally {
    await rm(dir, { recursive: true, force: true }).catch((error: unknown) => {
      logger.warn('[MediaCache] Failed to remove durable upload temp dir', {
        reason: error instanceof Error ? error.message : 'unknown',
      });
    });
  }
}

/**
 * Increment failCount and either schedule a backoff or mark `failed`.
 *
 * A missing row means the entry was deleted between the worker claiming it and
 * this write — the purge script is the one thing that does that. It is SAID,
 * not swallowed: the previous silent `return` left a row that is still
 * `pending` with no `nextAttemptAt`, which is permanently due, so the worker
 * re-selected it on every sweep and hammered a dead upstream forever with
 * nothing in the log to show for it. Nothing is watching this sweep, so an
 * unexplained no-op has to explain itself.
 */
async function applyFailureBackoff(remoteUrl: string): Promise<void> {
  const failCount = await incrementMediaCacheFailCount(remoteUrl);

  if (failCount === null) {
    logger.warn('[MediaCache] No cache entry to back off; it was removed mid-attempt', {
      remoteUrl,
    });
    return;
  }

  const outcome = classifyFailure(failCount);
  if (outcome.giveUp) {
    await markMediaCacheFailed(remoteUrl);
    return;
  }

  await scheduleMediaCacheRetry(remoteUrl, new Date(Date.now() + outcome.nextAttemptInMs));
}

/** Derive a stable, safe filename for the Oxy upload from the URL + type. */
function deriveFilename(remoteUrl: string, contentType: string, typedByBytes = false): string {
  let base = 'media';
  try {
    const { pathname } = new URL(remoteUrl);
    const last = pathname.split('/').filter(Boolean).pop();
    if (last) base = last.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 128);
  } catch {
    // Keep the default base; the URL was validated elsewhere, this is cosmetic.
    logger.debug('[MediaCache] Could not derive filename from URL');
  }
  const subtype = contentType.split('/')[1]?.split(';')[0];
  // A sniffed (or re-encoded) file's extension follows its BYTES: `banner.png`
  // re-encoded to WebP is `banner.webp`, never a name that contradicts its type.
  if (typedByBytes && subtype) base = base.replace(/\.[A-Za-z0-9]{1,8}$/, '');
  if (!base.includes('.') || typedByBytes) {
    if (subtype) base = `${base}.${subtype}`;
  }
  return base;
}

/**
 * Drain a bounded batch of due `pending` entries with bounded concurrency.
 * No-ops when the write side is disabled (upload capability blocked upstream),
 * so no broken upload traffic is generated. Overlap-guarded by the scheduler.
 */
export async function runCacheWorkerOnce(): Promise<void> {
  if (!isMediaCacheEnabled()) {
    logger.debug('[MediaCache] Worker skipped — media cache disabled (blocked upstream)');
    return;
  }

  const due = await findDueMediaCacheEntries(MEDIA_CACHE_WORKER_BATCH_SIZE);

  if (due.length === 0) return;

  logger.info(`[MediaCache] Caching ${due.length} pending media entries`);

  for (let i = 0; i < due.length; i += MEDIA_CACHE_WORKER_CONCURRENCY) {
    const batch = due.slice(i, i + MEDIA_CACHE_WORKER_CONCURRENCY);
    const settled = await Promise.allSettled(batch.map((remoteUrl) => processEntry(remoteUrl)));

    // Stop the sweep the moment Oxy says the write budget is spent. The
    // remaining entries would each buy one refusal and nothing else; they are
    // still `pending`, so the next run takes them with a fresh budget.
    if (
      settled.some((result) => result.status === 'fulfilled' && result.value === 'budget-spent')
    ) {
      logger.info('[MediaCache] Worker stopping early; media-write budget spent', {
        remaining: due.length - (i + batch.length),
      });
      return;
    }
  }
}
