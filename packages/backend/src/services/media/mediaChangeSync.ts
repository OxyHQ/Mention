/**
 * Follow Oxy's media change feed (`GET /assets/service/media-changes`): the
 * files Mention uses whose ladder, poster, captions or video probe changed. A
 * video's `hlsUrl` follows each published rung within a run or two, however old
 * the file is, at a cost of what changed.
 *
 * The cursor moves only past a page whose facts were read, so nothing is lost to
 * an Oxy failure; a repeated page changes nothing. `refresh_videos`
 * (`scripts/lib/reconcileVideoMetadata.ts`) stays the backstop.
 */
import { readFeedCursor, writeFeedCursor } from '../../db/oxyFiles/feedCursorRepository';
import { logger } from '../../utils/logger';
import { getServiceOxyClient } from '../../utils/oxyHelpers';
import { refreshVideoFiles } from './videoMetadataRefresh';

export const MEDIA_CHANGES_CURSOR = 'media-changes';
/** Pages of 100 files one run reads; a longer backlog goes on next run. */
const MAX_PAGES_PER_RUN = 20;

export interface MediaChangeSyncResult {
  changes: number;
  updatedFiles: number;
  updatedPosts: number;
}

export async function syncMediaChanges(): Promise<MediaChangeSyncResult> {
  const result: MediaChangeSyncResult = { changes: 0, updatedFiles: 0, updatedPosts: 0 };
  let cursor = await readFeedCursor(MEDIA_CHANGES_CURSOR);
  for (let page = 0; page < MAX_PAGES_PER_RUN; page += 1) {
    const feed = await getServiceOxyClient().assets.mediaChanges({ cursor });
    if (feed.changes.length > 0) {
      const refreshed = await refreshVideoFiles(feed.changes.map((change) => change.id));
      if (refreshed.lookupFailed) break;
      result.changes += feed.changes.length;
      result.updatedFiles += refreshed.updatedFiles.size;
      result.updatedPosts += refreshed.postIds.size;
    }
    cursor = feed.cursor;
    await writeFeedCursor(MEDIA_CHANGES_CURSOR, cursor);
    if (!feed.hasMore) break;
  }
  if (result.updatedPosts > 0) logger.info('[mediaChangeSync] media refreshed', { ...result });
  return result;
}
