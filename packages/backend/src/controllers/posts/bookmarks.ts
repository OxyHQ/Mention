/**
 * The viewer's saved posts: saving and unsaving, the saved list, the folder
 * list, and moving a bookmark between folders.
 */

import { resolvePageLimit, resolvePageNumber } from '@oxy.so/utils/paging';
import { respondWithApiError } from '../../utils/error';
import type { Response } from 'express';
import { and, eq, exists, sql, type SQL } from 'drizzle-orm';
import { getDb } from '../../db/postgres';
import { bookmarks as bookmarksTable } from '../../db/schema/engagement';
import { posts as postsTable } from '../../db/schema/posts';
import { postContentVariants } from '../../db/schema/postContent';
import { CHRONO_DESC, findPostRecords } from '../../db/posts/postRepository';
import type { PostRecord } from '../../db/posts/postRecord';
import type { OxyAuthRequest as AuthRequest } from '@oxy.so/core/server';
import {
  userPreferenceService,
  readInteractionSurface,
} from '../../services/feed/UserPreferenceService';
import { logger } from '../../utils/logger';
import { postHydrationService } from '../../services/posts/PostHydrationService';
import { hydrationOptionsFor } from '../../utils/hydrationOptions';
import { callerOxyUser } from '../../utils/oxyHelpers';
import { queryString } from '../../utils/queryParams';
import {
  emitPostEngagement,
  POST_ENGAGEMENT_EVENTS,
} from '../../services/engagement/postEngagementBroadcast';
import {
  EngagementPostNotFoundError,
  engagementTargetId,
  savePostCommand,
  unsavePostCommand,
} from '../../services/engagement/PostEngagementCommandService';
import type { EngagementPostSnapshot } from '../../services/engagement/PostEngagementCommandService';
import { canRequestReadPost } from '../../services/posts/access/postReadAccess';
import {
  loadEngagementCountPrivacy,
  visibleEngagementCounts,
} from '../../services/engagement/engagementCountPrivacy';
import { collectReadable, DEFAULT_SCAN_BUDGET } from '../../services/webshell/readablePage';
import { chronoKeyset, decodeChronoCursor, encodeChronoCursor } from '../../utils/chronoCursor';
import {
  BookmarkFolderInputError,
  type BookmarkFolderTarget,
  createBookmarkFolderForViewer,
  listBookmarkFoldersForViewer,
  updateBookmarkFolderForViewer,
} from '../../services/accounts/BookmarkFolderService';
import { POST_PAGE_LIMIT } from './postPageBounds';
import { foldedContains } from '../../utils/searchPredicates';
import { videoPostSql } from '../../utils/feedQueryBuilder';

/** The save counter a response may carry: `null` when the author hides it. */
async function visibleSavesCount(post: EngagementPostSnapshot): Promise<number | null> {
  const counts = visibleEngagementCounts(
    { saves: post.statsSavesCount },
    await loadEngagementCountPrivacy(post.oxyUserId),
  );
  return counts.saves ?? null;
}

// Save post
export const savePost = async (req: AuthRequest, res: Response) => {
  try {
    const userId = req.user?.id;
    if (!userId) {
      return res.status(401).json({ message: 'Unauthorized' });
    }

    // A repost's save is its original's, the post every client draws for it.
    const postId = await engagementTargetId(req.params.id as string);
    const surface = readInteractionSurface(req.body);

    logger.debug('Save request received', { surface });
    // A post the viewer may not read answers exactly as a missing one.
    if (!(await canRequestReadPost(req, postId))) throw new EngagementPostNotFoundError(postId);
    const result = await savePostCommand({ userId, postId });

    // Learn only from the relationship transition, not an idempotent retry.
    if (result.changed) {
      void userPreferenceService
        .recordInteraction(userId, postId, 'save', { surface })
        .catch((error) => logger.warn('Failed to record interaction for preferences', error));
    }

    // No `actorId`: the save COUNT is public (it is on every post DTO), but who
    // saved a post is not, and a room is the wrong place to say it. The trade is
    // that this viewer's own other devices cannot tell their own save from a
    // stranger's — they do not need to, since only the count travels here.
    if (result.changed) {
      emitPostEngagement({
        event: POST_ENGAGEMENT_EVENTS.SAVED,
        postId,
        ...(result.post.oxyUserId ? { authorOxyUserId: result.post.oxyUserId } : {}),
        counts: { saves: result.post.statsSavesCount },
      });
    }

    res.json({
      message: result.changed ? 'Post saved successfully' : 'Post already saved',
      savesCount: await visibleSavesCount(result.post),
    });
  } catch (error) {
    if (error instanceof EngagementPostNotFoundError) {
      return res.status(404).json({ message: 'Post not found' });
    }
    logger.error('Error saving post', error);
    res.status(500).json({ message: 'Error saving post' });
  }
};

// Unsave post
export const unsavePost = async (req: AuthRequest, res: Response) => {
  try {
    const userId = req.user?.id;
    if (!userId) {
      return res.status(401).json({ message: 'Unauthorized' });
    }

    const postId = await engagementTargetId(req.params.id as string);
    if (!(await canRequestReadPost(req, postId))) throw new EngagementPostNotFoundError(postId);
    const result = await unsavePostCommand({ userId, postId });

    if (result.changed) {
      emitPostEngagement({
        event: POST_ENGAGEMENT_EVENTS.UNSAVED,
        postId,
        ...(result.post.oxyUserId ? { authorOxyUserId: result.post.oxyUserId } : {}),
        counts: { saves: result.post.statsSavesCount },
      });
    }

    // Durable MTN side effects are delivered by the transactional outbox.
    res.json({
      message: result.changed ? 'Post unsaved successfully' : 'Post not saved',
      savesCount: await visibleSavesCount(result.post),
    });
  } catch (error) {
    if (error instanceof EngagementPostNotFoundError) {
      return res.status(404).json({ message: 'Post not found' });
    }
    logger.error('Error unsaving post', error);
    res.status(500).json({ message: 'Error unsaving post' });
  }
};

// Get saved posts for current user
export const getSavedPosts = async (req: AuthRequest, res: Response) => {
  try {
    const userId = req.user?.id;
    if (!userId) {
      return res.status(401).json({ message: 'Unauthorized' });
    }

    const page = resolvePageNumber(req.query.page);
    const limit = resolvePageLimit(req.query.limit, POST_PAGE_LIMIT);
    const cursorParam = queryString(req.query.cursor);
    const cursor = cursorParam === undefined ? undefined : decodeChronoCursor(cursorParam);
    if (cursorParam !== undefined && !cursor) {
      return res.status(400).json({ message: 'Invalid saved posts cursor' });
    }
    const searchQuery = queryString(req.query.search);

    const folderFilter = queryString(req.query.folder);
    // `videos=true`: the saved posts that are videos (`videoPostSql`), as Saved videos lists
    // them — a TV's folder of saved videos and its cover read only those.
    const videosOnly = queryString(req.query.videos) === 'true';

    // Build query for posts
    // Don't filter by visibility - users should be able to see their saved posts regardless of visibility
    //
    // Membership is a correlated EXISTS against `bookmarks`, not a pre-fetched
    // id list fed through `inArray`: the old shape loaded EVERY bookmark row
    // for the user (no limit) before this query even ran, so a heavy saver
    // paid for their whole bookmark history on every page of results. `posts`
    // is what's paginated and ordered (`CHRONO_DESC` below) either way, so
    // membership only needs to be checked per candidate row — which
    // `bookmarks_post_id_idx`/`bookmarks_user_id_post_id_key` (`db/schema/
    // engagement.ts`) already serve — never materialized as a whole list.
    const conditions: SQL[] = [
      exists(
        getDb()
          .select({ one: sql`1` })
          .from(bookmarksTable)
          .where(
            folderFilter
              ? and(
                  eq(bookmarksTable.postId, postsTable.id),
                  eq(bookmarksTable.userId, userId),
                  eq(bookmarksTable.folder, folderFilter),
                )
              : and(eq(bookmarksTable.postId, postsTable.id), eq(bookmarksTable.userId, userId)),
          ),
      ) as SQL,
    ];

    if (videosOnly) conditions.push(videoPostSql());

    // Add search filter if provided
    if (searchQuery && searchQuery.trim()) {
      const trimmedQuery = searchQuery.trim();
      logger.debug('Applying saved-post search filter', {
        queryLength: trimmedQuery.length,
      });
      // Case- and accent-insensitive substring match over the renditions, which
      // is where the bodies live — so a saved post matches by ANY language the
      // author wrote it in. The term's own wildcards are literals
      // (`foldedContains`): unescaped, a saved search for `100%` would match
      // every saved post.
      conditions.push(
        exists(
          getDb()
            .select({ one: sql`1` })
            .from(postContentVariants)
            .where(
              and(
                eq(postContentVariants.postId, postsTable.id),
                foldedContains(postContentVariants.body, trimmedQuery),
              ),
            ),
        ),
      );
      logger.debug('Built saved-post query', { hasSearchFilter: true });
    }

    const where = and(...conditions);
    const hydrate = (rows: PostRecord[]) =>
      postHydrationService.hydratePosts(rows, {
        ...hydrationOptionsFor(req),
        maxDepth: 1,
        includeLinkMetadata: true,
        // Bookmarks are selected by id alone — deliberately, so saving something
        // does not stop working when its visibility changes. That makes this one
        // of the few list endpoints that can hold a withheld post, and dropping a
        // channel operator's own saved entry out of their bookmarks would be a
        // silent loss rather than a refusal they could act on.
        operatedAccountReader: callerOxyUser(req),
      });

    // Paged over READABLE saved posts only (`collectReadable`), never over the
    // raw bookmark rows: a bookmark can outlive the viewer's right to read its
    // post, and a raw offset or `hasMore` let `search` probe that post's text by
    // where it shifted the page. `cursor` continues after the last post returned;
    // `page` (older clients, MCP) counts readable posts from the start.
    const skip = cursor ? 0 : (page - 1) * limit;
    const want = skip + limit + 1;
    const entries = await collectReadable({
      want,
      scanBudget: want + DEFAULT_SCAN_BUDGET,
      fetchAfter: (last, size) => {
        const anchor = last ?? cursor;
        return findPostRecords(anchor ? and(where, chronoKeyset(postsTable, anchor)) : where, {
          orderBy: CHRONO_DESC,
          limit: size,
        });
      },
      hydrate,
    });
    const pageEntries = entries.slice(skip, skip + limit);
    const hasMore = entries.length > skip + limit;
    const last = pageEntries[pageEntries.length - 1]?.row;

    res.json({
      posts: pageEntries.map((entry) => entry.item),
      hasMore,
      nextCursor: hasMore && last ? encodeChronoCursor(last.createdAt, last.id) : undefined,
      page,
      limit,
    });
  } catch (error) {
    if (respondWithApiError(res, error)) return;
    logger.error('Error fetching saved posts', error);
    res.status(500).json({ message: 'Error fetching saved posts' });
  }
};

// Get bookmark folders for current user
export const getBookmarkFolders = async (req: AuthRequest, res: Response) => {
  try {
    const userId = req.user?.id;
    if (!userId) {
      return res.status(401).json({ message: 'Unauthorized' });
    }

    // The folders themselves, not the distinct values over the viewer's
    // bookmarks: an empty folder is a folder too (OxyHQ/Mention#1124).
    res.json({ folders: await listBookmarkFoldersForViewer(userId) });
  } catch (error) {
    logger.error('Error fetching bookmark folders', error);
    res.status(500).json({ message: 'Error fetching bookmark folders' });
  }
};

// Create an (empty) bookmark folder for the current user
export const createBookmarkFolder = async (req: AuthRequest, res: Response) => {
  try {
    const userId = req.user?.id;
    if (!userId) {
      return res.status(401).json({ message: 'Unauthorized' });
    }

    const folder = await createBookmarkFolderForViewer({
      viewerId: userId,
      name: req.body?.name,
    });
    return res.status(201).json({ folder });
  } catch (error) {
    if (error instanceof BookmarkFolderInputError) {
      return res.status(400).json({ message: error.message });
    }
    logger.error('Error creating bookmark folder', error);
    return res.status(500).json({ message: 'Error creating bookmark folder' });
  }
};

const moveBookmarkFolder = async (
  req: AuthRequest,
  res: Response,
  target: BookmarkFolderTarget,
) => {
  try {
    const userId = req.user?.id;
    if (!userId) {
      return res.status(401).json({ message: 'Unauthorized' });
    }

    const bookmark = await updateBookmarkFolderForViewer({
      viewerId: userId,
      target,
      folder: req.body?.folder,
    });

    if (!bookmark) {
      return res.status(404).json({ message: 'Bookmark not found' });
    }

    return res.json({ bookmark });
  } catch (error) {
    if (error instanceof BookmarkFolderInputError) {
      return res.status(400).json({ message: error.message });
    }
    logger.error('Error moving bookmark to folder', error);
    return res.status(500).json({ message: 'Error moving bookmark to folder' });
  }
};

/**
 * Compatibility route for clients that already hold the Bookmark document id.
 */
export const moveBookmarkToFolder = async (req: AuthRequest, res: Response) =>
  moveBookmarkFolder(req, res, {
    kind: 'bookmarkId',
    id: String(req.params.id ?? ''),
  });

/**
 * Preferred app contract: saved-post DTOs expose the post id, not the private
 * Bookmark document id, so update the viewer's relation by `{ userId, postId }`.
 */
export const moveBookmarkToFolderByPostId = async (req: AuthRequest, res: Response) =>
  moveBookmarkFolder(req, res, {
    kind: 'postId',
    id: String(req.params.postId ?? ''),
  });
