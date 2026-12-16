import { eventOpenApi } from '@oxy.so/mention-contracts';
import { getPrivateMentionConversations } from '../controllers/posts/privateMentions';
import {
  readEvent,
  eventAttendees,
  registerEvent,
  withdrawEvent,
  updateEvent,
  cancelEvent,
} from '../controllers/posts/events';
import { Router, type Response } from 'express';
import { requireExpectedViewer } from '../middleware/requireExpectedViewer';
import { createPost } from '../controllers/posts/createPost';
import { createThread } from '../controllers/posts/createThread';
import {
  getPostById,
  getPostCorrections,
  getPosts,
  getPostsByHashtag,
  getPostsByTopic,
} from '../controllers/posts/readPosts';
import { updatePost } from '../controllers/posts/updatePost';
import { updatePostLane, updatePostSettings } from '../controllers/posts/postSettings';
import { deletePost } from '../controllers/posts/deletePost';
import { likePost, unlikePost } from '../controllers/posts/likes';
import {
  createBookmarkFolder,
  getBookmarkFolders,
  getSavedPosts,
  moveBookmarkToFolder,
  moveBookmarkToFolderByPostId,
  savePost,
  unsavePost,
} from '../controllers/posts/bookmarks';
import {
  getDrafts,
  getScheduledPosts,
  publishScheduledPostNow,
  updatePostSchedule,
} from '../controllers/posts/scheduledPosts';
import {
  getLocationStats,
  getNearbyPosts,
  getNearbyPostsBothLocations,
  getPostsInArea,
} from '../controllers/posts/geo';
import {
  getKnownPostLikers,
  getPostReposts,
  getPostLikes,
  getPostOriginLikers,
  getPostOriginReposters,
} from '../controllers/posts/engagementLists';
import { translateDraft, translatePost } from '../controllers/posts/translation';
import {
  getLessLikeThisAvailability,
  listLessLikeThis,
  sayLessLikeThis,
  takeBackLessLikeThis,
} from '../controllers/posts/lessLikeThis';
import {
  acceptCollabInvite,
  declineCollabInvite,
  stopCollabSharing,
} from '../controllers/posts/collaboration';
import { getPostEditSource } from '../controllers/postEditSource.controller';
import {
  readPostgate,
  readThreadgate,
  removePostgate,
  removeThreadgate,
  writePostgate,
  writeThreadgate,
  type GateResponse,
} from '../services/posts/access/postGates';
import type { OxyAuthRequest as AuthRequest } from '@oxy.so/core/server';
import { config } from '../config';
import { bodyHasLinks, whenEthosNegative } from '../middleware/ethosLimits';
import {
  laneWriteRateLimiter,
  lessLikeThisRateLimiter,
  linkPreviewRateLimiter,
  originPeopleRateLimiter,
  postDocumentsRateLimiter,
  postViewRateLimiter,
  postWriteRateLimiter,
  negativeEthosPostWriteRateLimiter,
  negativeEthosLinkRateLimiter,
  translationRateLimiter,
} from '../middleware/security';
import { getPostDocuments, resolveLinkPreviews } from '../controllers/posts/linkDocuments';
import { getPostAncestors, getPostsBatch } from '../controllers/posts/postBatchReads';
import {
  heartPostReply,
  pinPostReply,
  unheartPostReply,
  unpinPostReply,
} from '../controllers/posts/replyHighlights';

const router = Router();

/**
 * The AI-translation routes carry their own limiter on top of the app-wide one in
 * `app.ts`. They are the only routes here where a cheap request buys expensive
 * work — an Oxy inference — and translation is free to every user, so nothing
 * else bounds the spend.
 *
 * Production-gated, mirroring `feed.routes.ts`: the limiter is Redis-backed and a
 * dev machine has no Redis.
 */
const translationRateLimiters = config.runtime.isProduction ? [translationRateLimiter] : [];

/**
 * Creating or editing a post is the network's main spam surface: it fans out to
 * followers, federates, and gets signed onto a chain. Bounded generously — a human
 * composing normally never comes close, and a long thread still fits — because it
 * exists to stop a loop, not to police enthusiasm.
 */
// The tighter limits of a negative-Ethos account ride on the same routes and apply to no one else.
const postWriteRateLimiters = config.runtime.isProduction
  ? [
      postWriteRateLimiter,
      whenEthosNegative(negativeEthosPostWriteRateLimiter),
      whenEthosNegative(negativeEthosLinkRateLimiter, bodyHasLinks),
    ]
  : [];

/** `PATCH /:id/lane` is a LANE write; see the mount below for why not a post one. */
const laneWriteRateLimiters = config.runtime.isProduction ? [laneWriteRateLimiter] : [];
const postViewRateLimiters = config.runtime.isProduction ? [postViewRateLimiter] : [];
const postDocumentsRateLimiters = config.runtime.isProduction ? [postDocumentsRateLimiter] : [];
const linkPreviewRateLimiters = config.runtime.isProduction ? [linkPreviewRateLimiter] : [];
const originPeopleRateLimiters = config.runtime.isProduction ? [originPeopleRateLimiter] : [];
const lessLikeThisRateLimiters = config.runtime.isProduction ? [lessLikeThisRateLimiter] : [];

/**
 * Post reads mounted on the PUBLIC API group with OPTIONAL auth (see appRoutes.ts)
 * so anonymous browsing works — logged-out users, SEO, fediverse discovery.
 * Auth is optional, never required: when a viewer token is present the
 * controllers resolve `req.user` for viewer-conditional gating (sensitive-content
 * filtering, translation language), but its absence must never 401 a public read.
 *
 * Mounted BEFORE the authenticated `router` (below) — so the parameterized
 * `/:id` read here would shadow any literal `/posts/<word>` route on the
 * authenticated router (Express 5 dropped inline param-regex, so `/:id` cannot be
 * constrained to an id shape). Every single-segment read that shares this
 * namespace therefore lives HERE, ordered with the literals first and `/:id`
 * last. Genuinely public reads are DB-filtered to public+published (or ACL-gated
 * in PostHydrationService for `viewerId===undefined`); the private reads
 * (`/drafts`, `/scheduled`, `/saved`) are NOT public — each controller
 * self-guards (401 when `req.user` is absent) and is co-located only to keep it
 * ahead of `/:id`.
 */
export const publicPostsRouter = Router();
publicPostsRouter.get('/events/openapi.json', (_req, res) => res.json(eventOpenApi()));

// Genuinely public, anon-safe reads.
publicPostsRouter.get('/hashtag/:hashtag', getPostsByHashtag);
publicPostsRouter.get('/topic/:topic', getPostsByTopic);
publicPostsRouter.get('/nearby', getNearbyPosts);
publicPostsRouter.get('/in-area', getPostsInArea);
publicPostsRouter.get('/nearby-all', getNearbyPostsBothLocations);
publicPostsRouter.get('/location-stats', getLocationStats);
publicPostsRouter.get('/', getPosts);
// Several posts by id in one read (`?ids=a,b,c`), hydrated through the same ACL
// as `/:id`. A literal, so it must stay ahead of `/:id`.
publicPostsRouter.get('/batch', getPostsBatch);

// Link cards the first read could not carry yet (`documentsPending`). Public for
// the same reason `/:id` is, and hydrated through the same ACL, so it discloses
// nothing `/:id` would not. A POST, so it can never collide with `/:id`.
publicPostsRouter.post('/documents', ...postDocumentsRateLimiters, getPostDocuments);

// Private single-segment reads: self-guarded (401 when unauthenticated), here
// only so the public `/:id` below cannot shadow `/posts/drafts` etc.
publicPostsRouter.get('/drafts', getDrafts);
publicPostsRouter.get('/scheduled', getScheduledPosts);
publicPostsRouter.get('/saved', getSavedPosts);
publicPostsRouter.get('/private-mentions', getPrivateMentionConversations);

// Social proof on the post-detail screen: the likers the VIEWER follows. Public,
// unlike the `/:id/likes` engagement list below, because it discloses nothing an
// anonymous viewer could not already see — it is scoped to the viewer's own
// follow graph, so signed-out callers get an empty result rather than a 401.
publicPostsRouter.get('/:id/likes/known', getKnownPostLikers);

// A channel post's public correction trail. Public for the same reason the post
// detail below is: a publication corrects in the open, and most of the people it
// owes that to are not signed in. The handler hydrates the post first and 404s
// when this viewer may not read it, so it discloses nothing `/:id` would not.
publicPostsRouter.get('/:id/corrections', getPostCorrections);

// The reply chain above a post, root first, in one read: the post-detail thread.
// 404 when this viewer may not read the post itself, and the chain stops at the
// first ancestor they may not read — what reading each ancestor by `/:id` did.
publicPostsRouter.get('/:id/ancestors', getPostAncestors);

// Public post detail — parameterized, MUST be registered LAST so every literal
// read above resolves first. Anonymous viewers receive ONLY public+published
// posts from public-profile authors; PostHydrationService returns 404 for
// private / followers-only / unpublished / private-profile posts when the viewer
// is anonymous.
publicPostsRouter.get('/:id/event', ...postViewRateLimiters, readEvent);
publicPostsRouter.get('/:id/event/attendees', ...postViewRateLimiters, eventAttendees);
publicPostsRouter.get('/:id', getPostById);

// Protected routes - specific routes first (must be before parameterized routes)
router.post('/', ...postWriteRateLimiters, createPost);
router.post('/thread', ...postWriteRateLimiters, createThread);
// The composer's link cards: the app never calls Clarity itself.
router.post('/link-previews', ...linkPreviewRateLimiters, resolveLinkPreviews);
router.get('/bookmarks/folders', getBookmarkFolders);
router.get('/less-like-this/availability', getLessLikeThisAvailability);
router.get('/less-like-this/mine', ...postViewRateLimiters, listLessLikeThis);
router.post('/bookmarks/folders', createBookmarkFolder);
router.patch('/bookmarks/by-post/:postId/folder', moveBookmarkToFolderByPostId);
router.patch('/bookmarks/:id/folder', moveBookmarkToFolder);
// Composer AI pre-fill: translate a draft body that has no post yet. Must stay
// ahead of the `/:id`-parameterized routes.
//
// Rate-limited on its own, unlike everything else here: this is the one route
// where a cheap request buys an EXPENSIVE one. It takes arbitrary text, so
// unlike `/:id/translate` it cannot be cached — every call is an Oxy inference,
// and translation is free to every user, so nothing else bounds the spend.
router.post('/translate-draft', ...translationRateLimiters, translateDraft);

// Owner-only raw source for the composer. Hydrated reads cannot be used for an
// edit because their mention placeholders and reader-language choice are already
// resolved for display.
router.get('/:id/edit-source', ...postViewRateLimiters, getPostEditSource);

// Engagement lists stay behind the auth wall: unlike the public reads above,
// they do NOT gate on the parent post's visibility, so exposing them
// anonymously would reveal who liked/boosted a private or followers-only post.
router.get('/:id/likes', getPostLikes);
router.get('/:id/reposts', getPostReposts);
// The people an imported post's own network lists, after the lists above. A page
// nobody holds costs a remote request, so it has its own per-person bound.
router.get('/:id/likes/origin', ...originPeopleRateLimiters, getPostOriginLikers);
router.get('/:id/reposts/origin', ...originPeopleRateLimiters, getPostOriginReposters);
// Deprecated alias of `/:id/reposts`, for clients shipped before the rename.
router.get('/:id/boosts', getPostReposts);

// Protected routes with parameters
router.post('/:id/collaborators/accept', acceptCollabInvite);
router.post('/:id/collaborators/decline', declineCollabInvite);
router.post('/:id/collaborators/_viewer/accept', requireExpectedViewer, acceptCollabInvite);
router.post('/:id/collaborators/_viewer/decline', requireExpectedViewer, declineCollabInvite);
router.post('/:id/collaborators/stop-sharing', stopCollabSharing);
router.put('/:id/event/attendance', ...postWriteRateLimiters, registerEvent);
router.delete('/:id/event/attendance', ...postWriteRateLimiters, withdrawEvent);
router.put('/:id/event', ...postWriteRateLimiters, updateEvent);
router.post('/:id/event/cancel', ...postWriteRateLimiters, cancelEvent);
router.put('/:id', ...postWriteRateLimiters, updatePost);
router.patch('/:id/settings', ...postWriteRateLimiters, updatePostSettings);
// Moving a post between the author's own lanes is NOT an edit — no edit window
// and no federation. See `updatePostLane`.
//
// It DOES carry the lane WRITE limiter, deliberately not the post-write one: this
// is a lane operation, and putting it on the post-edit budget would conflate
// moving a post between carriageways with rewriting its text — the exact
// distinction that handler's docstring exists to preserve.
router.patch('/:id/lane', ...laneWriteRateLimiters, updatePostLane);
// Publish one of the caller's own scheduled posts ahead of its time, or a draft.
router.post('/:id/publish', publishScheduledPostNow);
router.patch('/:id/schedule', ...postWriteRateLimiters, updatePostSchedule);
router.delete('/:id', deletePost);
router.post('/:id/like', likePost);
router.delete('/:id/like', unlikePost);
router.post('/:id/less-like-this', ...lessLikeThisRateLimiters, sayLessLikeThis);
router.delete('/:id/less-like-this', ...lessLikeThisRateLimiters, takeBackLessLikeThis);
router.post('/:id/save', savePost);
router.delete('/:id/save', unsavePost);
// The post author's pinned reply (`:id` is the post) and creator heart (`:id` is the reply).
router.post('/:id/pin-reply', pinPostReply);
router.delete('/:id/pin-reply', unpinPostReply);
router.post('/:id/creator-heart', heartPostReply);
router.delete('/:id/creator-heart', unheartPostReply);
router.post('/:id/translate', ...translationRateLimiters, translatePost);

// Reply controls (threadgate) and quote controls (postgate). Reading one is an
// action on the post (the read gate); writing one is managing it — see
// `services/posts/access/postGates.ts`.
const gateRoute =
  (handler: (req: AuthRequest, postId: string) => Promise<GateResponse>, failure: string) =>
  async (req: AuthRequest, res: Response) => {
    try {
      const { status, body } = await handler(req, String(req.params.id));
      return res.status(status).json(body);
    } catch (error) {
      return res.status(500).json({ message: failure, error: String(error) });
    }
  };

router.put(
  '/:id/threadgate',
  gateRoute((req, id) => writeThreadgate(req, id, req.body), 'Failed to set threadgate'),
);
router.get('/:id/threadgate', gateRoute(readThreadgate, 'Failed to get threadgate'));
router.delete('/:id/threadgate', gateRoute(removeThreadgate, 'Failed to delete threadgate'));
router.put(
  '/:id/postgate',
  gateRoute((req, id) => writePostgate(req, id, req.body), 'Failed to set postgate'),
);
router.get('/:id/postgate', gateRoute(readPostgate, 'Failed to get postgate'));
router.delete('/:id/postgate', gateRoute(removePostgate, 'Failed to delete postgate'));

export default router;
