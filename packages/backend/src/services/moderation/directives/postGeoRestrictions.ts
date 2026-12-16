import { and, inArray, isNull, sql } from 'drizzle-orm';
import { getDb, type DatabaseOrTransaction } from '../../../db/postgres';
import { postGeoRestrictions } from '../../../db/schema/moderationDirectives';

/**
 * Which of these posts are restricted in the reader's country (`geo_restrict` directives,
 * `post_geo_restrictions`): the ones that reader must not be served, whoever they are, the
 * post's owner included.
 *
 * `country` is a PROVEN one (`readerCountry`): null (unknown, or no request behind the read)
 * asks nothing and restricts nothing, because a restriction is territorial and an unknown
 * reader is not known to be inside it. One indexed read per batch
 * (`post_geo_restrictions_active_post_idx`).
 */
export async function geoRestrictedPostIds(
  postIds: readonly string[],
  country: string | null | undefined,
  db?: DatabaseOrTransaction,
): Promise<Set<string>> {
  const ids = [...new Set(postIds.filter(Boolean))];
  // Asked before any handle is taken: a reader with no proven country costs nothing.
  if (!country || ids.length === 0) return new Set();
  const rows = await (db ?? getDb())
    .selectDistinct({ postId: postGeoRestrictions.postId })
    .from(postGeoRestrictions)
    .where(
      and(
        inArray(postGeoRestrictions.postId, ids),
        isNull(postGeoRestrictions.liftedAt),
        sql`${country.toUpperCase()} = any(${postGeoRestrictions.countries})`,
      ),
    );
  return new Set(rows.map((row) => row.postId));
}

/**
 * What a page about these posts needs to know about the territory: whether the reader's country is
 * one a post is restricted in (`hiddenHere`: the page is not shown), and whether any of them is
 * restricted anywhere (`territorial`: the page differs by country, so no shared cache may keep it,
 * the way a film shown in some countries only is `private`).
 */
export async function postGeoVerdict(
  postIds: readonly string[],
  country: string | null | undefined,
  db?: DatabaseOrTransaction,
): Promise<{ hiddenHere: boolean; territorial: boolean }> {
  const ids = [...new Set(postIds.filter(Boolean))];
  if (ids.length === 0) return { hiddenHere: false, territorial: false };
  const rows = await (db ?? getDb())
    .select({ countries: postGeoRestrictions.countries })
    .from(postGeoRestrictions)
    .where(and(inArray(postGeoRestrictions.postId, ids), isNull(postGeoRestrictions.liftedAt)));
  const here = country?.toUpperCase();
  return {
    territorial: rows.length > 0,
    hiddenHere: here !== undefined && rows.some((row) => row.countries.includes(here)),
  };
}
