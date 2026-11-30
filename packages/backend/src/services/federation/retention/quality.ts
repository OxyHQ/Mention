/**
 * WHETHER A POST PASSES THE QUALITY MINIMUM, which decides which deadline it
 * gets. Asked only of the posts the short deadline could delete, once each, as
 * they pass it: the archive is never re-judged.
 *
 * A post is BELOW the minimum only when the quality judge
 * (`services/quality/judge.ts`) rejects it now, on evidence read for it, by the
 * rules that reading supports (a broken body, hashtag stuffing, a recycled image
 * from an image farm), and no judge has stored a `keep` for it
 * (`post_quality`). Everything else passes and takes the longer deadline,
 * including every case where quality cannot be told: an account whose history is
 * too short, or past the run's budget of histories.
 *
 * `post_quality` alone cannot answer: it holds only rejected posts that happened
 * to be screened, so a missing row says nothing either way.
 */

import { MtnConfig, PostType } from '@mention/shared-types';
import { findVouchedPostIds } from '../../../db/quality/postQualityRepository';
import { withStatementTimeout } from '../../../utils/withStatementTimeout';
import type { AuthorImageHistory } from '../../quality/imageHistory';
import { judgePost } from '../../quality/judge';
import { isShortCaptionImage, type PostShape } from '../../quality/postShape';
import { readImageHistories } from '../../quality/store/accountHistory';
import { findStoredHistories } from '../../quality/store/accountNoteStore';
import { loadShellShapes } from '../../quality/store/postShapes';
import type { PostFacts } from './facts';
import { RETENTION_LIMITS } from './limits';

/** The posts among these that are below the minimum. */
export type QualityReader = (posts: readonly PostFacts[]) => Promise<Set<string>>;

/** One run's reader: an account's history is read once. Rejects when a read fails. */
export function createQualityReader(
  maxHistoryReads: number = RETENTION_LIMITS.maxHistoryReads,
): QualityReader {
  const histories = new Map<string, AuthorImageHistory>();

  const remember = async (authorIds: readonly string[]): Promise<void> => {
    const unread = [...new Set(authorIds)]
      .filter((id) => !histories.has(id))
      .slice(0, Math.max(0, maxHistoryReads - histories.size));
    if (unread.length === 0) return;
    const noted = await findStoredHistories(unread);
    const rest = unread.filter((id) => !noted.has(id));
    const read = await readImageHistories(rest, RETENTION_LIMITS.statementTimeoutMs);
    for (const [id, history] of [...noted, ...read]) histories.set(id, history);
  };

  return async (posts) => {
    const below = new Set<string>();
    if (posts.length === 0 || !MtnConfig.feed.recommendationQuality.enabled) return below;
    const vouched = await withStatementTimeout(RETENTION_LIMITS.statementTimeoutMs, (tx) =>
      findVouchedPostIds(
        posts.map((post) => post.id),
        tx,
      ),
    );
    const judged = posts.filter((post) => !vouched.has(post.id));
    const shapes = await loadShellShapes(
      judged.map((post) => ({
        id: post.id,
        title: post.title ?? undefined,
        structured: post.structured,
        video: post.type === PostType.VIDEO,
      })),
    );

    // The account matters only for a short-captioned image nothing else rejects.
    const pictures: Array<{ id: string; authorId: string; shape: PostShape }> = [];
    for (const post of judged) {
      const shape = shapes.get(post.id);
      if (!shape) continue;
      if (judgePost(shape).verdict === 'junk') below.add(post.id);
      else if (post.ownerId && isShortCaptionImage(shape)) {
        pictures.push({ id: post.id, authorId: post.ownerId, shape });
      }
    }
    await remember(pictures.map((picture) => picture.authorId));
    for (const { id, authorId, shape } of pictures) {
      const imageHistory = histories.get(authorId);
      if (judgePost(shape, { imageHistory }).verdict === 'junk') below.add(id);
    }
    return below;
  };
}
