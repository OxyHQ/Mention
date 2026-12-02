import {
  type RenderedPostSafetyShape,
  type SensitiveViewer,
  showsSensitivePost,
} from '../../../mtn/feed/feedSafety';
import { loadShowSensitiveContent } from './viewerSafety';

/**
 * The per-viewer sensitive gate for a hydrated timeline: the posts of `posts`
 * this viewer may be served. Everything for a viewer who opted in; otherwise
 * every post {@link showsSensitivePost} refuses is left out.
 *
 * The stored preference is read only when a page holds something to withhold, so
 * an ordinary page costs no query. A page can come back short, or empty, while
 * its cursor still continues: the caller keeps the cursor of the rows it read.
 */
export async function withholdSensitivePosts<T extends RenderedPostSafetyShape>(
  posts: readonly T[],
  viewer: SensitiveViewer,
): Promise<T[]> {
  const gated = new Set(posts.filter((post) => showsSensitivePost(post, viewer)));
  if (gated.size === 0 || (await loadShowSensitiveContent(viewer.viewerId))) return [...posts];
  return posts.filter((post) => !gated.has(post));
}
