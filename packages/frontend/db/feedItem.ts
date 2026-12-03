import type { HydratedPost, HydratedPostSummary } from '@mention/shared-types';
import type { FeedItem } from './schema';
import type { PromotionPost } from '@/types/boost';

type TransformOptions = {
  nestingDepth?: number;
};

/** Retain a boosted quote and its original, without caching an unbounded graph. */
const MAX_RELATED_POST_DEPTH = 2;

/**
 * Add the small set of local rendering/cache fields to the canonical hydrated
 * post contract.
 *
 * This is deliberately not a wire-format normalizer. Every active post endpoint
 * returns HydratedPost/HydratedPostSummary, so accepting `_id`, flat identity
 * fields, top-level viewer flags, or legacy stats here would hide a backend
 * contract regression and could retain another viewer's state.
 */
/**
 * Every key this converter deliberately handles.
 *
 * The list below is not documentation — it is a build gate. `toFeedItem` carries
 * fields one at a time on purpose (a spread would let a legacy cached shape's
 * aliases back in, which `canonicalFeedItem.test.ts` pins), and that shape has a
 * failure mode with no natural detector: every optional field on the DTO can be
 * omitted from the returned literal WITHOUT a type error, and `PostItem` reads
 * `storePost ?? post`, so the cached copy wins and the field is missing on every
 * feed surface while the API response still carries it.
 *
 * It has bitten twice — `replyContext` once, then `lane` and `channel` together,
 * the second time rendering channel posts as "Unknown user" in production.
 *
 * So: add a field to `HydratedPost` and this stops compiling until it is named
 * here AND carried below. That is the whole point; do not widen it to `string`.
 *
 * Removing one is the same class of change and needs the same care: a key that
 * stops being persisted has to move `SCHEMA_VERSION` with it, or every client
 * keeps answering from disk with a payload that still carries it.
 */
type HandledPostKey =
  | 'id'
  | 'content'
  | 'attachments'
  | 'documents'
  | 'documentsPending'
  | 'user'
  | 'authors'
  | 'authorship'
  | 'engagement'
  | 'viewerState'
  | 'permissions'
  | 'metadata'
  | 'lane'
  | 'community'
  | 'crosspost'
  | 'importedFrom'
  | 'parentPostId'
  | 'replyContext'
  | 'communityNote'
  | 'originalPost'
  | 'quotedPost'
  | 'quotedPostUnavailable'
  | 'quotedPostUrls'
  // `boost` is the deprecated duplicate of `repost` the server still emits for older clients; it is not carried.
  | 'boost'
  | 'repost'
  | 'promotionBalance'
  | 'paidPromotion'
  | 'context';

type UnhandledPostKey = Exclude<keyof HydratedPost, HandledPostKey>;

// Fails to compile naming the offending key when `HydratedPost` grows a field
// that `toFeedItem` does not carry.
const _allPostKeysHandled: [UnhandledPostKey] extends [never] ? true : UnhandledPostKey = true;
void _allPostKeysHandled;

export function toFeedItem(
  post: PromotionPost | HydratedPostSummary,
  options: TransformOptions = {},
): FeedItem {
  const hydrated: PromotionPost = post;
  const mediaIds = post.attachments.media?.map((item) => item.id) ?? [];
  const nestingDepth = options.nestingDepth ?? 0;
  const canIncludeRelated = nestingDepth < MAX_RELATED_POST_DEPTH;

  const originalPost =
    canIncludeRelated && hydrated.originalPost
      ? toFeedItem(hydrated.originalPost, { nestingDepth: nestingDepth + 1 })
      : null;
  const quotedPost =
    canIncludeRelated && hydrated.quotedPost
      ? toFeedItem(hydrated.quotedPost, { nestingDepth: nestingDepth + 1 })
      : null;
  const repost = hydrated.repost
    ? {
        ...hydrated.repost,
        originalPost:
          canIncludeRelated && hydrated.repost.originalPost
            ? toFeedItem(hydrated.repost.originalPost, { nestingDepth: nestingDepth + 1 })
            : null,
      }
    : null;

  return {
    id: post.id,
    content: post.content,
    attachments: post.attachments,
    documents: post.documents,
    // Carried so a post restored from disk still knows its cards were not all in
    // yet, and asks for them again (`stores/pendingDocuments`) instead of
    // treating the empty `documents` of its first read as final.
    documentsPending: post.documentsPending,
    user: post.user,
    authors: post.authors,
    authorship: post.authorship,
    engagement: post.engagement,
    viewerState: post.viewerState,
    permissions: post.permissions,
    metadata: post.metadata,
    parentPostId: post.parentPostId,
    // Carried through explicitly, like every other field here. Drop it and a post
    // that came off this converter renders as a top-level post while the same
    // post rendered straight from the API shows "Replying to @…" — the local
    // cache would be the only surface silently missing its reply context.
    replyContext: post.replyContext,
    communityNote: post.communityNote,
    // Same rule, and the stakes are higher than the reply context above.
    // `PostItem` reads `storePost ?? post`, so the cached copy WINS — a field
    // dropped here is missing on every feed surface while the raw API response
    // still carries it, and it is optional on `HydratedPost`, so the omission
    // type-checks cleanly and no test that ignores it can see it.
    lane: post.lane,
    // Carried so a collapsed cross-post keeps naming both networks when the row
    // is served from the offline cache.
    //
    // ADDING a key moves `SCHEMA_VERSION` too, and it is worth saying why, because
    // the intuition runs the other way: a stale row merely LACKS `crosspost`, so
    // it looks harmless. It is not — `PostItem` reads `storePost ?? post`, so the
    // cached copy WINS over the response the API just sent. A row written before
    // this key existed would therefore go on suppressing the provenance row for
    // as long as it lives in the cache, while the API response beside it carries
    // one. That is the same failure this converter's own docblock records as
    // having bitten twice.
    crosspost: post.crosspost,
    // Import provenance (where an imported post first appeared). Not rendered
    // today, but part of the DTO, so the cache carries it for the same reason
    // as `crosspost` above, with the same `SCHEMA_VERSION` bump (v12).
    importedFrom: post.importedFrom,
    // The community a federated post was written in — its "in !community" row,
    // with the same `SCHEMA_VERSION` bump (v15) as every key before it.
    community: post.community,
    originalPost,
    quotedPost,
    quotedPostUnavailable: hydrated.quotedPostUnavailable,
    quotedPostUrls: hydrated.quotedPostUrls,
    repost,
    ...(hydrated.promotionBalance ? { promotionBalance: hydrated.promotionBalance } : {}),
    // Who paid for a boosted post; a fresh read without it clears it, like the amount.
    ...(hydrated.paidPromotion ? { paidPromotion: hydrated.paidPromotion } : {}),
    context: hydrated.context,
    date: post.metadata.createdAt,
    mediaIds,
    allMediaIds: mediaIds,
  };
}
