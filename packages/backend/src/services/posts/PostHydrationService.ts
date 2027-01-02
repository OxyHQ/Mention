/**
 * The one authority for post DTOs. This file is the orchestration only: it walks
 * the request through `postHydration/` in order (reference graph, viewer context,
 * batched maps, access decisions, DTO assembly). Controllers never hand-build a
 * post; they call `hydratePosts` or `hydrateSlices`.
 *
 * Module map, `services/posts/postHydration/`:
 * - `types.ts`: the hydration input and context shapes.
 * - `graph.ts`: walking boosts, quotes and reply parents, and deciding what the viewer may read in that graph.
 * - `viewerContext.ts`: who is asking: blocks, follows, privacy, languages, operated accounts.
 * - `readability.ts`: the access predicates for one post.
 * - `authorMaps.ts`, `contentMaps.ts`, `threadMaps.ts`: the batched lookups, one query per kind per request.
 * - `userSummaries.ts`: resolving authors through Oxy, with its cache and failure budget.
 * - `dto.ts`, `mentions.ts`: turning a raw post and those maps into the served DTO.
 */
import { hydratePostMedia, prefetchPostMediaAccess } from './hydratePostMedia';
import { refreshViewedOriginTotals } from '../../connectors/originEngagement/refresh';
import { loadShownOrigins } from '../engagement/shownEngagement';
import type { SafetyDecision } from '@oxy.so/contracts';
import { loadPostSafetyDecisions } from './access/postSafetyAccess';
import { UNRATED_MATERIAL_ITEM } from '../moderation/contentAccessBatcher';
import { recordHydrationRevisions } from './hydrationRevisions';
import { loadPostSafetyAssessments } from '../../db/posts/postSafetyRepository';
import type {
  FeedPostSlice,
  FeedSliceItem,
  HydratedPost,
  HydratedPostSummary,
  PostDocumentsResponse,
  PostUser,
} from '@mention/shared-types';
import { getDb, type DatabaseOrTransaction } from '../../db/postgres';
import { completeShellRecords, loadPostRecords } from '../../db/posts/postRepository';
import type { PostRecord } from '../../db/posts/postRecord';
import type { CommunityNoteSummary } from '@mention/shared-types';
import { loadShownNotes } from '../moderation/communityNotes/CommunityNotesService';
import { assignThreadState } from './ThreadSlicingService';
import { normalizeAuthorship } from '../../utils/postAuthorship';
import type { HydrationOptions, RawPost } from './postHydration/types';
import {
  collectPostsWithDepth,
  decideGraphAccess,
  externalParentIds,
  extractReferenceIds,
  loadReplyParents,
  MAX_REQUIRED_REFERENCE_DEPTH,
  resolveId,
  storedMediaIds,
} from './postHydration/graph';
import {
  buildViewerContext,
  buildViewerRelations,
  loadGraphPrivacy,
  populateViewerInteractions,
  resolveGeoRestrictedPosts,
  resolveReadableCatalogFilms,
} from './postHydration/viewerContext';
import {
  buildClarityDocumentMap,
  buildCrosspostMap,
  buildImportMap,
  buildLaneMap,
  buildPollMap,
  buildQuoteCountMap,
  buildResolvedVariantMap,
  type ClarityDocumentMap,
} from './postHydration/contentMaps';
import {
  buildReplierAvatarsFromUserMap,
  buildReplyParentAuthorMap,
  loadRecentReplierProjection,
} from './postHydration/threadMaps';
import {
  buildAuthorPrivacyMap,
  buildOrphanFederatedAuthorMap,
  buildSigningChannelIds,
  buildUserMap,
  collectDisclosedWriterIds,
} from './postHydration/authorMaps';
import { attachNestedContext, buildPostSummary } from './postHydration/dto';
import { discloseBoosts } from '../monetization/promotion/disclosure';
import {
  canViewerReadPost,
  isGeoRestrictedFor,
  viewerIsRecipient,
  viewerOwnsPost,
} from './postHydration/readability';
import { resolveMentionText } from './postHydration/mentions';

// The public import path keeps working: these used to be declared in this file.
export type { HydrationOptions } from './postHydration/types';
export {
  degradedActorSummary,
  isFallbackUserSummary,
  OXY_USER_ABSENT_TTL_MS,
  OXY_USER_FAILURE_TTL_MS,
  OXY_USER_FALLBACK_CONCURRENCY,
  OXY_USER_RESOLUTION_DEADLINE_MS,
  resetOxyUserFailureMemory,
  resolveOrphanFederatedAuthors,
  resolveUserSummaries,
} from './postHydration/userSummaries';

/**
 * Whether a post may carry a video, from its own row: a `video` post, or a video among its shared
 * media or any rendition's. Only these are asked for the viewer's resume position, so a page of
 * text posts costs no watch-history read.
 */
function carriesVideo(post: RawPost): boolean {
  if (post.type === 'video') return true;
  const content = post.content;
  if (content?.media?.some((media) => media?.type === 'video')) return true;
  return (content?.variants ?? []).some((variant) =>
    variant?.media?.some((media) => media?.type === 'video'),
  );
}

/**
 * Whether this hydration may carry the viewer's watch progress: only their own session (a
 * verified bearer). An MCP connection, a capability ticket or a service acting for them is
 * granted posts, not the reader's private history, so it gets none.
 */
function readsOwnWatchProgress(options: HydrationOptions): boolean {
  const requester = options.safetyRequester;
  return Boolean(
    options.viewerId && requester && 'accessToken' in requester && requester.accessToken,
  );
}

/** A community-note read {@link startCommunityNotes} began, and the posts it asked about. */
interface StartedCommunityNotes {
  asked: ReadonlySet<string>;
  notes: Promise<Map<string, CommunityNoteSummary>>;
}

/**
 * Start reading the community notes of a page's admitted top-level posts, so the
 * read runs beside the rest of the hydration. Nothing when the caller did not
 * ask for notes. Never rejects (`loadShownNotes` is fail-open per batch).
 */
function startCommunityNotes(
  postIds: readonly string[],
  options: HydrationOptions,
): StartedCommunityNotes | undefined {
  if (options.includeCommunityNotes === false || postIds.length === 0) return undefined;
  const notes = loadShownNotes(postIds);
  notes.catch(() => undefined);
  return { asked: new Set(postIds), notes };
}

/**
 * The notes of exactly these posts: from the read already started where it asked
 * about them, and read now for any it did not (so the answer is the one
 * `loadShownNotes(postIds)` gives).
 */
async function communityNotesFor(
  postIds: readonly string[],
  started: StartedCommunityNotes | undefined,
): Promise<Map<string, CommunityNoteSummary>> {
  if (!started) return loadShownNotes(postIds);
  const unasked = postIds.filter((id) => !started.asked.has(id));
  const [early, late] = await Promise.all([
    started.notes,
    unasked.length
      ? loadShownNotes(unasked)
      : Promise.resolve(new Map<string, CommunityNoteSummary>()),
  ]);
  const notes = new Map<string, CommunityNoteSummary>();
  for (const id of postIds) {
    const note = early.get(id) ?? late.get(id);
    if (note) notes.set(id, note);
  }
  return notes;
}

export class PostHydrationService {
  // The card refresh must use the exact same access decisions as a full
  // hydration. Stop before any rendering, media or engagement lookups.
  private async readableGraph(rawPosts: object[], options: HydrationOptions) {
    if (!Array.isArray(rawPosts) || rawPosts.length === 0) {
      return null;
    }

    const maxDepth = Math.max(0, options.maxDepth ?? 1);
    const normalizedPosts = rawPosts.map(
      (p): RawPost =>
        typeof (p as { toObject?: () => RawPost }).toObject === 'function'
          ? (p as { toObject: () => RawPost }).toObject()
          : (p as RawPost),
    );
    // The page's own reply parents are known from the rows in hand, so their
    // read starts NOW, beside the viewer context and the reference walk, instead
    // of after both. It is a read, never a disclosure: what a parent may reveal
    // is decided below, under the same ACL as every other post in the graph.
    const pageIds = new Set(normalizedPosts.filter(Boolean).map((post) => resolveId(post)));
    const earlyParentIds = externalParentIds(normalizedPosts.filter(Boolean), pageIds);
    const earlyParents = earlyParentIds.length
      ? loadReplyParents(earlyParentIds)
      : Promise.resolve<RawPost[]>([]);
    // Awaited below; until then a rejection must not surface as unhandled.
    earlyParents.catch(() => undefined);
    const contextRead = buildViewerRelations(options.viewerId, options);
    // Anonymous viewers have no block list. Their reference reads can overlap
    // language reads. Author visibility is checked on the complete graph below.
    const blockedIds = options.viewerId ? (await contextRead).blockedIds : new Set<string>();

    const initialPosts = normalizedPosts.filter((post) => {
      if (!post) return false;
      const authorId = post.oxyUserId ? String(post.oxyUserId) : undefined;
      if (authorId) return !blockedIds.has(authorId);
      // A FEDERATED post whose Oxy author link is missing (a legacy "orphan",
      // ingested before the federated-actor → Oxy-user link was enforced) is
      // NOT a data error — it still renders in a degraded form (see
      // buildPostSummary) so the post itself, and any boost/quote referencing
      // it, is not blank. A native post with no author IS a data error → drop.
      return Boolean(post.federation?.activityId);
    });

    const [viewerContext, graph] = await Promise.all([
      contextRead,
      collectPostsWithDepth(
        initialPosts,
        maxDepth,
        blockedIds,
        options.publicReferencesOnly === true,
      ),
    ]);
    if (initialPosts.length === 0) return null;

    const postIds = Array.from(graph.keys());
    const collectedPosts = Array.from(graph.values());
    if (options.viewerId && !options.safetyRequester)
      throw new Error('Authenticated hydration requires an explicit safety requester');
    const parentIds = externalParentIds(
      collectedPosts.map(({ post }) => post),
      graph,
    );
    // Only the parents of posts the reference walk added are still unread; the
    // page's own were started above. Those and the safety evidence for the whole
    // graph (parents included) are independent reads, so neither waits for the
    // other.
    const earlyParentIdSet = new Set(earlyParentIds);
    const lateParentIds = parentIds.filter((id) => !earlyParentIdSet.has(id));
    const wantedParentIds = new Set(parentIds);
    const parents = Promise.all([
      earlyParents,
      lateParentIds.length ? loadReplyParents(lateParentIds) : Promise.resolve<RawPost[]>([]),
    ]);
    // Author privacy and safety assessments are independent. Wait for the
    // parents only on the branch that needs to know who wrote them.
    const [access, assessments] = await Promise.all([
      parents.then(async ([early, late]) => {
        const preloadedReplyParents = [...early, ...late].filter((post) =>
          wantedParentIds.has(resolveId(post)),
        );
        const policyPosts = [
          ...Array.from(graph, ([id, { post }]) => ({ ...post, id })),
          ...preloadedReplyParents.map((post) => ({ ...post, id: resolveId(post) })),
        ];
        const privacy = await loadGraphPrivacy(policyPosts, options.viewerId);
        return { preloadedReplyParents, policyPosts, privacy };
      }),
      loadPostSafetyAssessments([...graph.keys(), ...parentIds]),
    ]);
    const { policyPosts, preloadedReplyParents, privacy } = access;
    Object.assign(viewerContext, privacy);
    const managementIds = new Set(options.manageOwnPostIds ?? []);
    const safetyRequester = options.safetyRequester ?? { accessToken: null };
    const safetyDecisions = await decideGraphAccess(policyPosts, viewerContext, options, {
      assessments,
      operationFor: (id) =>
        managementIds.has(id) && graph.get(id)?.depth === 0 ? 'manage_own' : 'read',
    });
    // Nothing eligible means nothing is shown; there was no question to ask.
    if (!safetyDecisions) return null;
    const postsForHydration = collectedPosts.filter(
      ({ post }) => safetyDecisions.get(resolveId(post) ?? '')?.allowed === true,
    );

    if (!postsForHydration.length) return null;
    const allowUnratedAttachments =
      safetyDecisions.get(UNRATED_MATERIAL_ITEM.resourceId)?.allowed === true;
    return {
      postsForHydration,
      viewerContext,
      allowUnratedAttachments,
      safetyDecisions,
      preloadedReplyParents,
      collectedPosts,
      postIds,
      safetyRequester,
      maxDepth,
    };
  }

  async hydrateDocuments(
    rawPosts: object[],
    options: HydrationOptions,
  ): Promise<PostDocumentsResponse> {
    const graph = await this.readableGraph(rawPosts, { ...options, maxDepth: 0 });
    if (!graph) return { posts: {} };
    const { postsForHydration, viewerContext, allowUnratedAttachments } = graph;
    const roots = postsForHydration.filter(({ depth }) => depth === 0);
    // Keep admitted quotes for matching their addresses, but request cards
    // only for the roots that were actually visible.
    const cards = allowUnratedAttachments
      ? await buildClarityDocumentMap(
          postsForHydration,
          buildResolvedVariantMap(roots, viewerContext),
          'visibleRoots',
        )
      : undefined;
    return {
      posts: Object.fromEntries(
        roots.map(({ post }) => {
          const id = resolveId(post);
          return [
            id,
            {
              documents: cards?.documents.get(id) ?? [],
              ...(cards?.pending.has(id) ? { documentsPending: true } : {}),
            },
          ];
        }),
      ),
    };
  }

  async hydratePosts(rawPosts: object[], options: HydrationOptions = {}): Promise<HydratedPost[]> {
    const graph = await this.readableGraph(rawPosts, options);
    if (!graph) return [];
    const {
      postsForHydration,
      viewerContext,
      allowUnratedAttachments,
      safetyDecisions,
      preloadedReplyParents,
      collectedPosts,
      postIds,
      safetyRequester,
      maxDepth,
    } = graph;
    // The imported ones among them have their origin's totals re-read behind this
    // response, within fleet-wide budgets. Queued only: no I/O here.
    refreshViewedOriginTotals(
      postsForHydration.map(({ post }) => ({ ...post, id: resolveId(post) })),
      { priority: options.originTotalsPriority === true },
    );
    // The community notes of the page's own admitted posts are asked for NOW,
    // beside the hydration reads below, instead of after the whole hydration:
    // the CrowdSource round trip used to be the last serial step of every page.
    // They are still attached only to the posts that survive (`attachCommunityNotes`).
    const notesRead = allowUnratedAttachments
      ? startCommunityNotes(
          postsForHydration.filter(({ depth }) => depth === 0).map(({ post }) => resolveId(post)),
          options,
        )
      : undefined;
    // What this hydration rendered from, for a caller caching the result (see
    // `hydrationRevisions`). The parents are included: whom a reply answers is
    // read from them.
    recordHydrationRevisions(
      [...collectedPosts.map(({ post }) => post), ...preloadedReplyParents].map((post) => ({
        id: resolveId(post),
        record: post,
      })),
      allowUnratedAttachments,
    );

    // Resolve each post's localized rendition for THIS viewer, once. Everything
    // downstream — the body, the media (with its localized alt), the article, and
    // the link previews extracted from the text — reads the resolved rendition, so
    // a reader never sees one language's text beside another language's images.
    const resolvedMap = buildResolvedVariantMap(postsForHydration, viewerContext);
    // The viewer's file ACL depends only on which files these (already admitted)
    // posts can render, so Oxy is asked now, beside the hydration reads below,
    // rather than after every summary has been built.
    const mediaAccess = prefetchPostMediaAccess(
      postsForHydration.flatMap(({ post }) => storedMediaIds(post)),
      safetyRequester,
    );

    // Run independent hydration steps in parallel to minimize waterfall latency.
    // Dependency chain: loadRecentReplierProjection → buildUserMap → buildReplierAvatarsFromUserMap
    // Everything else is independent and can run concurrently.
    const [
      ,
      {
        userMap,
        recentReplierMap,
        replyParentAuthorIdByPostId,
        selfContinuationPostIds,
        signingChannelIds,
      },
      pollMap,
      authorPrivacyMap,
      linkPreviewMap,
      orphanAuthorMap,
      quoteCountMap,
      laneMap,
      crosspostMap,
      importMap,
      originMap,
    ] = await Promise.all([
      populateViewerInteractions(
        postIds,
        viewerContext,
        readsOwnWatchProgress(options)
          ? postsForHydration
              .filter(({ post }) => carriesVideo(post))
              .map(({ post }) => resolveId(post))
          : [],
      ),
      (async () => {
        // The reply-parent lookup runs BESIDE the replier projection, not after
        // it: both only need the collected graph, and both feed the SAME user
        // batch below. So resolving "whom does each reply answer" adds no Oxy
        // round trip and no latency of its own — the parent authors are merged
        // into the one `buildUserMap` call the rest of hydration already makes.
        // The channel-disclosure lookup joins them for the same reason: it is
        // one indexed settings query over the graph, it feeds the SAME user
        // batch, and its answer is what decides whether a channel's WRITER is
        // resolved at all. An undisclosed writer is never even looked up.
        const [replierAggResult, replyParents, signingIds] = await Promise.all([
          loadRecentReplierProjection(postIds),
          buildReplyParentAuthorMap(postsForHydration, preloadedReplyParents, safetyDecisions),
          buildSigningChannelIds(postsForHydration),
        ]);
        const extraUserIds = new Set(replierAggResult.allReplierIds);
        for (const parentAuthorId of replyParents.parentAuthorIds) {
          extraUserIds.add(parentAuthorId);
        }
        for (const writerId of collectDisclosedWriterIds(postsForHydration, signingIds)) {
          extraUserIds.add(writerId);
        }
        // The community a post was written in is an account like its author, so
        // it rides the same batch rather than a lookup of its own.
        for (const { post } of postsForHydration) {
          if (post.communityOxyUserId) extraUserIds.add(post.communityOxyUserId);
        }
        const uMap = await buildUserMap(postsForHydration, extraUserIds, {
          tipEligibility: options.tipEligibility !== false,
          // The tips hint rides the settings read the hydration already made (`loadGraphPrivacy`).
          ...(viewerContext._tipKnownAuthorIds && viewerContext._tipDecliningAuthorIds
            ? {
                tipKnown: {
                  known: viewerContext._tipKnownAuthorIds,
                  declining: viewerContext._tipDecliningAuthorIds,
                },
              }
            : {}),
        });
        const rMap = buildReplierAvatarsFromUserMap(replierAggResult.perPostRepliers, uMap);
        return {
          userMap: uMap,
          recentReplierMap: rMap,
          replyParentAuthorIdByPostId: replyParents.parentAuthorIdByPostId,
          selfContinuationPostIds: replyParents.selfContinuationPostIds,
          signingChannelIds: signingIds,
        };
      })(),
      buildPollMap(postsForHydration, viewerContext.viewerId),
      buildAuthorPrivacyMap(postsForHydration, viewerContext),
      allowUnratedAttachments && options.includeLinkMetadata !== false
        ? buildClarityDocumentMap(
            postsForHydration,
            resolvedMap,
            options.includeLinkMetadata === 'feed' ? 'feed' : 'background',
          )
        : Promise.resolve<ClarityDocumentMap>({ documents: new Map(), pending: new Set() }),
      buildOrphanFederatedAuthorMap(postsForHydration),
      // `undefined` (not an empty Map) when the caller did not ask, so a post
      // with zero quotes is still reported as 0 rather than as "not counted".
      options.includeQuoteCounts === true
        ? buildQuoteCountMap(postIds)
        : Promise.resolve(undefined),
      buildLaneMap(postsForHydration),
      // Cross-post provenance for the whole page in ONE query — an `in (...)`
      // over the batch, so twenty posts cost what one does.
      //
      // Skipped entirely when the batch holds no federated post. A cross-post
      // cluster needs two federated variants on a reviewed pair of networks, so
      // a page of native posts cannot contain one, and an all-native feed — the
      // overwhelmingly common case — pays nothing at all rather than one
      // statement for a field it can never have. The test is over rows already
      // in memory, so the saving is free.
      buildCrosspostMap(postsForHydration, postIds),
      // Import provenance ("Originally posted on Mastodon") for the whole page in
      // ONE primary-key `in (...)` — see `buildImportMap`.
      buildImportMap(postsForHydration),
      // What the imported posts of the page have on their own networks, in one
      // primary-key `in (...)`; no read for a native page or while not shown.
      loadShownOrigins(
        postsForHydration.flatMap(({ post }) =>
          post.federation?.activityId ? [resolveId(post)] : [],
        ),
      ),
    ]);
    const mentionCache: Map<string, PostUser> = new Map(userMap);

    const summaryMap = new Map<string, HydratedPostSummary>();

    const summaries = await Promise.all(
      postsForHydration.map(({ post }) =>
        buildPostSummary({
          post,
          viewerContext,
          pollMap,
          userMap,
          mentionCache,
          linkPreviewMap,
          authorPrivacyMap,
          recentReplierMap,
          orphanAuthorMap,
          resolvedMap,
          quoteCountMap,
          replyParentAuthorIdByPostId,
          selfContinuationPostIds,
          laneMap,
          crosspostMap,
          importMap,
          signingChannelIds,
          originMap,
        }),
      ),
    );
    const built = summaries.filter((summary): summary is HydratedPostSummary => summary !== null);
    await Promise.all([
      hydratePostMedia(built, safetyRequester, mediaAccess),
      discloseBoosts(built),
    ]);
    for (const summary of summaries) {
      if (summary) {
        if (!allowUnratedAttachments) {
          // A reviewed post does not review its mutable byline images, lane
          // title, fetched cards, or other independently authored attachments.
          summary.user = { ...summary.user, avatar: undefined };
          summary.authors = summary.authors.map((author) => ({ ...author, avatar: undefined }));
          summary.engagement.recentReplierAvatars = [];
          if (summary.replyContext?.parentAuthor)
            summary.replyContext = {
              ...summary.replyContext,
              parentAuthor: { ...summary.replyContext.parentAuthor, avatar: undefined },
            };
          if (summary.community) summary.community = { ...summary.community, avatar: undefined };
          delete summary.lane;
          delete summary.documents;
          delete summary.documentsPending;
        }
        summaryMap.set(summary.id, summary);
      }
    }

    // Every post row actually fetched into the graph (initial posts + collected
    // references). Used by `attachNestedContext` to tell a GENUINELY-MISSING boost
    // original (never fetched → not here) from one dropped by an ACL check.
    const collectedPostIds = new Set(postIds);
    const hydratedResults: HydratedPost[] = [];
    const recordsById = new Map(postsForHydration.map(({ post }) => [resolveId(post), post]));
    // Build a bounded tree from the already-authorized graph. Nested quotes
    // must retain their context when the selected post is a boost of a quote.
    // Never mutate shared summaries: two selected roots can reference each other.
    const withContext = (
      id: string,
      remaining: number,
      ancestors: Set<string>,
    ): HydratedPost | null => {
      const summary = summaryMap.get(id);
      const post = recordsById.get(id);
      if (!summary || !post) return null;
      if (remaining <= 0 || ancestors.has(id)) return summary;
      const path = new Set([...ancestors, id]);
      const nested = new Map<string, HydratedPostSummary>();
      for (const reference of extractReferenceIds(post)) {
        if (path.has(reference)) continue;
        const child = withContext(reference, remaining - 1, path);
        if (child) nested.set(reference, child);
      }
      return attachNestedContext(
        post,
        summary,
        nested,
        collectedPostIds,
        options.publicReferencesOnly === true,
        recordsById,
      );
    };

    for (const { post, depth } of postsForHydration) {
      if (depth !== 0) continue;
      const postId = resolveId(post);
      const summary = summaryMap.get(postId);
      if (!summary) continue;

      const hydrated = withContext(
        postId,
        Math.max(maxDepth, MAX_REQUIRED_REFERENCE_DEPTH),
        new Set(),
      );
      if (hydrated) {
        hydratedResults.push(hydrated);
      }
    }

    // After the ACL, not before: a note is attached to the posts this viewer
    // actually receives, so a note never travels attached to a post that did not
    // survive. The read itself started once the page's posts were admitted
    // (`notesRead`), so a post `attachNestedContext` then dropped was asked
    // about in the same batch call; it is never given a note.
    if (allowUnratedAttachments)
      await this.attachCommunityNotes(hydratedResults, options, notesRead);

    return hydratedResults;
  }

  /**
   * Current content decisions for a graph of post records, exactly as
   * {@link hydratePosts} makes them for an ANONYMOUS reader, plus the generic
   * unrated-material decision under {@link UNRATED_MATERIAL_ITEM}'s id — without
   * hydrating anything.
   *
   * For a caller that already holds a hydrated rendering of these records (the
   * anonymous feed cache) and must re-authorize it on every read. Fails closed:
   * a failed privacy read or Oxy call rejects. Returns an empty map when no
   * record is eligible, in which case nothing may be shown.
   */
  async authorizeAnonymousRecords(
    records: readonly object[],
  ): Promise<Map<string, SafetyDecision>> {
    const posts = records as RawPost[];
    if (posts.length === 0) return new Map();
    const ids = posts.map((post) => resolveId(post));
    // Anonymous only: a signed-in viewer's decisions also depend on blocks,
    // follows and operated accounts, which this does not load.
    const options: HydrationOptions = { safetyRequester: { accessToken: null } };
    const [viewerContext, assessments] = await Promise.all([
      // The access-check form: no language work, and a privacy read failure
      // rejects instead of degrading.
      buildViewerContext(posts, undefined, options, getDb()),
      loadPostSafetyAssessments(ids),
    ]);
    return (
      (await decideGraphAccess(
        posts.map((post, index) => ({ ...post, id: ids[index] })),
        viewerContext,
        options,
        { assessments, operationFor: () => 'read' },
      )) ?? new Map()
    );
  }

  /**
   * Attach each post's shown community note, when CrowdSource has one.
   *
   * Fail-open by construction: {@link loadShownNotes} answers with whatever it
   * could resolve and never rejects, so a CrowdSource outage renders the page
   * exactly as it rendered before notes existed. The note is set on the hydrated
   * post rather than on the shared summary, because one summary can also be the
   * quoted or boosted original inside another post in the same batch, and a note
   * belongs under the post being READ.
   */
  private async attachCommunityNotes(
    posts: HydratedPost[],
    options: HydrationOptions,
    started?: StartedCommunityNotes,
  ): Promise<void> {
    if (options.includeCommunityNotes === false || posts.length === 0) return;
    const notes = await communityNotesFor(
      posts.map((post) => post.id),
      started,
    );
    if (notes.size === 0) return;
    for (const post of posts) {
      const note = notes.get(post.id);
      if (note) post.communityNote = note;
    }
  }

  /**
   * Hydrate all posts across multiple slices in a single batch,
   * then reconstruct slices with hydrated data.
   * This prevents per-slice hydration overhead (N+1 at the slice level).
   */
  async hydrateSlices(
    slices: FeedPostSlice[],
    options: HydrationOptions = {},
  ): Promise<FeedPostSlice[]> {
    if (slices.length === 0) return [];

    // Collect ALL posts from ALL slices into a flat array for batch hydration
    const allRawPosts: object[] = [];
    const postIdToSlicePositions = new Map<string, Array<{ sliceIdx: number; itemIdx: number }>>();

    for (let si = 0; si < slices.length; si++) {
      for (let ii = 0; ii < slices[si].items.length; ii++) {
        const rawPost = slices[si].items[ii].post as unknown as RawPost;
        const postId =
          (rawPost?.id as string | undefined) || (rawPost?._id ? String(rawPost._id) : '') || '';
        if (!postId) continue;

        allRawPosts.push(rawPost);
        if (!postIdToSlicePositions.has(postId)) {
          postIdToSlicePositions.set(postId, []);
        }
        postIdToSlicePositions.get(postId)!.push({ sliceIdx: si, itemIdx: ii });
      }
    }

    // For You's candidate sources may hand back UNASSEMBLED shells — flat
    // columns only, `authorship`/`mentions`/`content` media/variants left at
    // their empty default (see `assembleShellRecords` in `postRepository.ts`)
    // — to avoid paying for a 9-table join on every candidate ranking then
    // discards. This is the one choke point every ranked/sliced feed's posts
    // pass through before hydration, so it is where the DEFERRED join finally
    // happens, for exactly the page that survived to here — from the `posts`
    // rows the shells already carry, so only the child tables are read. Any
    // other feed type, which never produces a shell, pays nothing extra: the
    // scan below finds nothing and `unassembled` stays empty.
    const unassembled = allRawPosts.filter(
      (post) => (post as { _unassembled?: boolean })._unassembled === true,
    ) as PostRecord[];
    if (unassembled.length > 0) {
      const assembledById = await completeShellRecords(unassembled);
      for (let i = 0; i < allRawPosts.length; i++) {
        const shell = allRawPosts[i] as { id?: string; _unassembled?: boolean };
        if (shell._unassembled !== true) continue;
        const full = assembledById.get(shell.id ?? '');
        if (full) allRawPosts[i] = full;
      }
    }

    // Hydrate all posts in one batch
    const hydratedPosts = await this.hydratePosts(allRawPosts, options);

    // Build lookup: postId → HydratedPost
    const hydratedMap = new Map<string, HydratedPost>();
    for (const hp of hydratedPosts) {
      hydratedMap.set(hp.id, hp);
    }

    // Reconstruct slices with hydrated data
    const result: FeedPostSlice[] = [];
    for (const slice of slices) {
      const hydratedItems: FeedSliceItem[] = [];
      for (const item of slice.items) {
        const itemPost = item.post as unknown as RawPost;
        const postId =
          (itemPost?.id as string | undefined) || (itemPost?._id ? String(itemPost._id) : '') || '';
        const hydrated = hydratedMap.get(postId);
        if (hydrated) {
          hydratedItems.push({
            ...item,
            post: hydrated,
          });
        }
      }

      // Only include slices that have at least one hydrated item
      if (hydratedItems.length > 0) {
        // Recalculate thread state after filtering (items may have been dropped)
        const recalculated = assignThreadState(hydratedItems);

        // Recompute slice key only if items were dropped during hydration
        const sliceKey =
          hydratedItems.length === slice.items.length
            ? slice._sliceKey
            : recalculated.map((i) => i.post.id).join('+');

        // The reason SURVIVES an ACL-dropped parent. It used to be stripped,
        // because it carried `parentAuthor` and would then have named the author
        // of a post this viewer was just denied — but the author now lives on the
        // reply's own `replyContext`, gated by the same ACL, so there is nothing
        // left here to leak. Stripping it was also losing the only thing the
        // reason still asserts: that this item is a reply, which the `hideReplies`
        // tuner filters on. A viewer hiding replies would have been served the
        // ones whose parent they could not read.
        result.push({
          ...slice,
          _sliceKey: sliceKey,
          items: recalculated,
        });
      }
    }

    return result;
  }

  /**
   * May this viewer read the post with this id?
   *
   * The same question {@link canViewerReadPost} answers, asked by a caller that
   * holds an id rather than a hydrated graph — today the `joinPost` socket
   * handler, deciding whether a client may subscribe to a post's live counters.
   *
   * It is a real read of the real gate, not a cheaper approximation: the post is
   * loaded whole, the viewer context is built by the same builder hydration
   * uses, and the verdict comes from the same predicate. A "is it public?"
   * shortcut written at the call site would be a second visibility rule, and the
   * two would drift the first time either moved.
   *
   * A blocked author fails here too, matching hydration — which drops a blocked
   * author's post while COLLECTING it, before the gate below ever sees it, so
   * asking the gate alone would let through the one case hydration never serves.
   *
   * Costs one indexed primary-key lookup plus the viewer context (the viewer's
   * blocks/restrictions/graph) — the same work one post-detail request already
   * does. Callers must therefore bound how often they can ask.
   *
   * There is NO id-shape guard. The id reaches this seam straight from a client,
   * but `posts.id` is `text`, so a string that could never name a post is a bound
   * parameter that matches no row — which is already the `false` a guard would
   * have produced. An `isValidObjectId` test here would instead answer `false`
   * for every post created since the cutover, silently refusing every live
   * subscription.
   */
  async canViewerReadPostId(
    postId: string,
    viewerId: string,
    options?: Pick<
      HydrationOptions,
      'oxyClient' | 'operatedAccountReader' | 'safetyRequester' | 'catalogReader'
    >,
    db: DatabaseOrTransaction = getDb(),
  ): Promise<boolean> {
    // Read fresh, through the caller's handle: this answer may authorize a write
    // inside that caller's transaction, so it never comes from a cache.
    const [post] = (await loadPostRecords([postId], db)) as unknown as RawPost[];
    if (!post) return false;

    if (viewerId && !options?.safetyRequester)
      throw new Error('Authenticated post access requires an explicit safety requester');
    const authorId = post.oxyUserId ?? '';
    if (!authorId && !post.federation) return false;
    const viewerContext = await buildViewerContext([post], viewerId, options, db);
    await resolveReadableCatalogFilms([post], viewerContext, options, db);
    await resolveGeoRestrictedPosts([post], viewerContext, options, db);
    // Refused like a post that is not there, to its owner too.
    if (isGeoRestrictedFor(post, viewerContext)) return false;
    const authorship = normalizeAuthorship(post.authorship);
    const resourceGrant =
      viewerOwnsPost(authorId, authorship, viewerContext) || viewerIsRecipient(post, viewerContext);
    if (
      viewerContext.blockedIds.has(authorId) ||
      (((post.status ?? 'published') !== 'published' ||
        viewerContext.restrictedIds.has(authorId)) &&
        !resourceGrant)
    )
      return false;
    const decisions = await loadPostSafetyDecisions(
      [{ ...post, id: postId }],
      options?.safetyRequester ?? { accessToken: null },
      new Map([
        [
          postId,
          {
            applicationAudienceAllowed: canViewerReadPost(
              post,
              authorId,
              authorship,
              viewerContext,
            ),
            applicationResourceGrant: resourceGrant,
          },
        ],
      ]),
    );
    return decisions.get(postId)?.allowed === true;
  }

  /**
   * Render a body outside hydration (a translate response) exactly as
   * hydration renders it: `[mention:<id>]` placeholders for the post's own
   * declared mentions become `[@Label](handle)`.
   */
  async renderMentionPlaceholders(text: string, mentions: readonly string[]): Promise<string> {
    return resolveMentionText(text, mentions, new Map());
  }
}

export const postHydrationService = new PostHydrationService();
