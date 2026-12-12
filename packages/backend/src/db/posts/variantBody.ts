/**
 * THE way a rendition's body is written (`post_content_variants.body`): with its facets (`body_facets`), found by the
 * shared scan at that moment, so a read can trust them and never scan. Every insert and update of a body spreads
 * these columns — the repository's create, edit and translation paths and every one-shot repair script — and
 * `variantBodyWrites.test.ts` fails on a write of `body` that does not.
 */
import { type StoredTextFacet, toStoredFacets } from '@mention/shared-types/textEntities';

export function variantBodyColumns(body: string): { body: string; bodyFacets: StoredTextFacet[] } {
  return { body, bodyFacets: toStoredFacets(body) };
}
