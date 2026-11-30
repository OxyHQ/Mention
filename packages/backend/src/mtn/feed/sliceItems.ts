import type { FeedPostSlice, HydratedPost } from '@mention/shared-types';
import { assignThreadState } from '../../services/posts/ThreadSlicingService';

/**
 * Which item in a slice is the post the feed actually SELECTED, as opposed to
 * the context stitched around it.
 *
 * - `replyContext` slices are `[parent, reply]` (or `[reply]`) — the reply is the
 *   candidate, the parent was only prepended to give it context.
 * - Every other shape anchors on `items[0]`: a single-post slice is its own
 *   subject, and a `selfThread` is `[root, …continuations]`, all by the same
 *   author, so anchor and continuations stand or fall together anyway.
 */
function sliceSubjectIndex(slice: FeedPostSlice): number {
  return slice.reason?.type === 'replyContext' ? slice.items.length - 1 : 0;
}

/**
 * Drop the posts a viewer must not receive from a sliced page.
 *
 * - the SUBJECT post is dropped → the whole slice goes. It is the only reason
 *   the slice was in the page; serving its leftover context alone would inject a
 *   post the feed never selected, rendered as if it were a top-level item.
 * - any OTHER item is dropped → only that item goes, thread state and
 *   `_sliceKey` recomputed, `reason` retained so `hideReplies` still sees it.
 */
export function dropSliceItems(
  slices: FeedPostSlice[],
  isDropped: (post: HydratedPost) => boolean,
): FeedPostSlice[] {
  const kept: FeedPostSlice[] = [];
  for (const slice of slices) {
    const items = slice.items ?? [];
    const subject = items[sliceSubjectIndex(slice)];
    if (!subject || isDropped(subject.post)) continue;

    const survivors = items.filter((item) => !isDropped(item.post));
    if (survivors.length === items.length) {
      kept.push(slice);
      continue;
    }
    kept.push({
      ...slice,
      _sliceKey: survivors.map((item) => item.post.id).join('+'),
      items: assignThreadState(survivors),
    });
  }
  return kept;
}
