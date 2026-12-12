/**
 * The stored facets of a loaded rendition (`post_content_variants.body_facets`), kept BESIDE the variant object rather
 * than on it.
 *
 * A `PostContentVariant` travels everywhere a post does: the edit source the composer reloads, the federation
 * builders, the caches, the API's `content.variants`. Facets are a server-side read cache of the body, so putting them
 * on the object would leak them into every one of those (and back in with an edit). Keyed weakly by the very object
 * `assembleVariants` built, they reach exactly one reader, hydration (through `resolveVariant`), and vanish with the
 * object; a variant that went through a cache or a copy simply has none, and its body is scanned as before.
 */
import type { PostContentVariant } from '@mention/shared-types';
import type { StoredTextFacet } from '@mention/shared-types/textEntities';

const stored = new WeakMap<PostContentVariant, StoredTextFacet[]>();

/** Remember the facets stored with a variant the repository just loaded. */
export function rememberVariantFacets(
  variant: PostContentVariant,
  facets: StoredTextFacet[] | null | undefined,
): void {
  if (facets) stored.set(variant, facets);
}

/** The facets stored with this exact variant object, when it was loaded with them. */
export function storedVariantFacets(variant: PostContentVariant): StoredTextFacet[] | undefined {
  return stored.get(variant);
}
