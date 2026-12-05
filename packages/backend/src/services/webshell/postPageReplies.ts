/**
 * The replies a post page shows and describes to search engines: which ones, in
 * what order, and how the page says so in its structured data.
 *
 * Google's discussion rich results want a post's `comment`s, and its structured
 * data must say what the page says. So ONE list of replies feeds both: the
 * `Replies` list of the first frame (`renderPrerenderPost`) and the JSON-LD
 * `comment` array are built from the same {@link PageReplies}, and the reply
 * count in the JSON-LD (`commentCount`, `CommentAction`) is the number the frame
 * prints. Nothing is invented: a post nobody answered has no `comment` and a
 * reply count of 0.
 *
 * Which replies are listed is the post page's own indexing rule
 * ({@link postMayBeIndexed}), applied to each reply: a reply that is not public,
 * is sensitive or adult, or is by an author who opted out of search engines
 * (or whose origin did: `discoverable` / `indexable` false) is neither listed
 * nor quoted.
 */

import type { HydratedPost } from '@mention/shared-types';
import type { PostRecord } from '../../db/posts/postRecord';
import { isAdultRecord, postMayBeIndexed } from './indexability';
import { type PrerenderListPost, prerenderListPost } from './prerender';
import { interactionCounter, mapReplyComment, type OgData } from './webShellRenderer';

/** The most replies a post page lists, and quotes as `comment`s. */
export const PAGE_REPLY_LIMIT = 10;

/**
 * How many of a post's first replies are read to find {@link PAGE_REPLY_LIMIT}
 * listable ones: enough that a few hidden replies do not leave the page short,
 * bounded so a long thread never costs more than three batches of lookups.
 */
export const PAGE_REPLY_CANDIDATES = PAGE_REPLY_LIMIT * 3;

/** Reads the search policy of a reply's author (`authorSeoPolicy`, once per request). */
export type ReplyAuthorPolicy = (reply: PostRecord) => Promise<{ indexable: boolean }>;

/** A reply anyone may read: public and published. */
function isPublicReply(reply: Pick<PostRecord, 'visibility' | 'status'>): boolean {
  return reply.visibility === 'public' && reply.status === 'published';
}

/**
 * The replies a page lists, from a post's replies in thread order: at most
 * `limit`, the first that may be indexed, still in thread order.
 *
 * Authors are asked about a batch at a time (in parallel), so a thread whose
 * first replies all list costs one batch of lookups, not one per candidate. The
 * cheap row checks come first: a reply that is not public, or is sensitive, never
 * costs a lookup.
 */
export async function selectIndexableReplies<Reply extends PostRecord>(
  candidates: readonly Reply[],
  policyFor: ReplyAuthorPolicy,
  limit: number = PAGE_REPLY_LIMIT,
): Promise<Reply[]> {
  const listable = candidates.filter((reply) => isPublicReply(reply) && !isAdultRecord(reply));
  const chosen: Reply[] = [];
  for (let at = 0; at < listable.length && chosen.length < limit; at += limit) {
    const batch = listable.slice(at, at + limit);
    const policies = await Promise.all(batch.map((reply) => policyFor(reply)));
    batch.forEach((reply, index) => {
      const policy = policies[index];
      if (chosen.length < limit && policy && postMayBeIndexed(reply, policy)) chosen.push(reply);
    });
  }
  return chosen;
}

/** The same replies, as the page lists them and as its structured data does. */
export interface PageReplies {
  /** The first frame's `Replies` list. */
  list: PrerenderListPost[];
  /** The JSON-LD `comment` array: one `Comment` per listed reply, in the same order. */
  comment: Record<string, unknown>[];
}

/**
 * Hydrated replies as the page's list and its `comment`s. A reply with no author
 * to name or nothing to say (`mapReplyComment`) is in neither, so the two always
 * agree, down to each reply's words.
 */
export function pageReplies(replies: readonly HydratedPost[]): PageReplies {
  const shown: PageReplies = { list: [], comment: [] };
  for (const reply of replies) {
    const item = prerenderListPost(reply);
    const comment = item ? mapReplyComment(reply, String(reply.id), item.text) : null;
    if (!item || !comment) continue;
    shown.list.push(item);
    shown.comment.push(comment);
  }
  return shown;
}

/**
 * The reply count a page states: the post row's count as it is now (the cached
 * card's is up to an hour old), never below the replies the page lists. Undefined
 * when the card carries no count, which is how a count its author hid is left unsaid.
 */
export function pageReplyCount(
  og: OgData,
  rowCount: number | undefined,
  listed: number,
): number | undefined {
  if (!og.jsonLd || !('commentCount' in og.jsonLd) || typeof rowCount !== 'number') {
    return undefined;
  }
  return Math.max(rowCount, listed);
}

/**
 * An indexed post's card with its replies: the `comment` array, and the one reply
 * count — `commentCount`, the `CommentAction` counter and the frame's own counts
 * row — set from the same number. A post with no replies gets the count 0 and no
 * `comment`.
 */
export function withPageReplies(
  og: OgData,
  replies: PageReplies,
  rowCount: number | undefined,
): OgData {
  if (!og.jsonLd) return og;
  const count = pageReplyCount(og, rowCount, replies.comment.length);
  const stats = (
    Array.isArray(og.jsonLd.interactionStatistic) ? og.jsonLd.interactionStatistic : []
  )
    .filter((counter) => !String(counter?.interactionType).endsWith('/CommentAction'))
    .concat(interactionCounter('CommentAction', count));
  return {
    ...og,
    jsonLd: {
      ...og.jsonLd,
      ...(count === undefined ? {} : { commentCount: count }),
      ...(stats.length ? { interactionStatistic: stats } : {}),
      ...(replies.comment.length ? { comment: replies.comment } : {}),
    },
    ...(og.prerender && count !== undefined
      ? { prerender: { ...og.prerender, counts: { ...og.prerender.counts, replies: count } } }
      : {}),
  };
}
