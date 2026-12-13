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
 * The list is the post's direct replies, so the `comment`s are flat: an answer
 * to a reply is on that reply's own page, as its `comment`.
 *
 * When the replies cannot be read, the page says nothing about them: no count,
 * not the cached card's and not 0 ({@link pageReplyCount}).
 *
 * Which replies are eligible is the post page's own indexing rule: the rows rule
 * the sitemaps list by (`indexablePost`, in `postPageReplyRows.ts`: public and
 * published, no content warning, an author who has not opted out, a federated
 * author whose origin allows indexing) and, per reply, {@link postMayBeIndexed}
 * (not sensitive or adult, the author public and indexable). The reply count the
 * page states is the number of eligible replies, so a reply search engines may
 * not see is never claimed as one the page has; only the first
 * {@link PAGE_REPLY_LIMIT} are listed.
 */

import type { HydratedPost } from '@mention/shared-types';
import type { PostRecord } from '../../db/posts/postRecord';
import { isAdultRecord, postMayBeIndexed, searchPostOf } from './indexability';
import { type PrerenderListPost, prerenderListPost } from './prerender';
import { interactionCounter, mapReplyComment, type OgData } from './webShellRenderer';

/** The most replies a post page lists, and quotes as `comment`s. */
export const PAGE_REPLY_LIMIT = 10;

/**
 * How many of a post's first replies are read to find {@link PAGE_REPLY_LIMIT}
 * listable ones: enough that a few the rows rule cannot see (an adult account, a
 * profile Oxy does not serve) do not leave the page short, bounded so a long
 * thread never costs more than three batches of lookups.
 */
export const PAGE_REPLY_CANDIDATES = PAGE_REPLY_LIMIT * 3;

/** Reads the search policy of a reply's author (`authorSeoPolicy`, once per request). */
export type ReplyAuthorPolicy = (reply: PostRecord) => Promise<{ indexable: boolean }>;

/** A reply anyone may read: public and published. */
function isPublicReply(reply: Pick<PostRecord, 'visibility' | 'status'>): boolean {
  return reply.visibility === 'public' && reply.status === 'published';
}

/**
 * Whether a reply has words of its own to quote. A `Comment` needs a `text`, and
 * the page lists a reply by its words, so one with none (a picture alone) is not
 * a reply the page can show or count.
 */
function hasWords(reply: PostRecord): boolean {
  return searchPostOf(reply).bodies.some((text) => Boolean(text?.trim()));
}

/** The replies a page lists, and how many replies it may say it has. */
export interface ReplySelection<Reply> {
  /** At most the limit, the first that may be indexed, in thread order. */
  chosen: Reply[];
  /**
   * Every reply a search engine may see: the post's indexable replies, not capped
   * at the limit, less the ones inspected on the way that may not be quoted.
   */
  eligible: number;
  /**
   * The first error reading a reply author's policy, when one failed: that reply
   * is left out, undecided, so the list and `eligible` may fall short.
   */
  failure?: { error: unknown };
}

/**
 * Choose the replies a page lists from a post's indexable replies in thread
 * order: at most `limit`, the first that may be indexed ({@link postMayBeIndexed}),
 * still in thread order. `rows.total` is how many indexable replies there are in
 * all; the replies inspected and turned away here (not public, sensitive, no
 * words, an author who is not indexable) are taken off it, so the count is the
 * set the page draws its replies from.
 *
 * Authors are asked about a batch at a time (in parallel), so a thread whose
 * first replies all list costs one batch of lookups, not one per candidate. The
 * cheap row checks come first: a reply that is not public, or is sensitive, never
 * costs a lookup. Replies past the ones needed are not inspected.
 *
 * A lookup that fails costs only its own reply, never the ones already decided.
 * No further batch is asked after one: the source is failing, and each wait is a
 * request timeout long.
 */
export async function selectIndexableReplies<Reply extends PostRecord>(
  rows: { rows: readonly Reply[]; total: number },
  policyFor: ReplyAuthorPolicy,
  limit: number = PAGE_REPLY_LIMIT,
): Promise<ReplySelection<Reply>> {
  const candidates = rows.rows;
  const chosen: Reply[] = [];
  let turnedAway = 0;
  let failure: ReplySelection<Reply>['failure'];
  for (let at = 0; at < candidates.length && chosen.length < limit && !failure; at += limit) {
    const batch = candidates.slice(at, at + limit);
    const askable = batch.filter(
      (reply) => isPublicReply(reply) && !isAdultRecord(reply) && hasWords(reply),
    );
    const answers = await Promise.allSettled(askable.map(async (reply) => policyFor(reply)));
    const policies = new Map<Reply, { indexable: boolean }>();
    for (const [index, answer] of answers.entries()) {
      if (answer.status === 'fulfilled') policies.set(askable[index], answer.value);
      else failure ??= { error: answer.reason };
    }
    for (const reply of batch) {
      if (chosen.length >= limit) break;
      const policy = policies.get(reply);
      if (policy && postMayBeIndexed(reply, policy)) chosen.push(reply);
      else turnedAway += 1;
    }
  }
  return {
    chosen,
    eligible: Math.max(chosen.length, rows.total - turnedAway),
    ...(failure ? { failure } : {}),
  };
}

/** The same replies, as the page lists them and as its structured data does. */
export interface PageReplies {
  /** The first frame's `Replies` list. */
  list: PrerenderListPost[];
  /** The JSON-LD `comment` array: one `Comment` per listed reply, in the same order. */
  comment: Record<string, unknown>[];
  /** Replies handed over that neither can show (no author to name, nothing to say). */
  skipped: number;
}

/**
 * The likes and reposts a listed reply states: those above zero whose author
 * shows them (a hidden count is `null`). A reply count is not one of them: it
 * would count answers a search engine may not see.
 */
function replyCounts(reply: HydratedPost): PrerenderListPost['counts'] {
  const shown = (value: number | null | undefined) => (value ? value : undefined);
  return {
    likes: shown(reply.engagement?.likes),
    reposts: shown(reply.engagement?.reposts),
  };
}

/**
 * Hydrated replies as the page's list and its `comment`s. A reply with no author
 * to name, nothing to say or no date (`mapReplyComment`) is in neither, so the
 * two always agree, down to each reply's words and counts.
 */
export function pageReplies(replies: readonly HydratedPost[]): PageReplies {
  const shown: PageReplies = { list: [], comment: [], skipped: 0 };
  for (const reply of replies) {
    const listed = prerenderListPost(reply);
    const item = listed ? { ...listed, counts: replyCounts(reply) } : null;
    const comment = item ? mapReplyComment(reply, String(reply.id), item.text, item.counts) : null;
    if (!item || !comment) {
      shown.skipped += 1;
      continue;
    }
    shown.list.push(item);
    shown.comment.push(comment);
  }
  return shown;
}

/**
 * The reply count a page states, or undefined to state none. It never claims
 * replies the page cannot list, beyond a total larger than the ones listed:
 *
 * - `eligible` is `ReplySelection.eligible`, less any reply that could not be
 *   shown, never below the replies listed.
 * - `incomplete`, or a reply that could not be shown, with fewer than
 *   {@link PAGE_REPLY_LIMIT} listed: the listed ones are all the page can vouch for.
 * - Nothing listed: 0 only when the post has no eligible reply at all; a failed
 *   read (`eligible` undefined) or replies that exist but cannot be listed leave
 *   the count unsaid.
 *
 * Also unsaid when the card carries no count, which is how a count its author
 * hid is left out.
 */
export function pageReplyCount(
  og: OgData,
  eligible: number | undefined,
  replies: PageReplies,
  incomplete = false,
): number | undefined {
  if (!og.jsonLd || !('commentCount' in og.jsonLd) || typeof eligible !== 'number') {
    return undefined;
  }
  const listed = replies.comment.length;
  const short = incomplete || replies.skipped > 0;
  if (listed === 0) return !short && eligible === 0 ? 0 : undefined;
  if (short && listed < PAGE_REPLY_LIMIT) return listed;
  return Math.max(listed, eligible - replies.skipped);
}

/**
 * An indexed post's card with its replies: the `comment` array, and the one reply
 * count — `commentCount`, the `CommentAction` counter and the frame's own counts
 * row — set from the same number ({@link pageReplyCount}). The card's own count,
 * which is older and counts replies the page may not show, never survives: with no
 * number to state, all three are left out. A post nobody answered gets the count 0
 * and no `comment`; nothing is invented.
 *
 * Only for a page whose replies were read (or failed to be).
 */
export function withPageReplies(
  og: OgData,
  replies: PageReplies,
  eligible: number | undefined,
  incomplete = false,
): OgData {
  if (!og.jsonLd) return og;
  const count = pageReplyCount(og, eligible, replies, incomplete);
  const { commentCount: _cardCount, interactionStatistic, ...jsonLd } = og.jsonLd;
  const stats = (Array.isArray(interactionStatistic) ? interactionStatistic : [])
    .filter((counter) => !String(counter?.interactionType).endsWith('/CommentAction'))
    .concat(interactionCounter('CommentAction', count));
  return {
    ...og,
    jsonLd: {
      ...jsonLd,
      ...(count === undefined ? {} : { commentCount: count }),
      ...(stats.length ? { interactionStatistic: stats } : {}),
      ...(replies.comment.length ? { comment: replies.comment } : {}),
    },
    ...(og.prerender
      ? { prerender: { ...og.prerender, counts: { ...og.prerender.counts, replies: count } } }
      : {}),
  };
}
