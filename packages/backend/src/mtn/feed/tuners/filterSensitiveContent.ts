import type { FeedPostSlice } from '@mention/shared-types';
import type { TunerContext } from '../FeedTuner';
import { showsSensitivePost } from '../feedSafety';
import { dropSliceItems } from '../sliceItems';

/**
 * Filter sensitive content based on user preferences: every post of a slice, and
 * every post one of them embeds, except what is the viewer's own.
 */
export function filterSensitiveContent(
  slices: FeedPostSlice[],
  ctx: TunerContext,
): FeedPostSlice[] {
  if (!ctx.preferences.hideSensitive) return slices;
  return dropSliceItems(slices, (post) => showsSensitivePost(post, { viewerId: ctx.viewerId }));
}
