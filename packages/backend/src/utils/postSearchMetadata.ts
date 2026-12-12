import { scanTextEntities } from '@mention/shared-types/textEntities';

/** Only links; a `#tag` or `@handle` is not one. */
const URL_ONLY = ['url'] as const;

interface TextVariantLike {
  text?: unknown;
}

/**
 * Derive the indexed link-presence flag at write time. Search reads this scalar
 * instead of scanning every localized body (`filter:links`, `routes/search.ts`).
 *
 * Called from the repository and nowhere else — `toPostInsert` on create and
 * `replacePostContent` on edit — so `posts.has_links` cannot disagree with the
 * bodies written in the same statement.
 *
 * A link is what the shared scan finds (Clarity's detector): a full URL, a
 * `www.` host or a bare domain with a real TLD (`mention.org`), never an email
 * or a handle — the same links the body draws and gets cards for. Reads the
 * RENDITIONS only, which is what the column has always meant: an article body or
 * a `content.sources` entry does not make `filter:links` match.
 */
export function postTextHasLink(variants: readonly TextVariantLike[] | null | undefined): boolean {
  return (variants ?? []).some(
    (variant) =>
      typeof variant?.text === 'string' &&
      scanTextEntities(variant.text, { kinds: URL_ONLY }).length > 0,
  );
}
