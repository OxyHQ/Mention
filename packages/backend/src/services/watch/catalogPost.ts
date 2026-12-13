/**
 * What makes a post one of Mention Watch's catalog films (docs/film-catalog.md).
 *
 * A catalog film is a post of the official account ({@link OFFICIAL_CATALOG_ACCOUNT}) of type
 * `film` and visibility `catalog`. Every listing filters visibility with an allowlist, so the
 * `catalog` visibility alone keeps it out of feeds, profiles, search and collections; the
 * ActivityPub paths name it explicitly as well ({@link isCatalogPost}), because a film must
 * never leave Mention whatever a later change to those paths' visibility rules does.
 */

/**
 * The account that holds the catalog's films: Mention's own, `@mention`. A constant in code,
 * not configuration: the catalog has one editor, and its films are its posts.
 */
export const OFFICIAL_CATALOG_ACCOUNT = { username: 'mention' } as const;

/** Whether a post is a catalog film: either mark is enough, so a half-written one never federates. */
export function isCatalogPost(post: { type?: string | null; visibility?: string | null }): boolean {
  return post.type === 'film' || post.visibility === 'catalog';
}
