import type {
  FeedResponse,
  HydratedPost,
  HydratedPostSummary,
  SlicedFeedResponse,
} from '@mention/shared-types';
import {
  cachedClarityDocuments,
  postPreviewableUrls,
  quotedPostUrlMatcher,
} from '../../utils/clarityDocuments';
import { showsSensitivePost } from '../../mtn/feed/feedSafety';
import { loadPostRecords } from '../../db/posts/postRepository';
import type { PostRecord } from '../../db/posts/postRecord';
import { UNRATED_MATERIAL_ITEM } from '../moderation/contentAccessBatcher';
import { hydratePostMedia } from '../posts/hydratePostMedia';
import { discloseBoosts } from '../monetization/promotion/disclosure';
import { postRevision, type HydrationRevisions } from '../posts/hydrationRevisions';
import { isFallbackUserSummary, postHydrationService } from '../posts/PostHydrationService';
import { logger } from '../../utils/logger';
import { geoRestrictedPostIds } from '../moderation/directives/postGeoRestrictions';
import type { RequestLanguages } from '../../utils/viewerLanguage';

/** A cached anonymous page and what it was hydrated from. */
export interface AnonymousFeedSnapshot<T extends FeedResponse | SlicedFeedResponse>
  extends HydrationRevisions {
  page: T;
}

const ANONYMOUS = { accessToken: null } as const;

/**
 * Serve a cached anonymous page to a new reader.
 *
 * The cache holds ranking/order and a rendering, never an authorization grant
 * or a frozen content body. Every read:
 *   1. loads the CURRENT records of every post the page renders (each post, its
 *      quoted/boosted original, and the parents its replies name);
 *   2. asks Oxy for current content decisions on them, uncached and fail-closed
 *      (a failure rejects; nothing cached is returned);
 *   3. serves the cached rendering only when every record is the revision it was
 *      rendered from, every post is still allowed and the unrated-material answer
 *      is unchanged. Otherwise the page is hydrated again from the current
 *      records, which drops what is no longer allowed and renders edits.
 *
 * Step 3's common case skips the whole hydration pipeline, which is what a
 * cache hit used to cost against Postgres.
 */
export async function revalidateAnonymousFeed<T extends FeedResponse | SlicedFeedResponse>(
  snapshot: AnonymousFeedSnapshot<T>,
  requestLanguages?: RequestLanguages,
  country?: string | null,
): Promise<T> {
  const { page } = snapshot;
  const topLevel = pageRoots(page);
  if (topLevel.length === 0) return page;
  const rendered = renderedSummaries(topLevel);
  const graphIds = [
    ...new Set(
      rendered.flatMap((summary) =>
        summary.parentPostId ? [summary.id, summary.parentPostId] : [summary.id],
      ),
    ),
  ];
  // The page is shared by every signed-out reader whatever their country, so a post a
  // `geo_restrict` directive withholds in THIS reader's country must come out of it: the page
  // is built again for them (hydration drops it). Unknown country: nothing is withheld.
  const [records, restricted] = await Promise.all([
    loadPostRecords(graphIds),
    geoRestrictedPostIds(graphIds, country),
  ]);
  const stale =
    (await whyStale(snapshot, graphIds, records)) ?? (restricted.size > 0 ? 'geo' : null);
  if (!stale) {
    // A Boost bought or spent since the page was kept changes what it must show.
    await Promise.all([
      hydratePostMedia(rendered, ANONYMOUS),
      discloseBoosts(rendered),
      snapshot.unratedMaterialAllowed && refreshPendingCards(rendered),
    ]);
    return page;
  }
  // Expected after an edit, a delete or a revocation. If it is most hits, the
  // reason says which check keeps failing (no identifiers are logged).
  logger.info('Anonymous feed cache hit re-hydrated', { reason: stale, posts: graphIds.length });
  const byId = new Map(records.map((record) => [record.id, record]));
  const uniqueIds = [...new Set(topLevel.map((post) => post.id))];
  return rehydrate(
    page,
    uniqueIds.flatMap((id) => byId.get(id) ?? []),
    requestLanguages,
    country,
  );
}

/**
 * Whether any post the page renders carries the placeholder author Oxy could not
 * resolve. Such a page describes an Oxy failure, not the feed: caching it would
 * hand every reader "Unknown user" for the whole TTL, long after Oxy recovered.
 */
export function hasUnresolvedAuthor(page: FeedResponse | SlicedFeedResponse): boolean {
  return renderedSummaries(pageRoots(page)).some((summary) => isFallbackUserSummary(summary.user));
}

/** Why the cached rendering cannot be served as is, or `null` when it can. */
async function whyStale(
  snapshot: HydrationRevisions,
  graphIds: readonly string[],
  records: readonly PostRecord[],
): Promise<
  'unrated-unknown' | 'unrecorded' | 'missing' | 'revision' | 'decision' | 'unrated' | null
> {
  if (snapshot.unratedMaterialAllowed === undefined) return 'unrated-unknown';
  const current = new Map(records.map((record) => [record.id, record]));
  for (const id of graphIds) {
    const revision = snapshot.revisions[id];
    const record = current.get(id);
    if (!revision) return 'unrecorded';
    if (!record) return 'missing';
    if (postRevision(record) !== revision) return 'revision';
  }
  const decisions = await postHydrationService.authorizeAnonymousRecords(records);
  if (!graphIds.every((id) => decisions.get(id)?.allowed === true)) return 'decision';
  const unrated = decisions.get(UNRATED_MATERIAL_ITEM.resourceId)?.allowed === true;
  return unrated === snapshot.unratedMaterialAllowed ? null : 'unrated';
}

function provisionalCard(doc: NonNullable<HydratedPostSummary['documents']>[number]): boolean {
  return (
    doc.id?.startsWith('remote-card:') === true ||
    doc.status === 'discovered' ||
    (doc.status === 'failed' &&
      doc.id?.startsWith('url:') === true &&
      !doc.description &&
      !doc.imageUrl)
  );
}

// Redis deserializes items, slices and nested originals as separate objects.
// Update each copy, preserving the selected language and any per-post card.
async function refreshPendingCards(rendered: HydratedPostSummary[]): Promise<void> {
  const pending = new Map<HydratedPostSummary, string[]>();
  const missing = new Set<string>();
  for (const post of rendered) {
    // A cached feed may outlive Clarity's refusal cooldown or the crawl
    // that a post's own federated preview filled in for.
    if (!post.documentsPending && !post.documents?.some(provisionalCard)) continue;
    const quoted = (post as HydratedPost).quotedPostUrls;
    const urls = postPreviewableUrls(
      post.content,
      post.content.text,
      quoted && quotedPostUrlMatcher(quoted),
    );
    if (!urls.length) continue;
    pending.set(post, urls);
    for (const url of urls)
      if (!post.documents?.some((doc) => doc.requestedUrl === url && !provisionalCard(doc)))
        missing.add(url);
  }
  if (!missing.size) return;
  const hits = await cachedClarityDocuments([...missing]);
  for (const [post, urls] of pending) {
    const cards = new Map(post.documents?.map((doc) => [doc.requestedUrl, doc]));
    let complete = true;
    const documents = [];
    for (const url of urls) {
      const current = cards.get(url);
      const hit = hits.get(url);
      // Never discard a post-specific preview for a guess, a missing
      // image or a cache miss. This upgrade never schedules another crawl.
      if (current?.id?.startsWith('remote-card:')) {
        if (
          hit &&
          hit !== 'absent' &&
          hit.status === 'indexed' &&
          hit.title &&
          (!current.description || hit.description || hit.imageUrl)
        ) {
          documents.push({ ...hit, requestedUrl: url });
        } else documents.push(current);
      } else if (current && !provisionalCard(current)) documents.push(current);
      else if (!hit) {
        if (current) documents.push(current);
        complete = false;
      } else if (hit !== 'absent') {
        documents.push({ ...hit, requestedUrl: url });
        if (hit.status === 'discovered') complete = false;
      }
    }
    // Preserve legacy cards whose source URL cannot be reconstructed.
    if (post.documents?.some((doc) => !doc.requestedUrl || !urls.includes(doc.requestedUrl)))
      continue;
    post.documents = documents;
    if (complete) delete post.documentsPending;
    else post.documentsPending = true;
  }
}

function pageRoots(page: FeedResponse | SlicedFeedResponse): HydratedPost[] {
  const roots = [...page.items];
  if ('slices' in page)
    for (const slice of page.slices) for (const item of slice.items) roots.push(item.post);
  return roots;
}

/** Every summary object the page renders, nested ones included. */
function renderedSummaries(posts: readonly HydratedPost[]): HydratedPostSummary[] {
  const seen = new Set<HydratedPostSummary>();
  for (const post of posts) {
    for (const summary of [
      post,
      post.quotedPost,
      post.originalPost,
      post.repost?.originalPost,
      post.boost?.originalPost,
    ])
      if (summary) seen.add(summary);
  }
  return [...seen];
}

async function rehydrate<T extends FeedResponse | SlicedFeedResponse>(
  response: T,
  records: readonly PostRecord[],
  requestLanguages?: RequestLanguages,
  country?: string | null,
): Promise<T> {
  const fresh = await postHydrationService.hydratePosts([...records], {
    safetyRequester: ANONYMOUS,
    maxDepth: 2,
    requestLanguages,
    ...(country ? { catalogReader: { country } } : {}),
  });
  // The cached page was gated for a reader who opted into nothing; what changed
  // since is gated the same way.
  const byId = new Map(
    fresh.filter((post) => !showsSensitivePost(post)).map((post) => [post.id, post]),
  );
  const items = response.items.flatMap((post) => {
    const current = byId.get(post.id);
    return current ? [current] : [];
  });
  if (!('slices' in response)) return { ...response, items, totalCount: items.length };
  const slices = response.slices.flatMap((slice) => {
    const visible = slice.items.flatMap((item) => {
      const current = byId.get(item.post.id);
      return current ? [{ ...item, post: current }] : [];
    });
    if (!visible.length) return [];
    const { reason, ...rest } = slice;
    return [
      {
        ...rest,
        items: visible,
        isIncompleteThread: slice.isIncompleteThread || visible.length !== slice.items.length,
        ...((reason?.type === 'boost' || reason?.type === 'repost') &&
        !fresh.some((post) => post.user.id === reason.actor.id)
          ? {}
          : { reason }),
      },
    ];
  });
  return { ...response, slices, items, totalCount: items.length };
}
