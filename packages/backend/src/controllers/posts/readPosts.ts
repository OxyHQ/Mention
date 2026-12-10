/**
 * The unauthenticated-shaped post reads: the paged list, one post by id, a
 * post's correction history, and the hashtag/topic listings.
 *
 * Every response is hydrated by `PostHydrationService`; nothing here builds a
 * post DTO by hand.
 */

import { resolvePageLimit, resolvePageNumber } from '@oxy.so/utils/paging';
import type { Response } from 'express';
import { and, eq, type SQL } from 'drizzle-orm';
import { posts as postsTable } from '../../db/schema/posts';
import { CHRONO_DESC, findPostRecords, loadPostRecord } from '../../db/posts/postRepository';
import {
  findHashtagPage as findHashtagPageAt,
  postsListedUnderHashtagSql,
} from '../../db/posts/postHashtagRepository';
import { chronoCursorBoundary, chronoCursorSql, chronoOrderBy } from '../../mtn/feed/CursorBuilder';
import { encodeChronoCursor } from '../../utils/chronoCursor';
import type { OxyAuthRequest as AuthRequest } from '@oxy.so/core/server';
import type { PostCorrectionsResponse } from '@mention/shared-types';
import { logger } from '../../utils/logger';
import { postHydrationService } from '../../services/posts/PostHydrationService';
import { withholdSensitivePosts } from '../../services/moderation/safety/sensitiveGate';
import { hydrationOptionsFor } from '../../utils/hydrationOptions';
import { createScopedOxyClient, callerOxyUser } from '../../utils/oxyHelpers';
import { queryString } from '../../utils/queryParams';
import { topicSlugSql } from '../../utils/postTopicMatch';
import { notCollapsedCrosspostSql } from '../../utils/feedQueryBuilder';
import { listPostCorrections } from '../../db/posts/postCorrectionsRepository';
import { POST_PAGE_LIMIT } from './postPageBounds';
import { resolveViewerPrivacyAndGraph } from '../../utils/privacyHelpers';
import { getOrLoadPostRecord } from '../../services/posts/postDetailCache';
import { profileViewerOf } from '../../connectors/profileViewAdmission';
import { ageBandOf } from '../../utils/ageBand';
import { allowsPaidPromotion } from '../../services/monetization/promotion/eligibility';
import { attachPromotionBalances } from '../../services/monetization/promotion/boostPot';
import { importRemoteEngagementOnView } from '../../connectors/remoteEngagementImport';
import { atprotoConnector } from '../../connectors/atproto/AtprotoConnector';
import { hashtagVerdict } from '../../services/webshell/hashtagVerdict';
import type { HashtagVerdict } from '../../services/webshell/webShellRenderer';
import { normalizeHashtag } from '../../utils/textProcessing';

// Get all posts
export const getPosts = async (req: AuthRequest, res: Response) => {
  try {
    const page = resolvePageNumber(req.query.page);
    const limit = resolvePageLimit(req.query.limit, POST_PAGE_LIMIT);

    const posts = await findPostRecords(
      and(
        eq(postsTable.visibility, 'public'),
        eq(postsTable.status, 'published'),
        notCollapsedCrosspostSql(),
      ),
      { orderBy: CHRONO_DESC, limit, offset: (page - 1) * limit },
    );

    const hydratedPosts = await postHydrationService.hydratePosts(posts, {
      ...hydrationOptionsFor(req),
      maxDepth: 1,
      includeLinkMetadata: true,
    });

    res.json({
      posts: await withholdSensitivePosts(hydratedPosts, { viewerId: req.user?.id }),
      hasMore: posts.length === limit,
      page,
      limit,
    });
  } catch (error) {
    logger.error('Error fetching posts', error);
    res.status(500).json({ message: 'Error fetching posts' });
  }
};

// Get post by ID
export const getPostById = async (req: AuthRequest, res: Response) => {
  try {
    const currentUserId = req.user?.id;
    // This route is public (anonymous discovery). No id-shape guard: `posts.id`
    // is `text` holding an ObjectId hex for pre-cutover rows and a uuid v7 for
    // everything after, so a validity check would 404 every post created since
    // the cutover. An unknown id simply matches no row, which is the same 404.
    const postId = String(req.params.id);
    const oxyClient = createScopedOxyClient(req);

    // Two independent reads run concurrently rather than one after the other:
    // the assembled post (cache-fronted — see `postDetailCache`) doesn't need
    // the viewer's privacy/graph state, and that state doesn't need the post.
    // The privacy/graph resolution otherwise happens INSIDE hydration on its
    // unthreaded fallback path as two separate sequential Oxy round trips, on
    // every view of every post; resolving both here and threading the result
    // in cuts that to one — see `resolveViewerPrivacyAndGraph`.
    const [post, viewerContext] = await Promise.all([
      getOrLoadPostRecord(postId, () => loadPostRecord(postId)),
      resolveViewerPrivacyAndGraph(currentUserId, oxyClient),
    ]);

    if (!post) {
      return res.status(404).json({ message: 'Post not found' });
    }

    const hydrated = await postHydrationService.hydratePosts([post], {
      ...hydrationOptionsFor(req, oxyClient),
      viewerPrivacy: viewerContext?.viewerPrivacy,
      viewerGraph: viewerContext?.viewerGraph,
      maxDepth: 2,
      includeLinkMetadata: true,
      // Single-post detail read — the surface that renders the quote count.
      includeQuoteCounts: true,
      originTotalsPriority: true,
      // The route loads by id with no status filter (above), so this is the
      // surface where somebody asks for a post their feed would never have
      // shown them — including a channel's queued story, asked for by one of
      // the people who runs the channel. Hydration spends this only when the
      // post is actually withheld AND an account authored it; an ordinary post
      // detail read asks Oxy nothing extra.
      operatedAccountReader: callerOxyUser(req),
    });

    const hydratedPost = hydrated[0];
    if (!hydratedPost) {
      return res.status(404).json({ message: 'Post not available' });
    }

    if (!profileViewerOf(req).crawler) {
      importRemoteEngagementOnView(post);
      atprotoConnector.repairVideoOnView(post);
    }

    if (currentUserId && allowsPaidPromotion(ageBandOf(req.user))) {
      await attachPromotionBalances([hydratedPost], currentUserId, [post]);
    }
    res.json(hydratedPost);
  } catch (error) {
    logger.error('Error fetching post', error);
    res.status(500).json({ message: 'Error fetching post' });
  }
};

/**
 * `GET /posts/:id/corrections` — a post's public correction trail.
 *
 * The trail is readable exactly when the POST is, and that is enforced by
 * hydrating the post for this viewer and 404ing when hydration drops it —
 * reusing the one ACL rather than restating it. A second implementation of "may
 * this viewer see this post" is a second answer, and the one that is wrong is
 * wrong in the direction of serving superseded bodies of a post the viewer was
 * refused.
 *
 * Public like `getPostById`, for the same reason: a publication's corrections
 * are addressed to whoever read the post, and most of them are not signed in.
 *
 * The response is served straight from the trail rather than from the summary on
 * the post, so `total` and the rows come from one read and cannot disagree about
 * a correction made between two of them.
 */
export const getPostCorrections = async (req: AuthRequest, res: Response) => {
  try {
    const postId = String(req.params.id);
    const post = await loadPostRecord(postId);
    if (!post) {
      return res.status(404).json({ message: 'Post not found' });
    }

    const hydrated = await postHydrationService.hydratePosts([post], {
      ...hydrationOptionsFor(req),
      // The trail is exactly as readable as the post, so it has to be able to
      // reach the same verdict — a channel's operators included, on a post
      // moderation has since restricted.
      operatedAccountReader: callerOxyUser(req),
    });
    if (hydrated.length === 0) {
      return res.status(404).json({ message: 'Post not available' });
    }

    const corrections = await listPostCorrections(postId);
    const response: PostCorrectionsResponse = {
      postId,
      // The post's own counter, NOT `corrections.length`: retention drops
      // intermediate bodies, and a total taken from the surviving rows would
      // report a publication as having corrected itself fewer times than it did.
      total: post.correctionCount,
      corrections,
    };
    return res.json(response);
  } catch (error) {
    logger.error('Error fetching post corrections', { postId: String(req.params.id), error });
    return res.status(500).json({ message: 'Error fetching post corrections' });
  }
};

/**
 * The hashtag discovery predicate: the posts `post_hashtags` lists under the tag.
 *
 * That table holds a row only while its post is public, published and not a
 * collapsed crosspost variant — the triggers of migration 0071 apply the scope
 * this predicate used to spell out — so membership IS the scope.
 *
 * Exported (with {@link buildPostsByTopicFilter}) so the visibility scope can be
 * asserted without booting the controller's server import chain. The page itself
 * does not use it: see {@link findHashtagPage}.
 */
export function buildPostsByHashtagFilter(hashtag: string): SQL {
  return postsListedUnderHashtagSql(hashtag);
}

/**
 * One chronological page of a hashtag: `limit` posts after `cursor`. The read is
 * `postHashtagRepository.findHashtagPage`; this resolves the cursor (a legacy
 * one carrying no timestamp costs one primary-key lookup) into its boundary.
 */
export async function findHashtagPage(hashtag: string, cursor: string | undefined, limit: number) {
  return findHashtagPageAt(hashtag, await chronoCursorBoundary(cursor), limit);
}

/** The search engines' verdict on a hashtag's page (`hashtagVerdict`), or none when the tag names nothing or it cannot be read. */
async function hashtagIndexing(raw: string): Promise<HashtagVerdict | undefined> {
  const tag = normalizeHashtag(raw);
  if (!tag) return undefined;
  try {
    return await hashtagVerdict(tag);
  } catch (error) {
    logger.warn('[posts] hashtag verdict failed', { error });
    return undefined;
  }
}

export const getPostsByHashtag = async (req: AuthRequest, res: Response) => {
  try {
    const hashtag = String(req.params.hashtag);
    const cursor = queryString(req.query.cursor);
    const limit = resolvePageLimit(req.query.limit, POST_PAGE_LIMIT);

    // The first page says whether search engines may show the tag's page, as the web shell's page does (its robots and
    // JSON-LD): the app's head says the same once the reader moved inside the app. A failed verdict leaves it out.
    const [posts, indexing] = await Promise.all([
      findHashtagPage(hashtag, cursor, limit + 1),
      cursor ? undefined : hashtagIndexing(hashtag),
    ]);

    const hasMore = posts.length > limit;
    const postsToReturn = hasMore ? posts.slice(0, limit) : posts;
    const anchor = hasMore ? postsToReturn[postsToReturn.length - 1] : undefined;
    const nextCursor = anchor ? encodeChronoCursor(anchor.createdAt, anchor.id) : undefined;

    const hydratedPosts = await postHydrationService.hydratePosts(postsToReturn, {
      ...hydrationOptionsFor(req),
      maxDepth: 1,
      includeLinkMetadata: true,
    });

    res.json({
      items: await withholdSensitivePosts(hydratedPosts, { viewerId: req.user?.id }),
      hasMore,
      nextCursor,
      ...(indexing ? { indexing } : {}),
    });
  } catch (error) {
    logger.error('Error fetching posts by hashtag', error);
    res.status(500).json({ message: 'Error fetching posts by hashtag' });
  }
};

/**
 * Build the topic-page query filter. Matches a published post whose canonical
 * registry-linked `postClassification.topicRefs.name` OR slug-only
 * `postClassification.topics` equals the normalized (lowercased) topic — the two
 * forms of the one canonical topic list (Stage-B AI refs and the Stage-A
 * rule-based slug baseline). Topic discovery is a public surface, so the
 * filter is constrained to public posts. Topics are stored lowercase, so the
 * lookup is lowercased for index efficiency. Exported for unit testing the canonical `$or`
 * contract without booting the controller's server import chain.
 */
export function buildPostsByTopicFilter(topicName: string): SQL {
  return and(
    topicSlugSql(topicName),
    eq(postsTable.status, 'published'),
    eq(postsTable.visibility, 'public'),
    notCollapsedCrosspostSql(),
  ) as SQL;
}

// Get posts by classified topic or entity name
export const getPostsByTopic = async (req: AuthRequest, res: Response) => {
  try {
    const topicName = String(req.params.topic);
    const cursor = queryString(req.query.cursor);
    const limit = resolvePageLimit(req.query.limit, POST_PAGE_LIMIT);

    const keyset = await chronoCursorSql(cursor);
    const posts = await findPostRecords(
      keyset ? and(buildPostsByTopicFilter(topicName), keyset) : buildPostsByTopicFilter(topicName),
      { orderBy: chronoOrderBy(), limit: limit + 1 },
    );

    const hasMore = posts.length > limit;
    const postsToReturn = hasMore ? posts.slice(0, limit) : posts;
    const anchor = hasMore ? postsToReturn[postsToReturn.length - 1] : undefined;
    const nextCursor = anchor ? encodeChronoCursor(anchor.createdAt, anchor.id) : undefined;

    const hydratedPosts = await postHydrationService.hydratePosts(postsToReturn, {
      ...hydrationOptionsFor(req),
      maxDepth: 1,
      includeLinkMetadata: true,
    });

    res.json({
      posts: await withholdSensitivePosts(hydratedPosts, { viewerId: req.user?.id }),
      topic: topicName,
      hasMore,
      nextCursor,
    });
  } catch (error) {
    logger.error('Error fetching posts by topic', error);
    res.status(500).json({ message: 'Error fetching posts by topic' });
  }
};
