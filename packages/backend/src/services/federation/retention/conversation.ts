/**
 * THE CONVERSATION RULE: a post in the conversation around a kept post is kept.
 *
 * A post with replies or quotes of its own is already kept as `referenced`, so
 * what is left to ask of a candidate is what it answers: walk up from it (parent,
 * quoted or reposted post, thread root, and an unlinked parent found by its URI),
 * then read what is under the tops of that walk, by thread AND by parent link: a
 * removed root leaves its thread's replies joined by their parent links alone. If
 * anything there is kept for good, so is the candidate. A conversation that cannot
 * be read through within the bounds of `./limits.ts` keeps it too. What no link
 * reaches (an unlinked reply, seen from its parent) is held in advance
 * (`./holds.ts`).
 *
 * Everything is read by primary key or on `posts_thread_idx`,
 * `post_replies_chrono_v1`, `posts_quote_of_idx` and `posts_repost_of_idx`, each
 * bounded.
 */

import { chunk } from '@oxy.so/utils/text';
import { sql } from 'drizzle-orm';
import { activityPubConnector } from '../../../connectors/activitypub/ActivityPubConnector';
import { withStatementTimeout } from '../../../utils/withStatementTimeout';
import { loadFacts, type PostFacts, referredToHere, referrers, textArray } from './facts';
import { resolveParentUris } from './holds';
import { RETENTION_LIMITS } from './limits';
import type { PostKeepReason } from './policy';

const limits = RETENTION_LIMITS.conversation;

export type ConversationReason = Extract<PostKeepReason, 'conversation' | 'conversationTooLarge'>;

export interface ConversationRules {
  /** The posts among these that are kept for good, whatever their age. */
  keptForGood: (posts: readonly PostFacts[]) => Promise<Set<string>>;
}

export interface Conversations {
  /** Why each candidate a conversation keeps is kept. */
  reasons: Map<string, ConversationReason>;
  /**
   * The conversation read for each other candidate that has one: what the delete
   * asks about again.
   */
  members: Map<string, PostFacts[]>;
}

export type ConversationReader = (candidates: readonly PostFacts[]) => Promise<Conversations>;

interface Thread {
  /** What is under the root, itself excluded. */
  ids: Set<string>;
  /** There is more than was read. */
  tooLarge: boolean;
}

/** What is under each root, by thread and then by parent link, level by level. */
async function readThreads(roots: readonly string[]): Promise<Map<string, Thread>> {
  const threads = new Map<string, Thread>(
    roots.map((root) => [root, { ids: new Set<string>(), tooLarge: false }]),
  );
  /** Posts found under a root, as `[root, post]`. */
  const found = async (
    column: 'thread_id' | 'parent_post_id',
    under: ReadonlyArray<readonly [string, string]>,
  ): Promise<Array<[string, string]>> => {
    const added: Array<[string, string]> = [];
    for (const slice of chunk([...under], RETENTION_LIMITS.factsPerStatement)) {
      const rows = await withStatementTimeout(RETENTION_LIMITS.statementTimeoutMs, (tx) =>
        tx.execute<{ root: string; id: string }>(sql`
          select t.root, m.id
          from unnest(${textArray(slice.map(([root]) => root))},
            ${textArray(slice.map(([, id]) => id))}) as t(root, target)
          cross join lateral (
            ${referrers(column, sql`t.target`, sql`c.id`, limits.maxThreadPosts + 1)}
          ) m
        `),
      );
      for (const { root, id } of rows) {
        const thread = threads.get(root);
        if (!thread || id === root || thread.ids.has(id)) continue;
        thread.ids.add(id);
        added.push([root, id]);
        thread.tooLarge ||= thread.ids.size > limits.maxThreadPosts;
      }
    }
    return added;
  };

  const tops = roots.map((root) => [root, root] as const);
  let level: ReadonlyArray<readonly [string, string]> = [
    ...tops,
    ...(await found('thread_id', tops)),
  ];
  for (let depth = 0; level.length > 0; depth += 1) {
    const open = level.filter(([root]) => !threads.get(root)?.tooLarge);
    if (depth >= limits.maxDepth) {
      for (const [root] of open) {
        const thread = threads.get(root);
        if (thread) thread.tooLarge = true;
      }
      break;
    }
    level = await found('parent_post_id', open);
  }
  return threads;
}

/** The posts among `ids` a native post answers (`./facts.ts`, `referredToHere`). */
async function findReferredToHere(ids: readonly string[]): Promise<Set<string>> {
  const found = new Set<string>();
  for (const slice of chunk([...ids], RETENTION_LIMITS.factsPerStatement)) {
    const rows = await withStatementTimeout(RETENTION_LIMITS.statementTimeoutMs, (tx) =>
      tx.execute<{ id: string }>(sql`
        select t.id from unnest(${textArray(slice)}) as t(id)
        where ${referredToHere(sql`t.id`)}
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
    /** The unlinked replies among these that name a parent elsewhere. */
    const unlinkedElsewhere = (posts: readonly PostFacts[]): PostFacts[] =>
      posts.filter((post) => {
        if (post.parentPostId || !post.inReplyTo) return false;
        if (!activityPubConnector.isOwnUri(post.inReplyTo)) return true;
        answersUs.add(post.id);
        return false;
      });
    const linkUnlinked = async (posts: readonly PostFacts[]): Promise<void> => {
      const remote = unlinkedElsewhere(posts);
      const found = await resolveParentUris(remote.flatMap((post) => post.inReplyTo ?? []));
      for (const post of remote) {
        const parent = found.get(post.inReplyTo ?? '');
        if (parent) named.set(post.id, parent);
      }
    };
    const above = (post: PostFacts): string[] =>
      [
        ...new Set([
          post.parentPostId,
          post.quoteOf,
          post.repostOf,
          post.threadId,
          named.get(post.id),
        ]),
      ].filter((id): id is string => Boolean(id) && id !== post.id);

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
    const asked = new Map(candidates.map((post) => [post.id, post]));
    const replies = await loadFacts(
      [...new Set([...threads.values()].flatMap((thread) => [...thread.ids]))].filter(
        (id) => !walked.has(id) && !asked.has(id),
      ),
    );
    unlinkedElsewhere(replies);

    const conversation = [...walked.values(), ...replies];
    const keptForGood = await rules.keptForGood(conversation);
    const answeredHere = await findReferredToHere(
      conversation.map((post) => post.id).filter((id) => !keptForGood.has(id)),
    );
    const holds = (id: string): boolean =>
      keptForGood.has(id) || answeredHere.has(id) || answersUs.has(id);

    for (const [root, thread] of threads) {
      if (holds(root) || [...thread.ids].some(holds)) keptThreads.add(root);
    }

    const byId = new Map([...asked, ...conversation.map((post) => [post.id, post] as const)]);
    const reasons = new Map<string, ConversationReason>();
    const members = new Map<string, PostFacts[]>();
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
      const around = new Set(reached.keys());
      for (const post of [candidate, ...reached.values()]) {
        const root = threadOf(post);
        if (!root) continue;
        const thread = threads.get(root);
        if (keptThreads.has(root)) kept = true;
        else if (thread?.tooLarge) tooLarge = true;
        around.add(root);
        for (const id of thread?.ids ?? []) around.add(id);
      }
      around.delete(candidate.id);
      if (kept) reasons.set(candidate.id, 'conversation');
      else if (tooLarge) reasons.set(candidate.id, 'conversationTooLarge');
      else if (around.size > 0) {
        members.set(
          candidate.id,
          [...around].flatMap((id) => byId.get(id) ?? []),
        );
      }
    }
    return { reasons, members };
  };
}
