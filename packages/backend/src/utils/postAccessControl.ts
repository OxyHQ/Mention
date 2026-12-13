import { PostVisibility } from '@mention/shared-types';
import { canRequestReadPost } from '../services/posts/access/postReadAccess';
import type { RequestSafetyContext } from './safetyRequester';

export type ShareTargetPost = {
  status?: string;
  visibility?: string;
  quotesDisabled?: boolean;
};

export type ShareValidationResult = { ok: true } | { ok: false; status: number; message: string };

export type ShareValidationOptions = {
  action: 'repost' | 'quote';
  /**
   * The target is a catalog film this request may read (`canRequestReadPost`): a published film
   * is reposted and quoted as a public post is. Set by {@link validateShareTarget} only.
   */
  readableCatalogFilm?: boolean;
};

/**
 * Enforce post-level access before creating a public wrapper around another post.
 *
 * Boosts and quotes are currently always created as public posts. Therefore the
 * target must itself be published and public; otherwise hydration could expose a
 * private, followers-only, draft, or scheduled post through the public wrapper.
 */
export function validatePublicShareTarget(
  targetPost: ShareTargetPost | null | undefined,
  options: ShareValidationOptions,
): ShareValidationResult {
  if (!targetPost) {
    return { ok: false, status: 404, message: 'Post not found' };
  }

  if ((targetPost.status ?? 'published') !== 'published') {
    return { ok: false, status: 403, message: `You cannot ${options.action} this post` };
  }

  const visibility = targetPost.visibility ?? PostVisibility.PUBLIC;
  if (
    visibility !== PostVisibility.PUBLIC &&
    !(visibility === PostVisibility.CATALOG && options.readableCatalogFilm)
  ) {
    return { ok: false, status: 403, message: `You cannot ${options.action} this post` };
  }

  if (options.action === 'quote' && targetPost.quotesDisabled) {
    return { ok: false, status: 403, message: 'Quotes are disabled for this post' };
  }

  return { ok: true };
}

/**
 * {@link validatePublicShareTarget} for a request: a catalog film, which is never public, may be
 * reposted or quoted exactly when the request may read it (published, and allowed by the
 * reader's country and age); one it may not read answers as a missing post.
 */
export async function validateShareTarget(
  req: RequestSafetyContext,
  targetPost: (ShareTargetPost & { id: string }) | null | undefined,
  options: Omit<ShareValidationOptions, 'readableCatalogFilm'>,
): Promise<ShareValidationResult> {
  if (targetPost?.visibility !== PostVisibility.CATALOG)
    return validatePublicShareTarget(targetPost, options);
  if (!(await canRequestReadPost(req, targetPost.id)))
    return { ok: false, status: 404, message: 'Post not found' };
  return validatePublicShareTarget(targetPost, { ...options, readableCatalogFilm: true });
}
