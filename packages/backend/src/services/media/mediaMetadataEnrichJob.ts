import { eq } from 'drizzle-orm';
import { getDb } from '../../db/postgres';
import { postMedia } from '../../db/schema/postContent';
import { applyFileMediaMetadata } from './mediaMetadataPersistence';
import {
  fileCaptionSets,
  findFileCaptions,
  replaceFileCaptions,
  sameCaptions,
} from '../../db/oxyFiles/fileCaptionsRepository';
import { invalidate as invalidatePostDetailCache } from '../posts/postDetailCache';
import {
  mediaMetadataChanged,
  mediaMetadataService,
  readPersistedMediaFields,
} from './MediaMetadataService';
import { logger } from '../../utils/logger';
import { enqueueMediaMetadataEnrich as enqueueJob } from '../../queue/producers';

/**
 * Re-resolve Oxy intrinsic metadata for a post's media items and persist when
 * changed. Used after create (when ffprobe may still be pending) and by the
 * BullMQ retry worker.
 */
export async function patchPostMediaMetadata(postId: string): Promise<boolean> {
  return (await refreshPostMediaMetadata(postId)).pending;
}

/**
 * {@link patchPostMediaMetadata}, saying also whether anything was written: `pending` while Oxy has
 * not finished a file, `written` when a facet or a caption set changed.
 */
export async function refreshPostMediaMetadata(
  postId: string,
): Promise<{ pending: boolean; written: boolean }> {
  if (!postId) return { pending: false, written: false };

  const rows = await getDb()
    .select()
    .from(postMedia)
    .where(eq(postMedia.postId, postId))
    .orderBy(postMedia.position);
  if (rows.length === 0) return { pending: false, written: false };
  // The tracks already stored for the videos, so an answer with none clears them.
  const storedCaptions = await findFileCaptions(
    getDb(),
    rows.filter((row) => row.type === 'video').map((row) => row.mediaId),
  );
  const current = rows.map((row) => {
    const captions = row.type === 'video' ? storedCaptions.get(row.mediaId) : undefined;
    return {
      id: row.mediaId,
      type: row.type,
      ...readPersistedMediaFields({
        ...row,
        hlsReadyAt: row.hlsReadyAt?.toISOString(),
        posterRevision: row.posterRevision?.toISOString(),
      }),
      ...(captions ? { captions } : {}),
    };
  });
  const { items: enriched, rejectedHls } =
    await mediaMetadataService.enrichFromOxyWithRejections(current);

  // The videos' caption tracks belong to their files: replace a file's set
  // only when Oxy's answer differs from what is stored.
  const captionSets = fileCaptionSets(enriched);
  let captionsChanged = false;
  if (captionSets.length > 0) {
    const changedSets = captionSets.filter(
      (set) => !sameCaptions(storedCaptions.get(set.fileId), set.captions),
    );
    if (changedSets.length > 0) {
      await getDb().transaction((tx) => replaceFileCaptions(tx, changedSets));
      captionsChanged = true;
    }
  }

  let metadataChanged = false;
  if (mediaMetadataChanged(current, enriched)) {
    const writes = rows.flatMap((row, index) => {
      const previous = current[index];
      const item = enriched[index];
      if (!item || previous?.id !== row.mediaId || item.id !== row.mediaId) return [];
      return [
        {
          rowId: row.id,
          postId,
          item,
          previousHlsReadyAt: row.hlsReadyAt?.toISOString() ?? null,
          rejectedHlsReadyAt: rejectedHls.get(item.id),
        },
      ];
    });
    const changed = await applyFileMediaMetadata(postMedia, writes);
    metadataChanged = changed.size > 0;
    if (metadataChanged && !captionsChanged) await invalidatePostDetailCache(postId);
  }
  if (captionsChanged) await invalidatePostDetailCache(postId);

  return {
    pending: mediaMetadataService.needsOxyRetry(enriched),
    written: captionsChanged || metadataChanged,
  };
}

/** Enqueue async metadata enrichment; returns false when Redis queue is unavailable. */
export async function enqueueMediaMetadataEnrich(postId: string): Promise<boolean> {
  return enqueueJob({ postId });
}

/**
 * Raised when Oxy has not finished deriving intrinsic media metadata yet.
 *
 * This is thrown, not logged, ON PURPOSE. BullMQ only re-runs a job that throws:
 * a handler that returns normally has consumed its single delivery, and the
 * queue's `attempts` / `backoff` settings never come into play. Returning here
 * is what this handler used to do, which left the retry — the entire reason the
 * job exists — permanently inert.
 *
 * Oxy derives width/height/durationSec by probing the asset AFTER the upload
 * call returns, so the first enrich attempt essentially always races that probe
 * and finds nothing. Every media item whose metadata arrives late depends on the
 * retry window, so "still pending" has to look like failure to the queue.
 *
 * An asset Oxy never derives metadata for (a small minority) exhausts `attempts`
 * and lands in the failed set. That is the honest outcome: a bounded, visible
 * give-up rather than a success that silently wrote nothing.
 */
export class MediaMetadataPendingError extends Error {
  constructor(postId: string) {
    super(`Oxy media metadata still pending for post ${postId}`);
    this.name = 'MediaMetadataPendingError';
  }
}

/** BullMQ worker entry — throws to request a retry while Oxy metadata is pending. */
export async function processMediaMetadataEnrichJob(postId: string): Promise<void> {
  let needsRetry: boolean;
  try {
    needsRetry = await patchPostMediaMetadata(postId);
  } catch (error) {
    logger.warn('[MediaMetadataEnrich] patch failed', {
      postId,
      error: error instanceof Error ? error.message : String(error),
    });
    throw error;
  }

  // Deliberately outside the catch above so a pending probe is not relabelled as
  // a patch failure — the two have different causes and different log levels.
  if (needsRetry) {
    logger.debug('[MediaMetadataEnrich] Oxy metadata still pending, requesting retry', { postId });
    throw new MediaMetadataPendingError(postId);
  }
}
