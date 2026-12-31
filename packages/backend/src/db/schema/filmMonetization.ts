/**
 * The SQL the database DERIVES a film's monetization permissions with (`post_films.allows_ads`,
 * `allows_paywall`, `allows_promotion`: stored generated columns, `schema/films.ts`). One rule for
 * all three, from the columns that decide it:
 *
 *   never for a film with `non_monetized_lock`;
 *   else when its license allows commercial use (`allows_commercial`);
 *   else only when a written permission (`permission_doc_url`) names the use in `permission_scope`
 *   (`ads`, `paid` for a paywall, `promotion` for campaigns, Boost and promoted posts).
 *
 * `deriveFilmPermissions` (`services/watch/filmLicense.ts`) is the same rule in code, held equal by
 * a test and checked against the stored row by the seed, so the two cannot disagree unnoticed. The
 * migration that adds the columns writes the same text (`drizzle/0242_*.sql`).
 */

/** The written permission's scope a use needs, as `permission_scope` names it. */
export const FILM_USE_SCOPES = { ads: 'ads', paywall: 'paid', promotion: 'promotion' } as const;

const permitted = (scope: string): string =>
  `non_monetized_lock = false AND (allows_commercial OR (NULLIF(BTRIM(permission_doc_url), '') IS NOT NULL AND '${scope}' = ANY(permission_scope)))`;

export const FILM_MONETIZATION_SQL = {
  ads: permitted(FILM_USE_SCOPES.ads),
  paywall: permitted(FILM_USE_SCOPES.paywall),
  promotion: permitted(FILM_USE_SCOPES.promotion),
} as const;
