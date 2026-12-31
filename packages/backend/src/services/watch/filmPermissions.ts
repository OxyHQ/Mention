/**
 * What a catalog film's license allows, as the rest of the backend asks it (docs/film-catalog.md
 * "Licenses"): the stored permissions of a film block as the API states them, and the one guard every
 * surface that would monetize a film asks first. The rule itself is `deriveFilmPermissions`
 * (`filmLicense.ts`); the monetization columns are derived by the database from the same inputs
 * (`db/schema/filmMonetization.ts`), so this reads them rather than recomputing.
 *
 * A post that is no catalog film has no block and is not limited here: its rules are its own.
 */

import type { FilmPermissions } from '@mention/shared-types/film';
import { eq, inArray } from 'drizzle-orm';
import { type DatabaseOrTransaction, getDb } from '../../db/postgres';
import { postFilms } from '../../db/schema/films';
import {
  deriveFilmPermissions,
  FILM_LICENSES,
  filmArtworkMayBeAltered,
  type FilmLicenseId,
  type FilmUse,
} from './filmLicense';

/** The film block's columns the permissions are made of. */
export type FilmPermissionColumns = Pick<
  typeof postFilms.$inferSelect,
  | 'allowsAds'
  | 'allowsPaywall'
  | 'allowsPromotion'
  | 'allowsDerivatives'
  | 'shareAlike'
  | 'requiresAttribution'
  | 'licenseId'
  | 'licenseName'
  | 'licenseUrl'
>;

/** A film's permissions as stored: the database's derivation, with ND never loosened. */
export function filmPermissionsOf(film: FilmPermissionColumns): FilmPermissions {
  return {
    allowsAds: film.allowsAds === true,
    allowsPaywall: film.allowsPaywall === true,
    allowsPromotion: film.allowsPromotion === true,
    allowsDerivatives: filmArtworkMayBeAltered(film),
    requiresShareAlike: film.shareAlike === true,
    // Fail closed: a row that does not say owes the credit.
    requiresAttribution: film.requiresAttribution !== false,
  };
}

const USE_FIELD = {
  ads: 'allowsAds',
  paywall: 'allowsPaywall',
  promotion: 'allowsPromotion',
} as const satisfies Record<FilmUse, keyof FilmPermissions>;

/** Whether a film's permissions allow `use`. */
export function filmAllows(permissions: FilmPermissions, use: FilmUse): boolean {
  return permissions[USE_FIELD[use]];
}

/**
 * Of these posts, the ones that are catalog films whose license does not allow `use`: the posts a
 * surface must leave out of ads, paywalls, campaigns, Boost and promoted posts. Posts that are no
 * film, and films that allow it, are not in the set. One primary-key lookup, none for no ids.
 */
export async function filmPostsBarredFrom(
  use: FilmUse,
  postIds: readonly string[],
): Promise<Set<string>> {
  if (postIds.length === 0) return new Set();
  const rows = await getDb()
    .select({
      postId: postFilms.postId,
      allowsAds: postFilms.allowsAds,
      allowsPaywall: postFilms.allowsPaywall,
      allowsPromotion: postFilms.allowsPromotion,
    })
    .from(postFilms)
    .where(inArray(postFilms.postId, [...postIds]));
  const field = USE_FIELD[use];
  return new Set(rows.filter((row) => row[field] !== true).map((row) => row.postId));
}

/** Whether `postId` is a catalog film whose license does not allow `use`. */
export async function filmPostBarredFrom(use: FilmUse, postId: string): Promise<boolean> {
  return (await filmPostsBarredFrom(use, [postId])).has(postId);
}

/** A use a film's license does not allow, refused. Surfaces map it to their own refusal. */
export class FilmUseRefusedError extends Error {
  readonly code = 'film-license' as const;
  constructor(
    readonly postId: string,
    readonly use: FilmUse,
  ) {
    super(`The license of film ${postId} does not allow ${use}`);
    this.name = 'FilmUseRefusedError';
  }
}

/**
 * The guard for any surface that would show an ad on or around a film, put it behind a paywall or
 * paid access, or promote it (a campaign, Boost, a promoted post): throws {@link FilmUseRefusedError}
 * for a film whose license does not allow it, whatever the client asked. Resolves for a post that is
 * no film.
 */
export async function assertFilmMayBeUsed(postId: string, use: FilmUse): Promise<void> {
  if (await filmPostBarredFrom(use, postId)) throw new FilmUseRefusedError(postId, use);
}

/** The columns {@link filmPermissionDrift} compares: everything the permissions are derived from. */
export type FilmPermissionRow = FilmPermissionColumns &
  Pick<
    typeof postFilms.$inferSelect,
    'allowsCommercial' | 'permissionDocUrl' | 'permissionScope' | 'nonMonetizedLock'
  >;

/**
 * Where a stored film block disagrees with the rule: its permissions against
 * {@link deriveFilmPermissions} of its own inputs, and the columns its license decides against the
 * license table. Empty when it is consistent. The seed throws on any, rolling its write back, so a
 * film is never left with permissions its license does not give.
 */
export function filmPermissionDrift(row: FilmPermissionRow): string[] {
  const problems: string[] = [];
  const stored = filmPermissionsOf(row);
  const derived = deriveFilmPermissions(row);
  for (const key of Object.keys(derived) as (keyof typeof derived)[]) {
    if (stored[key] !== derived[key])
      problems.push(`${key}: stored ${stored[key]}, derived ${derived[key]}`);
  }
  const license = row.licenseId ? FILM_LICENSES[row.licenseId as FilmLicenseId] : undefined;
  if (!license) {
    problems.push(`license ${row.licenseId ?? '(none)'} is not one of the license table's`);
  } else {
    for (const key of [
      'allowsCommercial',
      'allowsDerivatives',
      'shareAlike',
      'requiresAttribution',
    ] as const) {
      if (row[key] !== license[key])
        problems.push(`${key}: stored ${row[key]}, ${license.name} says ${license[key]}`);
    }
  }
  return problems;
}

/** Reads the film block back and throws when {@link filmPermissionDrift} finds anything. */
export async function verifyStoredFilmPermissions(
  postId: string,
  db: DatabaseOrTransaction = getDb(),
): Promise<void> {
  const [row] = await db.select().from(postFilms).where(eq(postFilms.postId, postId)).limit(1);
  if (!row) throw new Error(`film ${postId}: no film block to check`);
  const problems = filmPermissionDrift(row);
  if (problems.length) {
    throw new Error(
      `${row.slug}: stored permissions drift from its license (${problems.join('; ')})`,
    );
  }
}
