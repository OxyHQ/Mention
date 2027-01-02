import { clipsDestination } from './clipsDestination';

// Post identifiers are local, including imported posts. Never splice a remote
// URI, repeated parameter or encoded separator into a post API path.
export function isSharedPostId(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);
}

export function legacyVideoDestination(postId: unknown, mediaIndex: unknown) {
  if (!isSharedPostId(postId)) return '/clips';
  if (mediaIndex === undefined) return clipsDestination([postId]);
  return typeof mediaIndex === 'string' ? clipsDestination([postId, mediaIndex]) : '/clips';
}

export function composePostDestination(
  intent: 'replyToPostId' | 'quotePostId' | 'editPostId',
  postId: unknown,
) {
  // Only the path names the intent. Never inherit text, files, a draft token
  // or an unrelated edit from the link's query into the authenticated composer.
  if (!isSharedPostId(postId)) return '/';
  return { pathname: '/compose', params: { [intent]: postId } } as const;
}
