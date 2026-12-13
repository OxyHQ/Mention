import type { MediaItem } from '@mention/shared-types';
import { and, eq, inArray } from 'drizzle-orm';
import { getDb } from '../../db/postgres';
import { postContentVariants, postMedia, postVariantMedia } from '../../db/schema/postContent';
import {
  findFileCaptions,
  replaceFileCaptions,
  sameCaptions,
} from '../../db/oxyFiles/fileCaptionsRepository';
import { invalidate as invalidatePostDetailCache } from '../posts/postDetailCache';
import { logger } from '../../utils/logger';
import {
  captionsFromOxy,
  isRejectedHlsGeneration,
  mediaMetadataChanged,
  mediaMetadataService,
  mergeMediaItem,
  readPersistedMediaFields,
} from './MediaMetadataService';
import { applyFileMediaMetadata, type FileMediaMetadataWrite } from './mediaMetadataPersistence';

const WRITE_BATCH_SIZE = 500;

export interface VideoFileRefresh {
  updatedFiles: Set<string>;
  postIds: Set<string>;
  rowsUpdated: number;
  /** Files Oxy has no complete answer for (yet), or could not be asked about. */
  unresolved: Set<string>;
  /** Authoritative audio assets carried by the federated video fallback. */
  excludedAudio: Set<string>;
  /** Oxy did not answer: nothing was learned, so ask again. */
  lookupFailed: boolean;
}

/**
 * Copy Oxy's current facts about these video files (ladder stamp, dimensions,
 * duration, size, audio, poster, captions) onto every post that shows them.
 * The ONE implementation: the change feed (`mediaChangeSync.ts`) and the full
 * reconciliation both write through it, and it is safe to repeat.
 */
export async function refreshVideoFiles(
  fileIds: readonly string[],
  dryRun = false,
): Promise<VideoFileRefresh> {
  const db = getDb();
  // Capture row AND file identities before asking Oxy: an edit during that
  // request must not let a repair overwrite a replacement row or another file.
  const [shared, variants] = await Promise.all([
    db
      .select({ media: postMedia, postId: postMedia.postId })
      .from(postMedia)
      .where(and(inArray(postMedia.mediaId, fileIds), eq(postMedia.type, 'video'))),
    db
      .select({ media: postVariantMedia, postId: postContentVariants.postId })
      .from(postVariantMedia)
      .innerJoin(postContentVariants, eq(postContentVariants.id, postVariantMedia.variantId))
      .where(and(inArray(postVariantMedia.mediaId, fileIds), eq(postVariantMedia.type, 'video'))),
  ]);
  // Only files a post shows are asked about.
  const shown = [...new Set([...shared, ...variants].map((row) => row.media.mediaId))];
  let resolved: Awaited<ReturnType<typeof mediaMetadataService.resolveOxyAssets>>;
  try {
    resolved = await mediaMetadataService.resolveOxyAssets(shown);
  } catch (error) {
    logger.warn('[videoMetadata] source lookup failed', {
      count: shown.length,
      error: error instanceof Error ? error.message : String(error),
    });
    return {
      updatedFiles: new Set<string>(),
      postIds: new Set<string>(),
      rowsUpdated: 0,
      unresolved: new Set(shown),
      excludedAudio: new Set<string>(),
      lookupFailed: true,
    };
  }
  const metadata = new Map<string, Partial<MediaItem>>();
  /** Files whose answer is older than a stored row: written nowhere. */
  const stale = new Set<string>();
  const rejectedHls = new Map<string, string>();
  const unresolved = new Set<string>();
  const excludedAudio = new Set<string>();
  for (const fileId of shown) {
    const asset = resolved.get(fileId);
    // Federated Audio attachments intentionally use Mention's video fallback.
    // Only the authoritative asset MIME can exclude them from video repair.
    const mime = asset?.mime?.split(';', 1)[0]?.trim();
    if (mime && /^audio\/[^\s/;]+$/i.test(mime)) {
      excludedAudio.add(fileId);
      continue;
    }
    if (asset?.hlsRejectedReadyAt) {
      rejectedHls.set(fileId, asset.hlsRejectedReadyAt);
      continue;
    }
    const fields = asset ? readPersistedMediaFields({ ...asset, sizeBytes: asset.size }) : {};
    if (
      !fields.width ||
      !fields.height ||
      !fields.durationSec ||
      !fields.orientation ||
      !fields.aspectRatio ||
      !fields.hlsReadyAt
    ) {
      unresolved.add(fileId);
      // A video with no ladder (a federated one is served as stored) still has a
      // probe: store what Oxy knows of it.
      if (asset && !fields.hlsReadyAt) metadata.set(fileId, fields);
    } else {
      metadata.set(fileId, fields);
    }
  }
  const writesFor = (
    rows: readonly ((typeof shared)[number] | (typeof variants)[number])[],
  ): FileMediaMetadataWrite[] =>
    rows.flatMap(({ media, postId }) => {
      const fields = metadata.get(media.mediaId);
      const rejectedHlsReadyAt = rejectedHls.get(media.mediaId);
      if (!fields && !rejectedHlsReadyAt) return [];
      const previous: MediaItem = {
        id: media.mediaId,
        type: 'video',
        ...readPersistedMediaFields({ ...media, hlsReadyAt: media.hlsReadyAt?.toISOString() }),
      };
      const previousHlsReadyAt = previous.hlsReadyAt ?? null;
      if (rejectedHlsReadyAt) {
        return isRejectedHlsGeneration(previous.hlsReadyAt, rejectedHlsReadyAt)
          ? [{ rowId: media.id, postId, item: previous, previousHlsReadyAt, rejectedHlsReadyAt }]
          : [];
      }
      if (!fields) return [];
      // A ladder owns its intrinsic facts: an answer without one changes nothing
      // on a row that has a stamp, and an older one must not roll it backwards.
      if (previous.hlsReadyAt) {
        if (!fields.hlsReadyAt) return [];
        if (Date.parse(fields.hlsReadyAt) < Date.parse(previous.hlsReadyAt)) {
          stale.add(media.mediaId);
          unresolved.add(media.mediaId);
          return [];
        }
      }
      const item = mergeMediaItem(previous, fields);
      return mediaMetadataChanged([previous], [item])
        ? [{ rowId: media.id, postId, item, previousHlsReadyAt }]
        : [];
    });
  const sharedCandidates = writesFor(shared);
  const variantCandidates = writesFor(variants);
  const sharedWrites = sharedCandidates.filter((write) => !stale.has(write.item.id));
  const variantWrites = variantCandidates.filter((write) => !stale.has(write.item.id));
  const changed = dryRun
    ? [...sharedWrites, ...variantWrites]
    : await db.transaction(async (tx) => {
        const applied: FileMediaMetadataWrite[] = [];
        for (const [table, writes] of [
          [postMedia, sharedWrites],
          [postVariantMedia, variantWrites],
        ] as const) {
          for (let offset = 0; offset < writes.length; offset += WRITE_BATCH_SIZE) {
            const batch = writes.slice(offset, offset + WRITE_BATCH_SIZE);
            const ids = await applyFileMediaMetadata(table, batch, tx);
            applied.push(...batch.filter((write) => ids.has(write.rowId)));
          }
        }
        return applied;
      });
  const updatedFiles = new Set(changed.map((write) => write.item.id));
  const postIds = new Set(changed.map((write) => write.postId));
  // Caption tracks belong to the file, not to a post's row: replace a file's set
  // only when Oxy's answer differs from what is stored.
  const stored = await findFileCaptions(db, shown);
  const captionSets = shown.flatMap((fileId) => {
    const asset = resolved.get(fileId);
    if (!asset || excludedAudio.has(fileId)) return [];
    const captions = captionsFromOxy(asset);
    return sameCaptions(stored.get(fileId), captions) ? [] : [{ fileId, captions }];
  });
  if (captionSets.length > 0) {
    if (!dryRun) await db.transaction((tx) => replaceFileCaptions(tx, captionSets));
    const captioned = new Set(captionSets.map((set) => set.fileId));
    for (const { media, postId } of [...shared, ...variants]) {
      if (!captioned.has(media.mediaId)) continue;
      updatedFiles.add(media.mediaId);
      postIds.add(postId);
    }
  }
  // Publish cache invalidations only after the database transaction committed.
  if (!dryRun) for (const postId of postIds) await invalidatePostDetailCache(postId);
  return {
    updatedFiles,
    postIds,
    rowsUpdated: changed.length,
    unresolved,
    excludedAudio,
    lookupFailed: false,
  };
}
