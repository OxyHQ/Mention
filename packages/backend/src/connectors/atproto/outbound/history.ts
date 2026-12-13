import { and, desc, eq, gte, isNull } from 'drizzle-orm';
import { findPostRecords } from '../../../db/posts/postRepository';
import type { PostRecord } from '../../../db/posts/postRecord';
import { posts } from '../../../db/schema/posts';
import { filterFederatablePosts } from '../../../services/federation/publicationPolicy';
import type { RepoOp } from './repoOps';

/**
 * What a new account publishes first (docs/bluesky-native.md#history): its
 * profile, then its recent posts — the newest {@link HISTORY_MAX_POSTS} public
 * posts of the last {@link HISTORY_MAX_DAYS} days, whichever is smaller —
 * through the same publication filters as a live post, written OLDEST FIRST on
 * the account's own queue, each with its original `createdAt`.
 *
 * A reply in the history is written only when its parent is: its write runs
 * after the parent's (oldest first, one at a time), and a reply whose parent has
 * no record by then is skipped (`postWrite.ts`).
 */

export const HISTORY_MAX_POSTS = 50;
export const HISTORY_MAX_DAYS = 30;

const MS_PER_DAY = 24 * 60 * 60 * 1000;

/** The account's history posts, oldest first. */
export async function loadHistoryPosts(
  oxyUserId: string,
  now: Date = new Date(),
): Promise<PostRecord[]> {
  const since = new Date(now.getTime() - HISTORY_MAX_DAYS * MS_PER_DAY);
  const newest = await findPostRecords(
    and(
      eq(posts.oxyUserId, oxyUserId),
      eq(posts.visibility, 'public'),
      eq(posts.status, 'published'),
      isNull(posts.repostOf),
      gte(posts.createdAt, since),
    ),
    { orderBy: [desc(posts.createdAt), desc(posts.id)], limit: HISTORY_MAX_POSTS },
  );
  return oldestFirst(await filterFederatablePosts(newest));
}

/** Posts in the order they were written. */
export function oldestFirst(records: readonly PostRecord[]): PostRecord[] {
  return [...records].sort(
    (a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id),
  );
}

/** The writes that open a new repository: the profile, then the history oldest first. */
export function initialRepositoryOps(history: readonly PostRecord[]): RepoOp[] {
  return [
    { op: 'profile' },
    ...oldestFirst(history).map((post): RepoOp => ({ op: 'post.put', postId: post.id })),
  ];
}
