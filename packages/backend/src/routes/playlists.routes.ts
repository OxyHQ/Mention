/**
 * `/playlists`: playlists and "Watch later". docs/api.mdx "Playlists"; the rules are in
 * `services/watch/playlists.ts`.
 *
 * Two routers on one mount. {@link publicPlaylistsRouter} (optional viewer, mounted first) reads
 * a playlist and someone's public playlists, so a shared link opens signed out. Everything else
 * is on the authenticated {@link playlistsRouter}: a request the public router does not match
 * falls through to it. `GET /:id` is on the public router, so the literal reads of the
 * authenticated router (`/containing/:postId`) are declared there too, ahead of it.
 */

import { Router, type Response } from 'express';
import type { OxyAuthRequest as AuthRequest } from '@oxy.so/core/server';
import type {
  PlaylistDetailResponse,
  PlaylistListResponse,
  PlaylistResponse,
  PlaylistsContainingPostResponse,
} from '@mention/shared-types';
import { resolvePageLimit } from '@oxy.so/utils/paging';
import { config } from '../config';
import { playlistWriteRateLimiter } from '../middleware/security';
import { canRequestReadPost } from '../services/posts/access/postReadAccess';
import { loadReadablePosts } from '../services/posts/postBatchReads';
import {
  DEFAULT_PLAYLIST_ITEMS_LIMIT,
  DEFAULT_PLAYLIST_PAGE_LIMIT,
  MAX_PLAYLIST_ITEMS_LIMIT,
  MAX_PLAYLIST_PAGE_LIMIT,
  addPlaylistItem,
  createPlaylist,
  deletePlaylist,
  describePlaylist,
  listOwnPlaylists,
  listPublicPlaylists,
  parsePostId,
  playlistItemsPage,
  playlistsContaining,
  readablePlaylist,
  removePlaylistItem,
  reorderPlaylistItems,
  updatePlaylist,
  type CanReadPost,
} from '../services/watch/playlists';
import { ApiError } from '../utils/error';
import { logger } from '../utils/logger';
import { createScopedOxyClient } from '../utils/oxyHelpers';
import { queryString } from '../utils/queryParams';

const writeRateLimiters = config.runtime.isProduction ? [playlistWriteRateLimiter] : [];

/** An `ApiError` as its status and code, anything else a logged 500. */
function handle(
  action: string,
  handler: (req: AuthRequest, res: Response) => Promise<unknown>,
  { signedIn }: { signedIn: boolean },
) {
  return async (req: AuthRequest, res: Response) => {
    if (signedIn && !req.user?.id) return res.status(401).json({ message: 'Unauthorized' });
    try {
      await handler(req, res);
    } catch (error) {
      if (error instanceof ApiError) {
        return res.status(error.statusCode).json({ message: error.message, code: error.code });
      }
      logger.error(`[Playlists] ${action} failed`, { error });
      return res.status(500).json({ message: `Error ${action}` });
    }
  };
}

function param(req: AuthRequest, name: string): string {
  const value = req.params[name];
  if (typeof value !== 'string' || value.length === 0 || value.length > 128) {
    throw new ApiError(400, `${name} is required`, 'INVALID_PARAMETER');
  }
  return value;
}

function viewer(req: AuthRequest): string {
  return req.user?.id as string;
}

function canReadFor(req: AuthRequest): CanReadPost {
  return (postId) => canRequestReadPost(req, postId);
}

function pageLimit(req: AuthRequest): number {
  return resolvePageLimit(req.query.limit, {
    fallback: DEFAULT_PLAYLIST_PAGE_LIMIT,
    max: MAX_PLAYLIST_PAGE_LIMIT,
  });
}

// ---------------------------------------------------------------------------
// Public reads (optional viewer)
// ---------------------------------------------------------------------------

export const publicPlaylistsRouter = Router();

/** Someone's public playlists, newest first. */
publicPlaylistsRouter.get(
  '/users/:userId',
  handle(
    "reading someone's playlists",
    async (req, res) => {
      const body: PlaylistListResponse = await listPublicPlaylists(
        param(req, 'userId'),
        req.user?.id,
        createScopedOxyClient(req),
        queryString(req.query.cursor),
        pageLimit(req),
      );
      res.json(body);
    },
    { signedIn: false },
  ),
);

/** Which of the reader's playlists hold a post. Before `/:id`, which would take `containing`. */
publicPlaylistsRouter.get(
  '/containing/:postId',
  handle(
    'reading the playlists that hold a post',
    async (req, res) => {
      const body: PlaylistsContainingPostResponse = {
        playlistIds: await playlistsContaining(viewer(req), param(req, 'postId')),
      };
      res.json(body);
    },
    { signedIn: true },
  ),
);

/** A playlist and one page of its posts; `watch-later` is the reader's own. */
publicPlaylistsRouter.get(
  '/:id',
  handle(
    'reading a playlist',
    async (req, res) => {
      const row = await readablePlaylist(
        param(req, 'id'),
        req.user?.id,
        createScopedOxyClient(req),
      );
      const [playlist, page] = await Promise.all([
        describePlaylist(row),
        playlistItemsPage(
          row.id,
          queryString(req.query.cursor),
          resolvePageLimit(req.query.limit, {
            fallback: DEFAULT_PLAYLIST_ITEMS_LIMIT,
            max: MAX_PLAYLIST_ITEMS_LIMIT,
          }),
        ),
      ]);
      const readable = new Map(
        (
          await loadReadablePosts(
            req,
            page.items.map((item) => item.postId),
          )
        ).map((post) => [post.id, post]),
      );
      const body: PlaylistDetailResponse = {
        playlist,
        // A post this reader may not read keeps its place but carries no post.
        items: page.items.map((item) => {
          const post = readable.get(item.postId);
          return post ? { ...item, post } : item;
        }),
        hasMore: page.hasMore,
        ...(page.nextCursor ? { nextCursor: page.nextCursor } : {}),
      };
      res.json(body);
    },
    { signedIn: false },
  ),
);

// ---------------------------------------------------------------------------
// The owner's (authenticated)
// ---------------------------------------------------------------------------

const playlistsRouter = Router();

/** The reader's own playlists, newest first. */
playlistsRouter.get(
  '/',
  handle(
    'listing playlists',
    async (req, res) => {
      const body: PlaylistListResponse = await listOwnPlaylists(
        viewer(req),
        queryString(req.query.cursor),
        pageLimit(req),
      );
      res.json(body);
    },
    { signedIn: true },
  ),
);

playlistsRouter.post(
  '/',
  ...writeRateLimiters,
  handle(
    'creating a playlist',
    async (req, res) => {
      const body: PlaylistResponse = {
        playlist: await createPlaylist(viewer(req), req.body, canReadFor(req)),
      };
      res.status(201).json(body);
    },
    { signedIn: true },
  ),
);

playlistsRouter.put(
  '/:id',
  ...writeRateLimiters,
  handle(
    'editing a playlist',
    async (req, res) => {
      const body: PlaylistResponse = {
        playlist: await updatePlaylist(viewer(req), param(req, 'id'), req.body, canReadFor(req)),
      };
      res.json(body);
    },
    { signedIn: true },
  ),
);

playlistsRouter.delete(
  '/:id',
  ...writeRateLimiters,
  handle(
    'deleting a playlist',
    async (req, res) => {
      await deletePlaylist(viewer(req), param(req, 'id'));
      res.status(204).end();
    },
    { signedIn: true },
  ),
);

playlistsRouter.post(
  '/:id/items',
  ...writeRateLimiters,
  handle(
    'adding to a playlist',
    async (req, res) => {
      const result = await addPlaylistItem(
        viewer(req),
        param(req, 'id'),
        req.body,
        canReadFor(req),
      );
      res.status(result.added ? 201 : 200).json(result);
    },
    { signedIn: true },
  ),
);

playlistsRouter.patch(
  '/:id/items',
  ...writeRateLimiters,
  handle(
    'reordering a playlist',
    async (req, res) => {
      const body: PlaylistResponse = {
        playlist: await reorderPlaylistItems(viewer(req), param(req, 'id'), req.body),
      };
      res.json(body);
    },
    { signedIn: true },
  ),
);

/** `DELETE /:id/items` with `{ postId }` (or `?postId=`), and `DELETE /:id/items/:postId`. */
playlistsRouter.delete(
  '/:id/items',
  ...writeRateLimiters,
  handle(
    'removing from a playlist',
    async (req, res) => {
      const postId = parsePostId(req.body?.postId ?? queryString(req.query.postId));
      res.json(await removePlaylistItem(viewer(req), param(req, 'id'), postId));
    },
    { signedIn: true },
  ),
);

playlistsRouter.delete(
  '/:id/items/:postId',
  ...writeRateLimiters,
  handle(
    'removing from a playlist',
    async (req, res) => {
      res.json(await removePlaylistItem(viewer(req), param(req, 'id'), param(req, 'postId')));
    },
    { signedIn: true },
  ),
);

export default playlistsRouter;
