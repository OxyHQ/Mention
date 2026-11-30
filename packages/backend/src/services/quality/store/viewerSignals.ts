/**
 * "Show less like this": one reader saying it about one post, kept as a `viewer`
 * quality signal and taken back by revoking it.
 *
 * WHOSE FEEDS IT CHANGES: that reader's alone
 * (`mtn/feed/recommendation/viewerPreference.ts`). Nothing reads another
 * person's signal to decide anything: no consumer counts them, they weigh no
 * account and reach no note, so no number of people tapping it takes anything
 * away from an author for everybody else. How many stand behind one post is only
 * measured, as the evidence a shared rule would need before anybody wrote one.
 *
 * A repost says nothing of its own: the signal is about the post it carries.
 */

import { MtnConfig, PostVisibility } from '@mention/shared-types';
import { eq } from 'drizzle-orm';
import { getDb } from '../../../db/postgres';
import { loadPostRecords } from '../../../db/posts/postRepository';
import type { PostRecord } from '../../../db/posts/postRecord';
import {
  countViewerSignalsOnPost,
  recordQualitySignal,
  revokeQualitySignal,
  viewerSignalPageQuery,
} from '../../../db/quality/qualitySignalRepository';
import { posts } from '../../../db/schema/posts';
import { describeQueryError } from '../../../utils/describeQueryError';
import { encodeChronoCursor, type ChronoAnchor } from '../../../utils/chronoCursor';
import { logger } from '../../../utils/logger';
import { metrics } from '../../../utils/metrics';

/** The count of people on one post stops here: past it is one bucket. */
const MANY = 5;

export type LessLikeOutcome = 'recorded' | 'unchanged' | 'not_found' | 'own_post';

/** The post a signal is about: the original behind a repost. */
async function subjectPost(postId: string) {
  const read = async (id: string) => {
    const [row] = await getDb()
      .select({
        id: posts.id,
        author: posts.oxyUserId,
        repostOf: posts.repostOf,
        visibility: posts.visibility,
        status: posts.status,
      })
      .from(posts)
      .where(eq(posts.id, id));
    return row;
  };
  const post = await read(postId);
  return post?.repostOf ? read(post.repostOf) : post;
}

/** The caller has already checked that the reader may read `postId`. */
export async function sayLessLike(viewerId: string, postId: string): Promise<LessLikeOutcome> {
  const post = await subjectPost(postId);
  if (!post || post.status !== 'published' || post.visibility !== PostVisibility.PUBLIC) {
    return 'not_found';
  }
  if (post.author === viewerId) return 'own_post';
  const written = await recordQualitySignal({
    source: 'viewer',
    sourceRef: post.id,
    actorOxyUserId: viewerId,
    verdict: 'junk',
    reason: 'less_like_this',
    postId: post.id,
    subjectOxyUserId: post.author ?? undefined,
  });
  if (!written) return 'unchanged';
  await measure(post.id);
  return 'recorded';
}

/** Take it back. Returns whether something was standing. */
export async function takeBackLessLike(viewerId: string, postId: string): Promise<boolean> {
  const post = await subjectPost(postId);
  const taken = await revokeQualitySignal({
    source: 'viewer',
    sourceRef: post?.id ?? postId,
    actorOxyUserId: viewerId,
  });
  if (taken) metrics.incrementCounter('quality_viewer_signal_total', 1, { op: 'take_back' });
  return taken;
}

export interface LessLikePage {
  /** Newest first, with the post when it is still there and published. */
  items: Array<{ postId: string; saidAt: Date; post?: PostRecord }>;
  nextCursor?: string;
}

/**
 * What this reader said and has not taken back, so a tap can be undone long after
 * its toast is gone. Only what still shapes their feeds: older than
 * `viewerPreference.maxAgeMs` says nothing and is not listed.
 */
export async function listLessLike(
  viewerId: string,
  page: { after?: ChronoAnchor; limit: number },
): Promise<LessLikePage> {
  const rows = await viewerSignalPageQuery({
    actorOxyUserId: viewerId,
    since: new Date(Date.now() - MtnConfig.feed.qualitySignals.viewerPreference.maxAgeMs),
    after: page.after,
    limit: page.limit + 1,
  });
  const shown = rows.slice(0, page.limit);
  const records = new Map(
    (await loadPostRecords(shown.flatMap((row) => (row.postId ? [row.postId] : []))))
      .filter((record) => record.status === 'published')
      .map((record) => [record.id, record]),
  );
  const last = shown.at(-1);
  return {
    items: shown.flatMap((row) =>
      row.postId
        ? [{ postId: row.postId, saidAt: row.updatedAt, post: records.get(row.postId) }]
        : [],
    ),
    nextCursor:
      rows.length > page.limit && last ? encodeChronoCursor(last.updatedAt, last.id) : undefined,
  };
}

/** Never fails the tap it measures. */
async function measure(postId: string): Promise<void> {
  try {
    const people = await countViewerSignalsOnPost(postId, MANY);
    metrics.incrementCounter('quality_viewer_signal_total', 1, {
      op: 'say',
      people: people >= MANY ? `${MANY}+` : people > 1 ? '2-4' : '1',
    });
  } catch (error) {
    logger.warn('[Quality] viewer signals uncounted', describeQueryError(error));
  }
}
