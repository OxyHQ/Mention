/**
 * What makes a post one of Mention Watch's catalog films (docs/film-catalog.md).
 *
 * A catalog film is a post of the official account ({@link OFFICIAL_CATALOG_ACCOUNT}) of type
 * `film` and visibility `catalog`. Every listing filters visibility with an allowlist, so the
 * `catalog` visibility alone keeps it out of feeds, profiles, search and collections; the
 * ActivityPub paths name it explicitly as well ({@link isCatalogPost}), because a film must
 * never leave Mention whatever a later change to those paths' visibility rules does. A read of
 * an account's OWN posts, which admits every visibility, leaves the films out with
 * {@link notCatalogPostSql}: a film is the catalog's, not part of @mention's posting.
 */

import { and, eq, ne, type SQL } from 'drizzle-orm';
import { getDb } from '../../db/postgres';
import { posts } from '../../db/schema/posts';

/**
 * The account that holds the catalog's films: Mention's own, `@mention`. A constant in code,
 * not configuration: the catalog has one editor, and its films are its posts.
 */
export const OFFICIAL_CATALOG_ACCOUNT = { username: 'mention' } as const;

/** Whether a post is a catalog film: either mark is enough, so a half-written one never federates. */
export function isCatalogPost(post: { type?: string | null; visibility?: string | null }): boolean {
  return post.type === 'film' || post.visibility === 'catalog';
}

/**
 * {@link isCatalogPost}'s negation over `posts`, for the reads of an account's own posts (its
 * statistics and activity): either mark leaves the row out.
 */
export function notCatalogPostSql(): SQL {
  return and(ne(posts.type, 'film'), ne(posts.visibility, 'catalog')) as SQL;
}

/**
 * Whether the post with this id is a catalog film ({@link isCatalogPost}), for a write that lists
 * posts by id (a playlist): a published film is read and acted on as any post, but never listed.
 */
export async function isCatalogPostId(postId: string): Promise<boolean> {
  const [row] = await getDb()
    .select({ type: posts.type, visibility: posts.visibility })
    .from(posts)
    .where(eq(posts.id, postId))
    .limit(1);
  return row ? isCatalogPost(row) : false;
}
