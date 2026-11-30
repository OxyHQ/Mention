/**
 * The ONE answer to "may this post's media be drawn uncovered?", read from the
 * hydrated DTO. Every surface that paints a post's photos, video frames or link
 * covers asks here; none reads the two fields on its own.
 *
 * A post is warned when its author or its origin flagged it sensitive, OR it
 * carries a content warning. Either alone is enough: a federated post can carry
 * a written warning without the flag.
 */
export interface WarnablePost {
  /** `isSensitive` and `spoilerText` are read off it; a cached or wire post is loosely typed. */
  metadata?: object | null;
}

/** What the reader has already opened on one post (`stores/readerStateStore`). */
export interface WarningReader {
  contentWarningOpen?: boolean;
  revealedMedia?: Record<string, boolean>;
}

function warningFields(post: WarnablePost | null | undefined) {
  return (post?.metadata ?? {}) as { isSensitive?: unknown; spoilerText?: unknown };
}

/** The author's content warning, or an empty string. */
export function postContentWarning(post: WarnablePost | null | undefined): string {
  const warning = warningFields(post).spoilerText;
  return typeof warning === 'string' ? warning.trim() : '';
}

/** Whether a card, thumbnail or preview must not show this post's media. */
export function isPostWarned(post: WarnablePost | null | undefined): boolean {
  return Boolean(warningFields(post).isSensitive) || postContentWarning(post).length > 0;
}

/**
 * Whether one media item of a warned post is still covered for this reader:
 * neither revealed itself, nor opened with the post's content warning.
 */
export function isMediaConcealed(
  post: WarnablePost | null | undefined,
  mediaKey: string,
  reader: WarningReader | undefined,
): boolean {
  if (!isPostWarned(post)) return false;
  if (reader?.revealedMedia?.[mediaKey]) return false;
  return !(reader?.contentWarningOpen && postContentWarning(post));
}
