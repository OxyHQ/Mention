import { markEthosFolded } from '../services/ethos/folding';
import {
  CommunityPostError,
  resolveNativePostCommunity,
} from '../services/communities/communityPosting';
import { errorResponse, respondWithApiError } from '../utils/error';
import { threadReplyVisibilitySql } from '../db/posts/postAudience';
import type { SafetyRequester } from '@oxy.so/contracts';
import type { Response } from 'express';
import { and, desc, eq, inArray, isNotNull, ne, notInArray, sql, type SQL } from 'drizzle-orm';
import {
  type CreateReplyRequest,
  type CreateRepostRequest,
  PostType,
  PostVisibility,
  type PostContent,
  type HydratedPost,
  type ReplyFeedItem,
} from '@mention/shared-types';
import { mentionTextsFromContent } from '@mention/shared-types/mentions';
import { posts as postsTable } from '../db/schema/posts';
import {
  readPostCounters,
  CHRONO_DESC,
  deletePostRecord,
  findPostRecords,
  insertPostRecord,
  loadPostRecord,
} from '../db/posts/postRepository';
import { POST_CLASSIFICATION_PENDING, type PostRecord } from '../db/posts/postRecord';
import { isUniqueViolation } from '@oxy.so/db';
import { getRuntimeOxyClient } from '../runtime/oxyClient';
import {
  emitPostEngagement,
  POST_ENGAGEMENT_EVENTS,
} from '../services/engagement/postEngagementBroadcast';
import {
  userPreferenceService,
  readInteractionSurface,
} from '../services/feed/UserPreferenceService';
import { affinityEventService } from '../services/feed/AffinityEventService';
import { postHydrationService } from '../services/posts/PostHydrationService';
import type { HydrationOptions } from '../services/posts/postHydration/types';
import { withholdSensitivePosts } from '../services/moderation/safety/sensitiveGate';
import { hydrationOptionsFor } from '../utils/hydrationOptions';
import { requestLanguageCandidates, type RequestLanguages } from '../utils/viewerLanguage';
import { canRequestReadPost } from '../services/posts/access/postReadAccess';
import { catalogReader, type CatalogReader } from '../services/watch/filmCatalog';
import { loadCreatorHearts, loadPinnedReplyId } from '../services/posts/replyHighlights';
import {
  importNextOriginReplies,
  type OriginRepliesNotice,
  originRepliesForFirstPage,
} from '../connectors/remoteRepliesImport';
import { loadUserSettings } from '../db/userProfile/userSettingsRepository';
import {
  checkFollowAccess,
  extractFollowingIds,
  requiresAccessCheck,
  resolveViewerPrivacyAndGraph,
  ProfileVisibility,
  type OxyClient,
  type ViewerPrivacyContext,
  type ViewerGraphContext,
} from '../utils/privacyHelpers';
import { getOrLoadPostRecord } from '../services/posts/postDetailCache';
import type { OxyAuthRequest as AuthRequest } from '@oxy.so/core/server';
import { logger } from '../utils/logger';
import { enrichIngestedPosts } from '../services/posts/postEnrichment';
import { validateAndNormalizeLimit, FEED_CONSTANTS } from '../utils/feedUtils';
import { notCollapsedCrosspostSql } from '../utils/feedQueryBuilder';
import { chronoCursorSql, chronoOrderBy, ScoreCursor } from '../mtn/feed/CursorBuilder';
import { encodeChronoCursor } from '../utils/chronoCursor';
import { rankingWeight } from '../utils/rankingWeight';
import { mergeHashtags, reconcileMentionIdsForPost } from '../utils/textProcessing';
import { hashtagsSchema, parseFailureMessage } from './posts/composeInput';
import { foldProfileLinkMentions } from '../services/posts/profileLinkMentions';
import { resolveLinkedPostQuote } from '../services/posts/linkedPostQuote';
import { assertPostMediaLimits } from '../services/posts/access/postMediaLimits';
import { toFederationPostPayload } from '../services/serviceRegistry';
import { normalizeMediaItems } from '../utils/mediaInput';
import { queryString } from '../utils/queryParams';
import { buildAuthorship } from '../utils/postAuthorship';
import { validateShareTarget } from '../utils/postAccessControl';
import { postIsAuthoredByChannel } from '../utils/channelReplyGate';
import { baselineContentClassifier } from '../services/moderation/BaselineContentClassifier';
import { carriesOnlyText } from '../services/moderation/contentClassification/linkOnly';
import { toStoredContent } from '../services/posts/postVariants';
import { createScopedOxyClient, callerOxyUser } from '../utils/oxyHelpers';
import { safetyRequesterFor } from '../utils/safetyRequester';
import type { OperatedAccountReader } from '../services/accounts/publishAsAccount';
import { federateAsResolvedActor } from '../connectors/outboundFederation';
import { sanitizePodcast } from '../utils/podcastReference';
import { sanitizeJobInput, resolveJobContent } from '../utils/jobPostAttachment';
import { recordRecentReplierForPost } from '../services/posts/PostRecentReplierService';
import { postCreationService } from '../services/posts/PostCreationService';
import { trackBackgroundWork } from '../runtime/backgroundWork';
import { UserPrivacyManager } from '../mtn/UserPrivacyManager';
import { queuePostForIndexNow } from '../services/webshell/indexNow';
import { purgePostPages } from '../services/webshell/postPageEdgePurge';
import { atprotoConnector } from '../connectors/atproto/AtprotoConnector';
import { profileViewerOf } from '../connectors/profileViewAdmission';

/**
 * The one message both "already boosted" answers use.
 *
 * The optimistic read and the unique-index violation are the same fact observed
 * a moment apart, so a client cannot be asked to tell them apart — and two
 * literals would drift the moment one is reworded.
 */
const ALREADY_REPOSTED_ERROR = 'You have already boosted this content';

/**
 * Hard cap on how many posts of an author's self-thread continuation spine the
 * post-detail thread view returns. Threads are short in practice (a handful of
 * continuations); this is a safety ceiling mirroring the frontend ancestor walk
 * guard (MAX_ANCESTOR_DEPTH), guarding against a runaway thread.
 */
const MAX_THREAD_CONTINUATION_DEPTH = 50;

/**
 * The `sort=best` ranking of a replies page: likes, plus boosts weighted 2×,
 * plus replies weighted 1.5×.
 *
 * Declared ONCE, as both a SQL expression and the identical arithmetic in
 * TypeScript, because the page's ORDER BY and its outgoing cursor have to agree
 * on the number to the last bit — a cursor minted from a differently-rounded
 * score bounds the next page in the wrong place and drops or repeats rows.
 *
 * Every weight goes through `rankingWeight`: drizzle infers a bound parameter's
 * type from the column beside it, so a bare `${2.5}` next to an integer column
 * is declared `int4` and Postgres rejects it at runtime while type-checking
 * perfectly. The whole-number weight would survive that; spelling one of the two
 * differently is how the next fractional weight added here fails in production.
 */
const REPLY_BOOST_WEIGHT = 2;
const REPLY_COMMENT_WEIGHT = 1.5;

const REPLY_ENGAGEMENT_SCORE = sql<number>`(
  ${postsTable.statsLikesCount}
  + ${postsTable.statsRepostsCount} * ${rankingWeight(REPLY_BOOST_WEIGHT)}
  + ${postsTable.statsCommentsCount} * ${rankingWeight(REPLY_COMMENT_WEIGHT)}
)`;

function replyEngagementScore(post: PostRecord): number {
  return (
    post.stats.likesCount +
    post.stats.boostsCount * REPLY_BOOST_WEIGHT +
    post.stats.commentsCount * REPLY_COMMENT_WEIGHT
  );
}

/**
 * A follower/mention reference may arrive as a bare user-id string or as a
 * populated object carrying `id`/`_id`. Used when checking reply permissions.
 */
type FollowerRef = string | { id?: string; _id?: string };

/**
 * Feed Controller
 *
 * Replies, thread continuations, the pinned post, and the reply/boost write
 * paths. The profile feed itself is served by the MTN engine
 * (`author|<oxyUserId>|<tab>`), not from here.
 *
 * @class FeedController
 */

/**
 * The post `userId` pinned, as a reader with `options.viewerId` (none: signed out) is served it (`GET /feed/user/:userId/pinned`,
 * the profile's posts tab draws it first), or null. Read access to the profile is the caller's to have checked. The profile's first
 * frame (webShell) draws the same post a signed-out reader's app then reads.
 */
export async function pinnedPostFor(
  userId: string,
  options: { viewerId?: string; hydration?: Partial<HydrationOptions> } = {},
): Promise<HydratedPost | null> {
  const [pinnedPost] = await findPostRecords(
    and(
      eq(postsTable.oxyUserId, userId),
      eq(postsTable.metadataIsPinned, true),
      eq(postsTable.visibility, 'public'),
    ),
    /**
     * `updated_at` is NOT NULL, so the descending sort has no NULL ordering
     * to get wrong; `id` breaks a tie deterministically so
     * two posts pinned in the same millisecond do not alternate per request.
     *
     * MULTIPLE PINS ARE INTENDED, so this picking one is a product question
     * and not a bug to tidy: nothing clears a previous pin, and the
     * ActivityPub `featured` collection is an `OrderedCollection` of the
     * user's pinned posts — plural — and emits all of them. What is
     * undecided is which one the profile HEADER shows, and `updated_at` is
     * only an accident of who edited last. That belongs to whoever owns the
     * profile header.
     *
     * The `id` tiebreak carries the mixed-shape hazard (`text` holding
     * ObjectId hex before the cutover and uuid v7 after, `'0' < '6'` under
     * the collation, so it prefers the OLDER post), but it fires only when
     * two posts are pinned within the same millisecond. Left as-is on
     * purpose: changing which pin wins is the product decision above.
     */
    { orderBy: [desc(postsTable.updatedAt), desc(postsTable.id)], limit: 1 },
  );

  if (!pinnedPost) return null;

  const [hydrated] = await postHydrationService.hydratePosts([pinnedPost], {
    ...options.hydration,
    maxDepth: 1,
    includeLinkMetadata: true,
  });
  const [shown] = await withholdSensitivePosts(hydrated ? [hydrated] : [], {
    viewerId: options.viewerId,
  });
  return shown ?? null;
}

class FeedController {
  /**
   * Transform posts to include full profile data and engagement stats
   *
   * @param posts - Raw post documents from database
   * @param currentUserId - Current user ID for personalization
   * @returns Array of hydrated posts with user data and engagement stats
   */
  // Public because the list-timeline route (`routes/lists.ts`) reuses the same
  // hydration path as the controller's own feed endpoints.
  async transformPostsWithProfiles(
    posts: object[],
    currentUserId?: string,
    oxyClient?: OxyClient,
    // Only the single-item detail route asks for quote counts — see
    // `HydrationOptions.includeQuoteCounts` for why the feed does not. It is
    // also the only caller that can be handed a WITHHELD post (it loads by id;
    // the list timeline beside it filters on status), so it is the only one that
    // supplies an operated-account reader — see `HydrationOptions` for what
    // decides whether that reader is ever actually asked anything.
    options: {
      safetyRequester?: SafetyRequester;
      // Who the reader is for the country gates (`catalogReader`): a geo-restricted post is not hydrated for them.
      catalogReader?: CatalogReader;
      requestLanguages?: RequestLanguages;
      includeQuoteCounts?: boolean;
      originTotalsPriority?: boolean;
      operatedAccountReader?: OperatedAccountReader;
      // Threaded by a caller that already resolved these (e.g. `getFeedItemById`
      // via `resolveViewerPrivacyAndGraph`) so hydration skips its own unthreaded
      // fallback — two separate sequential Oxy round trips otherwise, on every
      // call. See `HydrationOptions.viewerPrivacy`/`viewerGraph`.
      viewerPrivacy?: ViewerPrivacyContext;
      viewerGraph?: ViewerGraphContext;
      // A hydration FAILURE rethrows instead of reading as an empty result.
      // The single-item route needs this: there, empty means "this viewer may
      // not read it" (a 404), and a failed read must not be reported as one.
      // A feed keeps the default — one bad page must not blank the timeline.
      rethrow?: boolean;
    } = {},
  ): Promise<HydratedPost[]> {
    try {
      if (!posts || posts.length === 0) {
        return [];
      }

      // Optional context stays shallow; canonical hydration always includes
      // bounded quote/boost content, including on the single-item detail route.
      const hydrated = await postHydrationService.hydratePosts(posts, {
        viewerId: currentUserId,
        safetyRequester: options.safetyRequester,
        catalogReader: options.catalogReader,
        requestLanguages: options.requestLanguages,
        oxyClient,
        maxDepth: 0,
        includeLinkMetadata: true,
        includeFullArticleBody: false, // Don't include article bodies in feed
        includeFullMetadata: false, // Skip some metadata fields for performance
        includeQuoteCounts: options.includeQuoteCounts === true,
        originTotalsPriority: options.originTotalsPriority === true,
        operatedAccountReader: options.operatedAccountReader,
        viewerPrivacy: options.viewerPrivacy,
        viewerGraph: options.viewerGraph,
      });

      // Ensure all posts have required fields
      return hydrated.filter((post) => {
        if (!post || !post.id) {
          logger.warn('[Feed] Filtered out post without id', post);
          return false;
        }
        if (!post.user || !post.user.id) {
          logger.warn('[Feed] Filtered out post without user', post.id);
          return false;
        }
        return true;
      });
    } catch (error) {
      logger.error('[Feed] Error transforming posts', error);
      if (options.rethrow) throw error;
      // Return empty array instead of throwing to prevent feed from breaking
      return [];
    }
  }

  /**
   * Get list of blocked and muted user IDs for filtering
   *
   * @param userId - Current user ID
   * @returns Array of user IDs to filter out
   */
  private async getBlockedAndMutedUserIds(
    userId?: string,
    oxyClient?: OxyClient,
  ): Promise<string[]> {
    if (!userId) return [];

    const privacyState = await UserPrivacyManager.loadPrivacyState(userId, {
      oxyClient,
    });
    return Array.from(privacyState.excludedUserIds);
  }

  /**
   * Filter out posts from blocked and muted users
   *
   * @param posts - Array of posts to filter
   * @param blockedAndMutedIds - Array of user IDs to filter out
   * @returns Filtered posts array
   */
  private filterBlockedAndMutedPosts<T extends { oxyUserId?: unknown }>(
    posts: T[],
    blockedAndMutedIds: string[],
  ): T[] {
    if (blockedAndMutedIds.length === 0) return posts;

    const excludedIds = new Set(blockedAndMutedIds);
    return posts.filter((post) => {
      const authorId = post.oxyUserId == null ? '' : String(post.oxyUserId);
      return !excludedIds.has(authorId);
    });
  }

  /**
   * Federate a local boost / unboost outbound as an ActivityPub
   * `Announce` / `Undo(Announce)`. The boosted ORIGINAL post is untouched by an
   * unboost, so target resolution works from `boostOf` in both directions.
   */
  private federateRepostChange(
    kind: 'post.boost' | 'post.unboost',
    repost: { _id: unknown; boostOf: string; createdAt: string | Date },
    reposterOxyUserId: string,
  ): void {
    federateAsResolvedActor(reposterOxyUserId, kind, (username) => ({
      kind,
      boost: { _id: repost._id, boostOf: repost.boostOf, createdAt: repost.createdAt },
      actorOxyUserId: reposterOxyUserId,
      actorUsername: username,
    }));
  }

  /**
   * Federate a local reply (the `POST /feed/reply` path) outbound as an
   * ActivityPub `Create(Note)` through the SAME `post.create` seam
   * `PostCreationService` uses — so the connector applies the reply enrichment
   * (`inReplyTo` + parent-author `Mention`, delivery to the parent author's inbox
   * for a federated parent) and the sharing/visibility gates identically to the
   * `POST /posts` reply path. Passing `parentPostId` is what routes it to the
   * reply-addressing branch of `federateNewPost`. A pending-review (private) reply
   * carries `visibility: private`, so the connector skips it.
   *
   * **The whole DOCUMENT goes through the seam, never a field list.** The Note
   * builder reads more than `LocalPostEventPayload` names — `metadata.isSensitive`
   * becomes the Note's `sensitive` flag and `quoteOf` becomes its quote fields —
   * so a hand-picked payload silently federated a sensitive reply UNMARKED and a
   * quote reply with no quote. `PostCreationService` has always passed the
   * document; this path now does too, which is also what stops the next field the
   * builder learns to read from going missing here alone. `createdAt` needs no
   * normalization for the same reason: the builder accepts a `Date` or an ISO
   * string and emits ISO either way.
   */
  private federateReply(reply: PostRecord, replierOxyUserId: string): void {
    federateAsResolvedActor(replierOxyUserId, 'reply', (username) => ({
      kind: 'post.create',
      post: toFederationPostPayload(reply),
      actorOxyUserId: replierOxyUserId,
      actorUsername: username,
    }));
  }

  /**
   * Create a reply to a post
   */
  async createReply(req: AuthRequest, res: Response) {
    try {
      const { postId, content, mentions, hashtags } = req.body as CreateReplyRequest;
      // Accept content as either a string or an object; normalize to PostContent shape
      // Project provider input below before storing it. Jobs are resolved by
      // Mention; podcasts remain opaque references even when a client sends a snapshot.
      const replyContent: PostContent =
        typeof content === 'string'
          ? { text: content }
          : { ...(content ?? { text: '' }), podcast: undefined, job: undefined };

      // A reply carries composer media, so it is a write boundary like
      // `POST /posts`: the client's items go through the SAME normalizer
      // (whitelisted fields, canonical alt text, length cap). This path persists
      // the document itself — and signs it onto the author's MTN hash chain —
      // so an un-normalized `alt` accepted here would be immutable.
      if (Array.isArray(replyContent.media)) {
        replyContent.media = normalizeMediaItems(replyContent.media);
      }

      const currentUserId = req.user?.id;

      if (!currentUserId) {
        return res.status(401).json({ error: 'Authentication required' });
      }

      if (!content || !postId) {
        return res.status(400).json({ error: 'Content and post ID are required' });
      }

      /**
       * `postId` arrives as JSON, so it can be an OBJECT, and it reaches both the
       * parent lookup below and the counter update further down.
       *
       * Every id below is a BOUND PARAMETER against a `text` column, so an operator object can no longer become a predicate — but a
       * non-string still has no business being interpolated as one, and the type
       * check costs nothing.
       *
       * The id-SHAPE check (`isValidObjectId`) is deliberately NOT carried over:
       * `posts.id` holds pre-cutover ObjectId hex AND post-cutover uuid v7, so it
       * would 400 every post this instance has minted since the cutover.
       */
      if (typeof postId !== 'string') {
        return res.status(400).json({ error: 'Invalid post ID' });
      }

      // `hashtags` is typed `string[]` by `CreateReplyRequest` and is whatever
      // JSON arrived. It went straight to `mergeHashtags`, which calls `.map` on
      // it, so `hashtags: "cat"` answered 500 with the internal
      // `(userProvided || []).map is not a function` in the response body — and
      // an array of any size was written to `posts.hashtags` unbounded. Same
      // schema, same bounds, as `POST /posts`. A falsy value still means "none".
      let parsedHashtags: string[] | undefined;
      if (hashtags) {
        const parsed = hashtagsSchema.safeParse(hashtags);
        if (!parsed.success) {
          return res.status(400).json({ error: parseFailureMessage(parsed.error) });
        }
        parsedHashtags = parsed.data;
      }

      // Fetch parent post to check reply permissions. A parent the viewer may
      // not read answers exactly as a missing one: replying under it would both
      // confirm it exists and notify its author.
      const parentPost = await loadPostRecord(postId);
      if (!parentPost || !(await canRequestReadPost(req, postId))) {
        return res.status(404).json({ error: 'Post not found' });
      }

      // A CHANNEL POST TAKES NO REPLIES, and this gate sits ABOVE the whole
      // reply-permission block below on purpose — twice over:
      //
      //  - that block is skipped entirely when the permissions include `'anyone'`,
      //    which is every ordinary post, so a check inside it would simply not run;
      //  - and it contains an unconditional escape (`parentAuthorId ===
      //    currentUserId`) that lets an author answer their own post even under
      //    `replyPermission: ['nobody']`. For a channel the rule is STRUCTURAL, not
      //    a per-post preference: neither the writer nor the channel's owner replies.
      //
      // It reads the parent AUTHOR's Oxy account kind and never
      // `replyPermission` — see `utils/channelReplyGate` for why leaning on that
      // field would let a later `PATCH /posts/:id/settings` reopen the post.
      if (await postIsAuthoredByChannel(parentPost)) {
        return res.status(403).json({ error: 'This post does not accept replies' });
      }

      // Check reply permissions
      const permissions: string[] = parentPost.replyPermission;

      if (!permissions.includes('anyone')) {
        const parentAuthorId = parentPost.oxyUserId ?? undefined;

        // If replying to own post, always allow
        if (parentAuthorId === currentUserId) {
          // Allow
        } else {
          let canReply = false;

          if (permissions.includes('nobody')) {
            canReply = false;
          } else {
            try {
              for (const perm of permissions) {
                if (canReply) break;
                switch (perm) {
                  case 'followers': {
                    if (!parentAuthorId) break;
                    const authorFollowers =
                      await getRuntimeOxyClient().follows.followers(parentAuthorId);
                    canReply =
                      authorFollowers?.followers?.some((f: FollowerRef) => {
                        const followerId = typeof f === 'string' ? f : f.id || f._id;
                        return (
                          followerId === currentUserId ||
                          String(followerId) === String(currentUserId)
                        );
                      }) || false;
                    break;
                  }
                  case 'following': {
                    if (!parentAuthorId) break;
                    try {
                      const authorFollowing =
                        await getRuntimeOxyClient().follows.following(parentAuthorId);
                      const followingIds = extractFollowingIds(authorFollowing);
                      canReply = followingIds.includes(currentUserId);
                    } catch (error) {
                      logger.warn('Failed to check author following', error);
                    }
                    break;
                  }
                  case 'mentioned': {
                    canReply = parentPost.mentions.some((m: FollowerRef) => {
                      const mentionId = typeof m === 'string' ? m : m.id || m._id;
                      return (
                        mentionId === currentUserId || String(mentionId) === String(currentUserId)
                      );
                    });
                    break;
                  }
                }
              }
            } catch (error) {
              logger.error('Error checking reply permissions', error);
              canReply = false;
            }
          }

          if (!canReply) {
            return res.status(403).json({
              error: 'You do not have permission to reply to this post',
              replyPermission: permissions,
            });
          }
        }
      }

      // A reply is a post: its new files meet the same Plus limits as `POST /posts`.
      await assertPostMediaLimits(req, [replyContent]);

      // Create reply post
      const mergedTags = mergeHashtags(replyContent?.text || '', parsedHashtags);
      // A profile link the author pasted becomes a real mention here, exactly as
      // it does on `POST /posts` and on the federated ingest — see
      // `foldProfileLinkMentions`. Run AFTER the hashtag merge so what counts as
      // a hashtag is still read off the body the author actually typed.
      const foldedMentions = await foldProfileLinkMentions(replyContent, mentions);
      const reconciledMentions = reconcileMentionIdsForPost(
        mentionTextsFromContent(replyContent),
        foldedMentions.mentions,
      );

      // Persist only a reference; provider availability never blocks publication.
      replyContent.podcast =
        sanitizePodcast(typeof content === 'string' ? undefined : content?.podcast) ?? undefined;

      // A reply may attach a Mention job listing, same untrusted-reference
      // input projection as podcasts; the job itself belongs to Mention.
      const replySanitizedJob = sanitizeJobInput(
        typeof content === 'string' ? undefined : content?.job,
      );
      if (replySanitizedJob) {
        try {
          const jobContent = await resolveJobContent(replySanitizedJob.mentionJobId);
          if (jobContent) replyContent.job = jobContent;
        } catch (jobError) {
          logger.warn('createReply: failed to resolve Mention job; dropping', {
            userId: currentUserId,
            mentionJobId: replySanitizedJob.mentionJobId,
            error: jobError,
          });
        }
      }

      // Stage-A deterministic classification. This native reply path writes the
      // row directly (not via PostCreationService), so the baseline fields are
      // computed here while `status` stays `pending` so the AI batch still
      // enriches it. Best-effort: never block the reply on classification.
      let classification: PostRecord['postClassification'] | undefined;
      let primaryLanguage: string | undefined;
      try {
        const signals = await baselineContentClassifier.classify({
          text: replyContent?.text,
          hashtags: mergedTags,
          bodyOnly: carriesOnlyText(replyContent),
        });
        // The classification carries ONLY the multi-language `languages` array;
        // the primary (`languages[0]`) is written to the top-level AP
        // `post.language`. `attempts` is internal bookkeeping and starts at the
        // column default.
        classification = {
          status: POST_CLASSIFICATION_PENDING,
          attempts: 0,
          topics: signals.topics,
          languages: signals.languages,
          region: signals.region,
          hashtagsNorm: signals.hashtagsNorm,
          trendTerms: signals.trendTerms,
          sensitive: signals.sensitive,
          scores: signals.scores,
          version: signals.version,
          sentiment: 'neutral',
          intent: 'other',
          confidence: 0,
          classifiedAt: new Date(signals.classifiedAt),
        };
        primaryLanguage = signals.languages[0];
      } catch (classifyError) {
        logger.warn(
          'createReply: baseline classification failed; saving with default pending',
          classifyError,
        );
      }

      // If reviewReplies is enabled, set visibility to pending or use a flag
      // For now, we'll still create it but mark it for review
      // A reply is written in its thread's community, hosted here or remote — the
      // same rule `POST /posts` applies through `PostCreationService`, including
      // the refusal of a member its moderators banned.
      const communityOxyUserId = await resolveNativePostCommunity({
        requestedCommunityOxyUserId: null,
        authorId: currentUserId,
        publishedAsAccount: false,
        parentPostId: postId,
        boostOf: null,
        visibility: PostVisibility.PUBLIC,
        hasTitle: false,
      });

      // A link to one of our posts quotes it here as it does on `POST /posts`.
      const quoteOf = await resolveLinkedPostQuote(replyContent);

      const reply = await insertPostRecord({
        oxyUserId: currentUserId,
        communityOxyUserId,
        authorship: buildAuthorship(currentUserId, []),
        type: quoteOf ? PostType.QUOTE : PostType.TEXT,
        quoteOf,
        // The body's ONLY home is the primary rendition. This path used to write
        // `content.text` straight through; `posts` has no text column, so the conversion is what keeps the
        // reply from being stored blank.
        content: toStoredContent(replyContent, primaryLanguage),
        status: 'published',
        visibility: parentPost.reviewReplies ? PostVisibility.PRIVATE : PostVisibility.PUBLIC,
        parentPostId: postId,
        threadId: parentPost.threadId ?? parentPost.id,
        hashtags: mergedTags,
        mentions: reconciledMentions,
        ...(primaryLanguage != null ? { language: primaryLanguage } : {}),
        ...(classification ? { postClassification: classification } : {}),
      });
      await recordRecentReplierForPost(reply);
      // This path stores through the repository directly, so it owes the
      // post-ingest enrichment itself (media metadata, link-card warm).
      enrichIngestedPosts([reply]);
      queuePostForIndexNow(reply);
      // ...and the notifications: the parent's authors hear about the reply, and
      // everyone it @mentions about the mention. Detached and tracked exactly as
      // `POST /posts` does it — the replier is not waiting on other people's
      // inboxes, and the shutdown drain still waits for it.
      trackBackgroundWork(postCreationService.notifyCreatedPost(reply, currentUserId));

      // Affinity graph: the replier expresses affinity toward the parent post's
      // author. Fire-and-forget — buffering must never block or fail the reply.
      const parentAuthorId = parentPost.oxyUserId ?? undefined;
      if (parentAuthorId) {
        void affinityEventService
          .record({
            fromUserId: currentUserId,
            toUserId: parentAuthorId,
            type: 'reply',
            eventId: `reply:${reply.id}`,
          })
          .catch(() => undefined);
      }

      // The parent's count was already moved by `insertPostRecord`, inside the
      // same transaction as the reply row — every creation path counts now, not
      // just this one. This READS it back, which is what the broadcast wanted all
      // along: the number the database holds, rather than a count this request
      // computed and hoped was still current.
      const updatedParent = await readPostCounters(postId);

      // Outbound federation: deliver the reply as a Create(Note) with `inReplyTo`
      // + a parent-author Mention to the replier's remote followers AND (when the
      // parent is federated) the parent author's inbox — through the SAME seam the
      // `POST /posts` reply path uses. Native reply only (this endpoint never
      // creates federated posts); gated on sharing + public visibility inside the
      // connector. Fire-and-forget — never blocks the reply response.
      this.federateReply(reply, currentUserId);

      // Hydrate the created reply at maxDepth 1 so the response + socket payload
      // carry the author summary and engagement shape (and, when the reply is a
      // quote, the embedded quoted card) — matching the feed/detail DTO instead
      // of a raw `.toObject()`.
      const [hydratedReply] = await postHydrationService.hydratePosts([reply], {
        ...hydrationOptionsFor(req),
        maxDepth: 1,
        includeLinkMetadata: true,
      });

      // Only the parent's new reply count goes to the room. `hydratedReply` was
      // built for the REPLIER's viewer context and stays in the HTTP response,
      // where exactly one person reads it; broadcasting it would hand every other
      // room member the replier's own viewer state, and no client reads it there.
      emitPostEngagement({
        event: POST_ENGAGEMENT_EVENTS.REPLIED,
        postId,
        ...(updatedParent?.oxyUserId ? { authorOxyUserId: updatedParent.oxyUserId } : {}),
        imported: updatedParent?.imported,
        counts: { replies: updatedParent?.commentsCount },
        actorId: currentUserId,
      });

      res.status(201).json({
        success: true,
        reply: hydratedReply,
      });
    } catch (error) {
      if (respondWithApiError(res, error)) return;
      if (error instanceof CommunityPostError) {
        return res.status(error.status).json({ message: error.message });
      }
      logger.error('Error creating reply', error);
      errorResponse(res, 500, 'Failed to create reply');
    }
  }

  /**
   * Create a boost
   */
  async createRepost(req: AuthRequest, res: Response) {
    try {
      const { originalPostId, content, mentions, hashtags } = req.body as CreateRepostRequest;
      const currentUserId = req.user?.id;
      const surface = readInteractionSurface(req.body);

      if (!currentUserId) {
        return res.status(401).json({ error: 'Authentication required' });
      }

      if (!originalPostId) {
        return res.status(400).json({ error: 'Original post ID is required' });
      }

      // A client-supplied id reaches three queries here. The TYPE check stays and
      // is the whole guard now: `postId` arrives as JSON, so it can be an OBJECT,
      // and an object must never be read as a query operator. Every id below is a BOUND PARAMETER against a
      // `text` column, so an operator object can no longer become a predicate —
      // but a non-string still has no business being interpolated as one.
      //
      // The id-SHAPE check (`isValidObjectId`) is deliberately NOT carried over:
      // `posts.id` holds pre-cutover ObjectId hex AND post-cutover uuid v7, so it
      // would 400 every post this instance has minted since the cutover.
      if (typeof originalPostId !== 'string') {
        return res.status(400).json({ error: 'Invalid post ID' });
      }

      // As on the reply path above: `hashtags` reached `mergeHashtags` unread,
      // so a truthy non-array was a `TypeError` and a 500, and an array of any
      // size was stored unbounded.
      let parsedHashtags: string[] | undefined;
      if (hashtags) {
        const parsedHashtagsResult = hashtagsSchema.safeParse(hashtags);
        if (!parsedHashtagsResult.success) {
          return res.status(400).json({ error: parseFailureMessage(parsedHashtagsResult.error) });
        }
        parsedHashtags = parsedHashtagsResult.data;
      }

      const originalPost = await loadPostRecord(originalPostId);
      const shareValidation = await validateShareTarget(req, originalPost, { action: 'repost' });
      if (!shareValidation.ok) {
        return res.status(shareValidation.status).json({ error: shareValidation.message });
      }

      /**
       * The cheap answer for the overwhelmingly common case. It is NOT the
       * authority and must not be read as one: there is nothing between this
       * read and the insert below, so two concurrent boosts both see "no". The
       * authority is `posts_one_repost_per_account_key`, whose violation is
       * caught at the insert and answered identically.
       */
      const [existingRepost] = await findPostRecords(
        and(eq(postsTable.oxyUserId, currentUserId), eq(postsTable.repostOf, originalPostId)),
        { orderBy: CHRONO_DESC, limit: 1 },
      );

      if (existingRepost) {
        return res.status(400).json({ error: ALREADY_REPOSTED_ERROR });
      }

      // Create boost
      const mergedTags = mergeHashtags(content?.text || '', parsedHashtags);
      // The boosted original owns its own attachments; the boost carries its
      // author's commentary without adding separate podcast or job cards.
      const repostContent: PostContent = {
        ...(content ?? { text: '' }),
        podcast: undefined,
        job: undefined,
      };
      await assertPostMediaLimits(req, [repostContent]);
      // The comment on a boost is a body the author typed, so a profile link in
      // it becomes a mention on the same terms as every other write boundary.
      const foldedMentions = await foldProfileLinkMentions(repostContent, mentions);
      const reconciledMentions = reconcileMentionIdsForPost(
        mentionTextsFromContent(repostContent),
        foldedMentions.mentions,
      );

      let repost: PostRecord;
      try {
        repost = await insertPostRecord({
          oxyUserId: currentUserId,
          authorship: buildAuthorship(currentUserId, []),
          type: PostType.REPOST,
          // A bare boost has an empty body, so this yields no rendition at all —
          // which is the point: `boostOf` is what hydration renders. A boost with
          // commentary keeps its words as the primary rendition, as before.
          content: toStoredContent(repostContent, undefined),
          status: 'published',
          visibility: PostVisibility.PUBLIC,
          boostOf: originalPostId,
          hashtags: mergedTags,
          mentions: reconciledMentions,
        });
      } catch (error: unknown) {
        /**
         * The loser of two concurrent boosts. NAMED rather than a bare `23505`:
         * this branch answers for one rule, and a future unique index on `posts`
         * must not be silently reported to the client as "already boosted".
         *
         * Nothing is left behind — `insertPostRecord` writes the post and its
         * child rows in ONE transaction, so the violation rolls the whole thing
         * back. The answer is the same 400 the read above would have given, and
         * it is the truthful one: by the time this request finished, that account
         * had boosted that post.
         */
        // A row stored as 'repost' is covered by the _v2 index; one stored as 'boost' by the older one
        // (docs/repost-rename.md). Either can be the one that fires, so both answer the same.
        if (
          isUniqueViolation(error, 'posts_one_repost_per_account_v2_key') ||
          isUniqueViolation(error, 'posts_one_repost_per_account_key')
        ) {
          return res.status(400).json({ error: ALREADY_REPOSTED_ERROR });
        }
        throw error;
      }

      // The original's authors hear about the boost (and anyone the boost's
      // commentary @mentions). Only reached by the boost that actually landed —
      // both "already boosted" answers returned above.
      trackBackgroundWork(postCreationService.notifyCreatedPost(repost, currentUserId));

      // Outbound federation: announce the boost to the booster's remote
      // followers (and, if the original is federated, its author's instance).
      // Local booster only — a native boost has `federation == null`.
      if (repost.federation == null) {
        this.federateRepostChange(
          'post.boost',
          { _id: repost.id, boostOf: originalPostId, createdAt: repost.createdAt },
          currentUserId,
        );
      }

      // Affinity graph: the booster expresses affinity toward the boosted post's
      // author. Fire-and-forget — buffering must never block or fail the boost.
      const repostedAuthorId = originalPost?.oxyUserId ?? undefined;
      if (repostedAuthorId) {
        void affinityEventService
          .record({
            fromUserId: currentUserId,
            toUserId: repostedAuthorId,
            type: 'boost',
            eventId: `boost:${repost.id}`,
          })
          .catch(() => undefined);
      }

      // The insert counted the boost; read the number the broadcast carries.
      const updatedStats = await readPostCounters(originalPostId);

      // Record interaction for user preference learning
      try {
        await userPreferenceService.recordInteraction(currentUserId, originalPostId, 'boost', {
          surface,
        });
      } catch (error) {
        logger.warn('Failed to record interaction for preferences', error);
      }

      // A boost has an intentionally empty content body and relies on `boostOf`
      // for its rendered content. Hydrate at maxDepth 1 so the response + socket
      // payload carry the embedded original, the author summary, and the engagement
      // shape — matching the feed/detail DTO instead of a raw `.toObject()`.
      const [hydratedRepost] = await postHydrationService.hydratePosts([repost], {
        ...hydrationOptionsFor(req),
        maxDepth: 1,
        includeLinkMetadata: true,
      });

      // Everyone watching the ORIGINAL gets its new boost count. The hydrated
      // boost itself is deliberately NOT broadcast: it was hydrated for the
      // booster's viewer context, so its `viewerState` describes the booster, and
      // sending it to a room would tell every other member what the booster has
      // liked and saved. Nothing on the client reads it — the count is the point.
      emitPostEngagement({
        event: POST_ENGAGEMENT_EVENTS.REPOSTED,
        postId: originalPostId,
        ...(updatedStats?.oxyUserId ? { authorOxyUserId: updatedStats.oxyUserId } : {}),
        imported: updatedStats?.imported,
        counts: { boosts: updatedStats?.boostsCount },
        actorId: currentUserId,
      });

      res.status(201).json({
        success: true,
        boost: hydratedRepost,
      });
    } catch (error) {
      if (respondWithApiError(res, error)) return;
      logger.error('Error creating boost', error);
      errorResponse(res, 500, 'Failed to create boost');
    }
  }

  /**
   * Unboost a post
   */
  async unrepostItem(req: AuthRequest, res: Response) {
    try {
      const postId = req.params.postId as string;
      const currentUserId = req.user?.id;

      logger.debug('🔄 Unboost request', { postId, currentUserId });

      if (!currentUserId) {
        return res.status(401).json({ error: 'Authentication required' });
      }

      if (!postId) {
        return res.status(400).json({ error: 'Post ID is required' });
      }

      // Interpret :postId as the ORIGINAL post ID for unboost operations.
      // Find and delete the boost row created by the current user that points to
      // this original. Read-then-delete rather than one statement: the delete has
      // to answer with the row's own id and `createdAt` for the MTN tombstone and
      // the `Undo(Announce)`, and `deletePostRecord` reads it back for exactly
      // that reason. The delete is still conditioned on the owner, so a concurrent
      // unboost loses the race and 404s rather than deleting twice.
      const [existing] = await findPostRecords(
        and(eq(postsTable.oxyUserId, currentUserId), eq(postsTable.repostOf, postId)),
        { orderBy: CHRONO_DESC, limit: 1 },
      );
      const repost = existing
        ? await deletePostRecord(existing.id, eq(postsTable.oxyUserId, currentUserId))
        : null;

      if (!repost) {
        return res.status(404).json({ error: 'Boost not found' });
      }
      // The boost's own page (`/p/<boost id>`) leaves the edge. Never throws.
      await purgePostPages([repost.id], 'delete');

      // Outbound federation: retract the boost with an Undo(Announce). The boost
      // row is already deleted, but the returned doc still carries what we need
      // and the boosted ORIGINAL is untouched, so target resolution still works.
      // Local booster only.
      if (repost.federation == null && repost.boostOf) {
        this.federateRepostChange(
          'post.unboost',
          { _id: repost.id, boostOf: repost.boostOf, createdAt: repost.createdAt },
          currentUserId,
        );
      }

      // The delete took the boost off; read the number the broadcast carries.
      const updatedStats = repost.boostOf ? await readPostCounters(repost.boostOf) : null;

      const repostOriginalId = repost.boostOf ?? '';
      emitPostEngagement({
        event: POST_ENGAGEMENT_EVENTS.UNREPOSTED,
        postId: repostOriginalId,
        ...(updatedStats?.oxyUserId ? { authorOxyUserId: updatedStats.oxyUserId } : {}),
        imported: updatedStats?.imported,
        counts: { boosts: updatedStats?.boostsCount },
        actorId: currentUserId,
      });

      res.json({
        success: true,
        message: 'Boost removed successfully',
      });
    } catch (error) {
      logger.error('Error unboosting', error);
      errorResponse(res, 500, 'Failed to unboost');
    }
  }

  /**
   * Resolve the ordered self-thread continuation documents for a self-thread root.
   *
   * Single source of truth for the spine query shared by BOTH
   * {@link getThreadContinuations} (renders the connected spine on the post-detail
   * screen) and {@link getRepliesFeed} (expands a root into its whole spine so
   * external replies to ANY spine node surface — Bluesky behavior). The match shape
   * mirrors ThreadSlicingService.fetchThreadChildren: every post in this thread by
   * the SAME author that hangs off the chain (`parentPostId` present), public +
   * published, in chronological (= thread) order, capped at
   * MAX_THREAD_CONTINUATION_DEPTH.
   *
   * Returns the lean documents (not just ids) so the continuation endpoint hydrates
   * them in a single query, while the replies feed maps them to ids — avoiding the
   * extra round-trip an id-only helper would force on `getThreadContinuations`. The
   * caller must already have verified `root` is a self-thread root
   * (`root.threadId === String(root._id)`).
   */
  private getSelfThreadContinuations(
    root: Pick<PostRecord, 'id' | 'oxyUserId' | 'threadId'>,
  ): Promise<PostRecord[]> {
    if (!root.threadId || !root.oxyUserId) return Promise.resolve([]);
    return findPostRecords(
      and(
        eq(postsTable.threadId, root.threadId),
        eq(postsTable.oxyUserId, root.oxyUserId),
        // `is not null`, never `<> null`: SQL's `<>` against NULL evaluates to
        // NULL and matches nothing — so the literal translation would return an empty
        // spine and silently collapse every self-thread into a bare root.
        isNotNull(postsTable.parentPostId),
        eq(postsTable.visibility, 'public'),
        eq(postsTable.status, 'published'),
      ),
      { orderBy: chronoOrderBy('asc'), limit: MAX_THREAD_CONTINUATION_DEPTH },
    );
  }

  async getRepliesFeed(req: AuthRequest, res: Response) {
    try {
      // Only reachable through `GET /feed/replies/:parentId`, so the parent id is
      // always present on the path.
      const parentId = String(req.params.parentId);

      const currentUserId = req.user?.id;
      const limit = validateAndNormalizeLimit(req.query.limit, FEED_CONSTANTS.DEFAULT_LIMIT);
      const sort = queryString(req.query.sort);
      const cursor = queryString(req.query.cursor);

      // Detect whether the parent is a self-thread ROOT. A self-thread root anchors
      // its own id as `threadId` (see createThread); for such a post the replies feed
      // must surface external replies to ANY node of the OP's continuation spine
      // (root … cN) — Bluesky behavior — not just the root's direct children.
      //
      // The parent (through the record cache every detail read shares), the
      // viewer's relations and their exclusion list are independent reads, so
      // they run together; the relations are then threaded into hydration so it
      // does not resolve them a second time.
      const requestOxyClient = createScopedOxyClient(req);
      const [parent, parentReadable, viewerRelations, blockedAndMutedIds, pinnedReplyId] =
        await Promise.all([
          getOrLoadPostRecord(parentId, () => loadPostRecord(parentId)),
          canRequestReadPost(req, parentId),
          resolveViewerPrivacyAndGraph(currentUserId, requestOxyClient),
          this.getBlockedAndMutedUserIds(currentUserId, requestOxyClient),
          loadPinnedReplyId(parentId),
        ]);
      // The replies under a post are only public when the post is: a parent the
      // viewer may not read (or that does not exist) has no replies to list.
      if (!parent || !parentReadable) {
        return res.status(404).json({ message: 'Post not found' });
      }
      const isSelfThreadRoot = parent.threadId === parent.id;

      // The OP's own continuations are rendered as the connected spine on the client,
      // so they must NOT also appear as replies. Each continuation hangs off another
      // spine node (c1.parentPostId === root, c2.parentPostId === c1, …) and would
      // otherwise match the expanded parent filter, so exclude them by id. The root
      // has no parentPostId and can never appear as a reply.
      const continuationIds = isSelfThreadRoot
        ? (await this.getSelfThreadContinuations(parent)).map((c) => c.id)
        : [];

      const conditions: SQL[] = [
        continuationIds.length > 0
          ? inArray(postsTable.parentPostId, [parentId, ...continuationIds])
          : eq(postsTable.parentPostId, parentId),
        threadReplyVisibilitySql(currentUserId, viewerRelations?.viewerGraph.followingIds),
        eq(postsTable.status, 'published'),
      ];
      if (continuationIds.length > 0) {
        conditions.push(notInArray(postsTable.id, continuationIds));
      }
      // The pinned reply leads the first page and is left out of every page after, whatever
      // the sort, so it is never shown twice.
      if (pinnedReplyId) conditions.push(ne(postsTable.id, pinnedReplyId));

      // `best` ranks by engagement and pages on `(score, id)`, which is a COMPLETE
      // keyset because `id` is unique — ties in score get an arbitrary but stable
      // order and no row is skipped or repeated. `newest`/`oldest` page on the
      // chronological keyset in their OWN direction. What none of them does any
      // more is bound on `_id` alone behind a `createdAt` sort: harmless while an
      // id encoded its own creation time, silently skipping and repeating rows
      // once ids are uuid v7.
      let orderBy: SQL[];
      if (sort === 'best') {
        const cursorScore = ScoreCursor.parse(cursor);
        orderBy = [desc(REPLY_ENGAGEMENT_SCORE), desc(postsTable.id)];
        if (cursorScore && Number.isFinite(cursorScore.score)) {
          // The bound is CAST rather than compared bare: a parameter beside an
          // expression of unknown type is declared `text` by Postgres, and
          // `double precision < text` has no operator.
          const bound = sql`cast(${cursorScore.score} as double precision)`;
          conditions.push(
            sql`(${REPLY_ENGAGEMENT_SCORE} < ${bound} or (${REPLY_ENGAGEMENT_SCORE} = ${bound} and ${postsTable.id} < ${cursorScore.id}))`,
          );
        }
      } else {
        const direction = sort === 'oldest' ? 'asc' : 'desc';
        orderBy = chronoOrderBy(direction);
        const keyset = await chronoCursorSql(cursor, direction);
        if (keyset) conditions.push(keyset);
      }

      const readPage = () => findPostRecords(and(...conditions), { orderBy, limit: limit + 1 });
      // An imported post's replies at its origin (`connectors/remoteRepliesImport.ts`): the first
      // page starts copying them and never waits; a signed-in reader who reached the end of those
      // held here waits for the next ones (a signed-out cursor never gets this far). A crawler's read
      // asks the origin nothing.
      const crawler = profileViewerOf(req).crawler;
      let page: PostRecord[];
      let origin: OriginRepliesNotice | undefined;
      [page, origin] = await Promise.all([
        readPage(),
        cursor === undefined && !crawler
          ? originRepliesForFirstPage(parent, currentUserId)
          : undefined,
      ]);
      if (cursor !== undefined && currentUserId && !crawler && page.length <= limit) {
        origin = await importNextOriginReplies(parent, currentUserId);
        if (origin) page = await readPage();
      }

      const hasMore = page.length > limit;
      const slicedPosts = hasMore ? page.slice(0, limit) : page;
      // The pinned reply, read under the same visibility as the page and only on the first
      // page. It is still a direct reply: a pin outlives nothing but the reply itself.
      const pinnedRecords =
        pinnedReplyId && cursor === undefined
          ? await findPostRecords(
              and(
                eq(postsTable.id, pinnedReplyId),
                eq(postsTable.parentPostId, parentId),
                threadReplyVisibilitySql(currentUserId, viewerRelations?.viewerGraph.followingIds),
                eq(postsTable.status, 'published'),
              ),
              { orderBy: chronoOrderBy(), limit: 1 },
            )
          : [];
      const filteredPosts = this.filterBlockedAndMutedPosts(
        [...pinnedRecords, ...slicedPosts],
        blockedAndMutedIds,
      );

      // A bounded, one-level preview for the tree view. Page/cursor ownership
      // stays with the top-level replies, so expanding a branch cannot skip or
      // duplicate the next page. The children are read from the raw page so the
      // parents and their children hydrate in ONE pass; a child is kept below
      // only when its parent survived hydration (only descend from parents the
      // viewer can read).
      const children =
        queryString(req.query.includeNestedReplies) === '1' && filteredPosts.length > 0
          ? this.filterBlockedAndMutedPosts(
              await findPostRecords(
                and(
                  inArray(
                    postsTable.parentPostId,
                    filteredPosts.map((post) => post.id),
                  ),
                  threadReplyVisibilitySql(
                    currentUserId,
                    viewerRelations?.viewerGraph.followingIds,
                  ),
                  eq(postsTable.status, 'published'),
                ),
                { orderBy, limit: Math.min(limit * 2, 60) },
              ),
              blockedAndMutedIds,
            )
          : [];

      // Hydrate replies at maxDepth 1 so quoted/embedded context (e.g. a reply
      // that is also a quote, or a boosted reply) renders, matching peer
      // endpoints. transformPostsWithProfiles is pinned to maxDepth 0 for feed
      // performance, so hydrate directly here.
      const hydrated = (
        await postHydrationService.hydratePosts([...filteredPosts, ...children], {
          ...hydrationOptionsFor(req, requestOxyClient),
          maxDepth: 1,
          includeLinkMetadata: true,
          viewerPrivacy: viewerRelations?.viewerPrivacy,
          viewerGraph: viewerRelations?.viewerGraph,
        })
      ).filter((post) => post?.id && post.user?.id);
      const childParent = new Map(children.map((child) => [child.id, child.parentPostId]));
      const topLevel = hydrated.filter((post) => !childParent.has(post.id));
      // Pinned first, whatever the sort.
      const items: ReplyFeedItem[] = [
        ...topLevel.filter((post) => post.id === pinnedReplyId),
        ...topLevel.filter((post) => post.id !== pinnedReplyId),
      ];
      const shownParentIds = new Set(items.map((post) => post.id));
      items.push(...hydrated.filter((post) => shownParentIds.has(childParent.get(post.id) ?? '')));
      const hearted = await loadCreatorHearts(items.map((post) => post.id));
      for (const item of items) {
        if (item.id === pinnedReplyId) item.pinned = true;
        if (hearted.has(item.id)) item.creatorHeart = true;
      }
      // Replies by a negative-Ethos author are marked for the app to fold under "show more".
      // Marks nothing while Oxy's scoring is off or unreachable (`services/ethos/folding`).
      await markEthosFolded(items, currentUserId);
      // A signed-in reader goes on past the replies held here while the origin lists more of them,
      // or while the next of them are still being copied (the same cursor asks again).
      const originMore =
        currentUserId !== undefined &&
        (origin?.more === true || (cursor !== undefined && origin?.origin?.status === 'importing'));
      const more = hasMore || originMore;
      const anchor = more ? slicedPosts[slicedPosts.length - 1] : undefined;
      const nextCursor = anchor
        ? sort === 'best'
          ? ScoreCursor.build(replyEngagementScore(anchor), anchor.id)
          : encodeChronoCursor(anchor.createdAt, anchor.id)
        : more
          ? cursor
          : undefined;

      return res.json({
        items,
        hasMore: nextCursor !== undefined,
        nextCursor,
        ...(origin?.origin ? { origin: origin.origin } : {}),
      });
    } catch (error) {
      if (respondWithApiError(res, error)) return;
      logger.error('[getRepliesFeed] Error:', error);
      return res.status(500).json({ message: 'Error fetching replies' });
    }
  }

  /**
   * The posts that quote a given post — the destination behind the "N quotes"
   * count on the post-detail screen. Quotes are POSTS, not actors, so this
   * returns a feed page (same `{items, hasMore, nextCursor}` contract as the
   * replies feed) rather than the user list that backs likes/boosts.
   *
   * Ordered and paged on the SAME two keys — `(created_at DESC, id DESC)` — which
   * is what the old `_id`-only keyset was really reaching for. It ordered by
   * insertion because a `createdAt` sort behind an `_id` cursor skips backfilled
   * rows at every page boundary, and that mismatch is the defect, not the
   * `createdAt` axis. With the id no longer encoding its own creation time
   * (ObjectId hex for pre-cutover rows, uuid v7 after), insertion order is not
   * even recoverable from the key any more, so the two-key keyset is the only
   * form that is both chronological and complete.
   */
  async getQuotesFeed(req: AuthRequest, res: Response) {
    try {
      const postId = String(req.params.postId);
      const currentUserId = req.user?.id;
      const limit = validateAndNormalizeLimit(req.query.limit, FEED_CONSTANTS.DEFAULT_LIMIT);
      const cursor = queryString(req.query.cursor);
      const requestOxyClient = createScopedOxyClient(req);

      // This is a public route, but the relationship it exposes is only public
      // when the quoted post itself is viewable — and an unreadable post answers
      // exactly as a missing one.
      if (!(await canRequestReadPost(req, postId))) {
        return res.status(404).json({ message: 'Post not found' });
      }

      const conditions: SQL[] = [
        eq(postsTable.quoteOf, postId),
        eq(postsTable.visibility, 'public'),
        eq(postsTable.status, 'published'),
        // One quote, not one per network the quoter cross-posted it to. The MTN
        // `quotes` source already reads it this way; the REPLIES feed above
        // deliberately does not, because `#990` requires source-specific reply
        // trees to stay source-specific.
        notCollapsedCrosspostSql(),
      ];
      const keyset = await chronoCursorSql(cursor);
      if (keyset) conditions.push(keyset);

      const page = await findPostRecords(and(...conditions), {
        orderBy: chronoOrderBy(),
        limit: limit + 1,
      });

      const hasMore = page.length > limit;
      const slicedPosts = hasMore ? page.slice(0, limit) : page;

      let filteredPosts = slicedPosts;
      if (currentUserId) {
        const blockedAndMutedIds = await this.getBlockedAndMutedUserIds(
          currentUserId,
          requestOxyClient,
        );
        filteredPosts = this.filterBlockedAndMutedPosts(slicedPosts, blockedAndMutedIds);
      }

      // maxDepth 1: every row here quotes the post being viewed, so without the
      // nested original each one renders as a bare comment with no context.
      const hydrated = await postHydrationService.hydratePosts(filteredPosts, {
        ...hydrationOptionsFor(req, requestOxyClient),
        maxDepth: 1,
        publicReferencesOnly: true,
        includeLinkMetadata: true,
      });
      // Not gated per viewer: the reader opened this post and asked for its
      // quotes, as its replies, and the app covers what is warned. The quote
      // count on the post then matches the list.
      const items = hydrated.filter((post) => post?.id && post.user?.id);
      const anchor = hasMore ? slicedPosts[slicedPosts.length - 1] : undefined;
      const nextCursor = anchor ? encodeChronoCursor(anchor.createdAt, anchor.id) : undefined;

      return res.json({ items, hasMore, nextCursor });
    } catch (error) {
      logger.error('[getQuotesFeed] Error:', error);
      return res.status(500).json({ message: 'Error fetching quotes' });
    }
  }

  /**
   * Get the author's self-thread continuation spine for a root post.
   *
   * A self-thread root authored from the composer stamps `threadId === <its own
   * id>` on the root and chains each continuation by the same author via
   * `parentPostId` (root → c1 → c2 …), all sharing that `threadId`. The feed
   * groups this into a single slice (see {@link ThreadSlicingService}), but the
   * generic replies endpoint only returns DIRECT children of one parent, so the
   * post-detail screen could not reconstruct the descending OP chain. This
   * endpoint returns that chain — the same single-author, linear spine the feed
   * slicer uses — ordered chronologically (root-first continuation order).
   *
   * Returns `{ items: [] }` for anything that is not a self-thread root (a plain
   * post, a reply, a mid-thread continuation, a boost, or a non-public root), so
   * the client can call it unconditionally and leave non-thread posts unchanged.
   */
  async getThreadContinuations(req: AuthRequest, res: Response) {
    try {
      const rootId = String(req.params.rootId ?? '');
      if (!rootId) {
        return res.json({ items: [] });
      }

      // The spine only applies to a public, published root post whose `threadId`
      // points at itself — the canonical self-thread root signature. A mid-thread
      // continuation has `threadId === <root id> !== <its own id>`, so this guard
      // correctly yields an empty spine when the focused post is not the root.
      const root = await loadPostRecord(rootId);

      if (
        !root ||
        root.visibility !== PostVisibility.PUBLIC ||
        root.status !== 'published' ||
        !root.oxyUserId ||
        !root.threadId ||
        root.threadId !== root.id
      ) {
        return res.json({ items: [] });
      }

      // Single source of truth for the spine query (shared with getRepliesFeed,
      // which expands a root into this same spine to surface external replies to
      // any node). Identical match shape to ThreadSlicingService.fetchThreadChildren.
      const continuations = await this.getSelfThreadContinuations(root);

      if (continuations.length === 0) {
        return res.json({ items: [] });
      }

      // Hydrate at maxDepth 1 (mirrors getRepliesFeed) so quoted/embedded context
      // on a continuation renders.
      const hydrated = await postHydrationService.hydratePosts(continuations, {
        ...hydrationOptionsFor(req),
        maxDepth: 1,
        includeLinkMetadata: true,
      });
      const items = hydrated.filter((post) => post?.id && post.user?.id);

      return res.json({ items });
    } catch (error) {
      logger.error('[getThreadContinuations] Error:', error);
      return res.status(500).json({ message: 'Error fetching thread continuations' });
    }
  }

  /**
   * Get a single feed item by ID with full transformation and user interactions
   */
  async getFeedItemById(req: AuthRequest, res: Response) {
    try {
      const id = String(req.params.id ?? '');
      const currentUserId = req.user?.id;

      if (!id) {
        return res.status(400).json({ error: 'Post ID is required' });
      }

      const oxyClient = createScopedOxyClient(req);
      // Independent of the post itself, so it runs concurrently with the load
      // below rather than after it — see `resolveViewerPrivacyAndGraph`.
      const [post, viewerContext] = await Promise.all([
        getOrLoadPostRecord(id, () => loadPostRecord(id)),
        resolveViewerPrivacyAndGraph(currentUserId, oxyClient),
      ]);
      if (!post) {
        return res.status(404).json({ error: 'Post not found' });
      }

      // This is the post-detail read (`/p/:id`), the one surface that renders the
      // quote count, so it is the one that pays for counting it.
      const [transformed] = await this.transformPostsWithProfiles(
        [post],
        currentUserId,
        oxyClient,
        {
          safetyRequester: safetyRequesterFor(req),
          catalogReader: catalogReader(req),
          requestLanguages: requestLanguageCandidates(req),
          includeQuoteCounts: true,
          originTotalsPriority: true,
          operatedAccountReader: callerOxyUser(req),
          viewerPrivacy: viewerContext?.viewerPrivacy,
          viewerGraph: viewerContext?.viewerGraph,
          rethrow: true,
        },
      );

      // Hydration drops a post this viewer may not read — a draft, a private or
      // followers-only post, a hidden author. That is a 404, exactly as if the
      // post did not exist: answering `res.json(undefined)` sent an EMPTY 200,
      // which told a caller "this exists" while showing nothing, and an
      // automation took a draft for published on the strength of it.
      if (!transformed) {
        return res.status(404).json({ error: 'Post not found' });
      }

      if (post.federation && !profileViewerOf(req).crawler) {
        atprotoConnector.repairVideoOnView(post);
      }

      return res.json(transformed);
    } catch (error) {
      if (respondWithApiError(res, error)) return;
      logger.error('Error fetching feed item', error);
      res.status(500).json({ error: 'Failed to fetch feed item' });
    }
  }

  /**
   * Get pinned post for a user
   */
  async getPinnedPost(req: AuthRequest, res: Response) {
    try {
      const userId = req.params.userId as string;
      const currentUserId = req.user?.id;

      if (!userId) {
        return res.status(400).json({ error: 'User ID is required' });
      }

      // Check privacy
      const userSettings = await loadUserSettings(userId);
      const profileVisibility =
        userSettings?.privacy?.profileVisibility || ProfileVisibility.PUBLIC;
      const isOwnProfile = currentUserId === userId;

      if (!isOwnProfile && requiresAccessCheck(profileVisibility)) {
        if (!currentUserId) {
          return res.json({ item: null });
        }
        const hasAccess = await checkFollowAccess(currentUserId, userId);
        if (!hasAccess) {
          return res.json({ item: null });
        }
      }

      const shown = await pinnedPostFor(userId, {
        viewerId: currentUserId,
        hydration: hydrationOptionsFor(req),
      });
      return res.json({ item: shown ?? null });
    } catch (error) {
      logger.error('Error fetching pinned post', error);
      res.status(500).json({ error: 'Failed to fetch pinned post' });
    }
  }
}

export const feedController = new FeedController();
export default feedController;
