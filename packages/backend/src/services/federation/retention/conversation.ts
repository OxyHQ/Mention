/**
 * THE CONVERSATION RULE: a post in the conversation around a kept post is kept.
 *
 * A post with replies or quotes of its own is already kept as `referenced`, so
 * what is left to ask of a candidate is what it answers: walk up from it (parent,
 * quoted post, thread root, and an unlinked parent found by its URI), then read
 * the threads of what the walk met. If anything there is kept for good, so is the
 * candidate. A conversation that cannot be read through within the bounds of
 * `./limits.ts` keeps it too.
 *
 * Everything is read by primary key or on `posts_thread_idx`,
 * `post_replies_chrono_v1`, `posts_quote_of_idx` and `posts_repost_of_idx`, each
 * bounded.
 */

import { chunk } from '@oxy.so/utils/text';
import { sql } from 'drizzle-orm';
import { isOwnDomain } from '../../../connectors/activitypub/ownDomain';
import { withStatementTimeout } from '../../../utils/withStatementTimeout';
import {
  isNative,
  loadFacts,
  type PostFacts,
  type ReferenceColumn,
  referrers,
  textArray,
} from './facts';
import { RETENTION_LIMITS } from './limits';
import type { PostKeepReason } from './policy';

const limits = RETENTION_LIMITS.conversation;

export type ConversationReason = Extract<PostKeepReason, 'conversation' | 'conversationTooLarge'>;

export interface ConversationRules {
  /** The posts among these that are kept for good, whatever their age. */
  keptForGood: (posts: readonly PostFacts[]) => Promise<Set<string>>;
}

export type ConversationReader = (
  candidates: readonly PostFacts[],
) => Promise<Map<string, ConversationReason>>;

/** Whether a URI names something on this server. */
function isOurs(uri: string): boolean {
  try {
    return isOwnDomain(new URL(uri).hostname);
  } catch {
    return false;
  }
}

/** The parents of replies that were never linked, found by the URI they named. */
async function findUnlinkedParents(uris: readonly string[]): Promise<Map<string, string>> {
  if (uris.length === 0) return new Map();
  // Scalar subqueries, so each URI is an index probe and `posts` is never joined.
  const rows = await withStatementTimeout(RETENTION_LIMITS.statementTimeoutMs, (tx) =>
    tx.execute<{ uri: string; id: string | null }>(sql`
      select u.uri, coalesce(
        (select a.id from posts a where a.federation_activity_id = u.uri),
        (select w.id from posts w where w.federation_url = u.uri limit 1)
      ) as id
      from unnest(${textArray(uris)}) as u(uri)
    `),
  );
  return new Map(rows.flatMap((row) => (row.id ? [[row.uri, row.id] as const] : [])));
}

/** Each thread's replies, one more than the bound so a longer one is seen to be. */
async function readThreads(roots: readonly string[]): Promise<Map<string, string[]>> {
  const threads = new Map<string, string[]>(roots.map((root) => [root, []]));
  if (roots.length === 0) return threads;
  const rows = await withStatementTimeout(RETENTION_LIMITS.statementTimeoutMs, (tx) =>
    tx.execute<{ root: string; id: string }>(sql`
      select t.root, m.id
      from unnest(${textArray(roots)}) as t(root)
      cross join lateral (
        ${referrers('thread_id', sql`t.root`, sql`c.id`, limits.maxThreadPosts + 1)}
      ) m
    `),
  );
  for (const row of rows) threads.get(row.root)?.push(row.id);
  return threads;
}

/**
 * The posts among `ids` that a native post replies to, quotes or reposts, or that
 * have too many referrers to tell.
 */
async function findReferredToHere(ids: readonly string[]): Promise<Set<string>> {
  const provenance = sql`c.federation_actor_uri, c.federation_activity_id`;
  const referredTo = (column: ReferenceColumn) => sql`
    (select count(*) > ${limits.maxReferrers} or coalesce(bool_or(${isNative(sql`r`)}), false)
     from (${referrers(column, sql`t.id`, provenance, limits.maxReferrers + 1)}) r)`;
  const found = new Set<string>();
  for (const slice of chunk([...ids], RETENTION_LIMITS.factsPerStatement)) {
    const rows = await withStatementTimeout(RETENTION_LIMITS.statementTimeoutMs, (tx) =>
      tx.execute<{ id: string }>(sql`
        select t.id from unnest(${textArray(slice)}) as t(id)
        where ${referredTo('parent_post_id')} or ${referredTo('quote_of')}
          or ${referredTo('repost_of')}
      `),
    );
    for (const row of rows) found.add(row.id);
  }
  return found;
}

/** One run's reader. A thread once found to hold a kept post is not read again. */
export function createConversationReader(rules: ConversationRules): ConversationReader {
  const keptThreads = new Set<string>();

  return async (candidates) => {
    /** Post id → the id of the unlinked parent it names. */
    const named = new Map<string, string>();
    /** Posts answering something of ours that is not linked. */
    const answersUs = new Set<string>();
    const linkUnlinked = async (posts: readonly PostFacts[]): Promise<void> => {
      const unlinked = posts.filter((post) => !post.parentPostId && post.inReplyTo);
      const remote = unlinked.filter((post) => {
        if (!isOurs(post.inReplyTo ?? '')) return true;
        answersUs.add(post.id);
        return false;
      });
      const found = await findUnlinkedParents([
        ...new Set(remote.flatMap((post) => post.inReplyTo ?? [])),
      ]);
      for (const post of remote) {
        const parent = found.get(post.inReplyTo ?? '');
        if (parent) named.set(post.id, parent);
      }
    };
    const above = (post: PostFacts): string[] =>
      [...new Set([post.parentPostId, post.quoteOf, post.threadId, named.get(post.id)])].filter(
        (id): id is string => Boolean(id) && id !== post.id,
      );

    await linkUnlinked(candidates);

    // Walk up, a level at a time.
    const walked = new Map<string, PostFacts>();
    const requested = new Set<string>();
    let frontier = [...new Set(candidates.flatMap(above))];
    for (let depth = 0; frontier.length > 0 && depth < limits.maxDepth; depth += 1) {
      if (requested.size + frontier.length > limits.maxAncestors) break;
      for (const id of frontier) requested.add(id);
      const level = await loadFacts(frontier);
      for (const post of level) walked.set(post.id, post);
      await linkUnlinked(level);
      frontier = [...new Set(level.flatMap(above))].filter((id) => !requested.has(id));
    }
    const unwalked = new Set(frontier);

    // The thread a post belongs to, or the one it starts.
    const threadOf = (post: PostFacts): string | undefined =>
      post.threadId ?? (above(post).length === 0 ? post.id : undefined);
    // A candidate that answers nothing has no thread: nothing is under it.
    const answering = candidates.filter((post) => above(post).length > 0 || post.threadId);
    const threadRoots = [...answering, ...walked.values()].flatMap((post) => threadOf(post) ?? []);
    const threads = await readThreads(
      [...new Set(threadRoots)].filter((root) => !keptThreads.has(root)),
    );
    const asked = new Set(candidates.map((post) => post.id));
    const replies = await loadFacts(
      [...new Set([...threads.values()].flat())].filter((id) => !walked.has(id) && !asked.has(id)),
    );

    const conversation = [...walked.values(), ...replies];
    const keptForGood = await rules.keptForGood(conversation);
    const referredToHere = await findReferredToHere(
      conversation.map((post) => post.id).filter((id) => !keptForGood.has(id)),
    );
    const holds = (id: string): boolean =>
      keptForGood.has(id) || referredToHere.has(id) || answersUs.has(id);

    for (const [root, ids] of threads) {
      if (holds(root) || ids.some(holds)) keptThreads.add(root);
    }

    const verdicts = new Map<string, ConversationReason>();
    for (const candidate of candidates) {
      const reached = new Map<string, PostFacts>();
      let tooLarge = false;
      let kept = answersUs.has(candidate.id);
      const queue = above(candidate);
      for (let next = queue.pop(); next !== undefined; next = queue.pop()) {
        if (reached.has(next)) continue;
        if (unwalked.has(next)) tooLarge = true;
        const post = walked.get(next);
        if (!post) continue;
        reached.set(next, post);
        queue.push(...above(post));
      }
      kept ||= [...reached.keys()].some(holds);
      for (const post of [candidate, ...reached.values()]) {
        const root = threadOf(post);
        if (!root) continue;
        if (keptThreads.has(root)) kept = true;
        else if ((threads.get(root)?.length ?? 0) > limits.maxThreadPosts) tooLarge = true;
      }
      if (kept) verdicts.set(candidate.id, 'conversation');
      else if (tooLarge) verdicts.set(candidate.id, 'conversationTooLarge');
    }
    return verdicts;
  };
}
