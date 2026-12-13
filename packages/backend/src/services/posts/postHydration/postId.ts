/** A raw post's id, whichever of `id` and `_id` the row carries. */
import type { RawPost } from './types';

export function resolveId(post: RawPost): string {
  if (!post) return '';
  if (typeof post.id === 'string') return post.id;
  if (post._id) return String(post._id);
  return '';
}
