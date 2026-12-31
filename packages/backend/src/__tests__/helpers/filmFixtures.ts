import { FILM_LICENSES, type FilmLicenseId } from '../../services/watch/filmLicense';
import type { postFilms } from '../../db/schema/films';

type FilmInsert = typeof postFilms.$inferInsert;

/**
 * A film block for an existing post, written as the seed writes it from its license: the license
 * table's name, URL and permissions, then what a test states (a lock, a written permission). Never
 * writes the monetization columns: the database derives `allows_ads`, `allows_paywall` and
 * `allows_promotion` from what is written here.
 */
export function filmBlock(
  postId: string,
  slug: string,
  licenseId: FilmLicenseId,
  overrides: Partial<FilmInsert> = {},
): FilmInsert {
  const license = FILM_LICENSES[licenseId];
  return {
    postId,
    slug,
    kind: 'short',
    title: slug,
    synopsis: [{ language: 'en', text: 'A test.' }],
    year: 2026,
    runtimeMinutes: 10,
    director: 'Someone',
    videoFileId: '0193a1b2c3d47e5f8a9b0c1d2e3f4a5b',
    licenseId,
    licenseName: license.name,
    licenseUrl: license.url,
    attribution: 'Credit',
    rightsSourceUrl: 'https://example.org/film',
    rightsLicensor: 'Licensor',
    rightsLicense: license.name,
    allowsCommercial: license.allowsCommercial,
    allowsDerivatives: license.allowsDerivatives,
    shareAlike: license.shareAlike,
    requiresAttribution: license.requiresAttribution,
    catalogStatus: 'published',
    ...overrides,
  };
}
