import { describe, expect, it } from 'bun:test';
import type { postFilms } from '../../../db/schema/films';
import { definedFilmFields, filmChanges } from '../../../scripts/lib/catalogFilmChanges';
import { CATALOG_FILMS, type CatalogFilmDefinition } from '../../../services/watch/catalogFilms';
import {
  assertFilmLicensePolicy,
  FILM_LICENSES,
  type FilmLicenseId,
  filmLicenseProblems,
  PUBLISHABLE_FILM_LICENSE_IDS,
} from '../../../services/watch/filmLicense';

const film = (overrides: Record<string, unknown> = {}) => ({
  slug: 'a-film',
  licenseId: 'CC-BY-4.0' as FilmLicenseId,
  ...overrides,
});

const CC_BY_4 = { name: 'CC BY 4.0', url: 'https://creativecommons.org/licenses/by/4.0/' };

describe("Oxy's license policy for a published film", () => {
  it('allows CC BY, CC BY-SA, CC0 and public domain, which allow ads and derivatives', () => {
    expect([...PUBLISHABLE_FILM_LICENSE_IDS].sort()).toEqual(
      [
        'CC-BY-2.5',
        'CC-BY-3.0',
        'CC-BY-4.0',
        'CC-BY-SA-3.0',
        'CC-BY-SA-4.0',
        'CC0-1.0',
        'PDM',
      ].sort(),
    );
    for (const id of PUBLISHABLE_FILM_LICENSE_IDS) {
      expect(FILM_LICENSES[id].allowsCommercial, id).toBe(true);
      expect(FILM_LICENSES[id].allowsDerivatives, id).toBe(true);
    }
  });

  it('leaves out every license of the table that is NonCommercial, NoDerivatives or custom', () => {
    const allowed = new Set<string>(PUBLISHABLE_FILM_LICENSE_IDS);
    for (const [id, license] of Object.entries(FILM_LICENSES)) {
      if (allowed.has(id)) continue;
      expect(license.allowsCommercial && license.allowsDerivatives, id).toBe(false);
    }
  });

  it('refuses a published film under a NonCommercial, NoDerivatives or custom license, naming it', () => {
    for (const licenseId of [
      'CC-BY-NC-ND-3.0',
      'CC-BY-NC-SA-4.0',
      'CC-BY-ND-2.0',
      'custom',
    ] as const) {
      for (const catalogStatus of [undefined, 'published'] as const) {
        const problems = filmLicenseProblems(film({ licenseId, catalogStatus }));
        expect(problems, `${licenseId} ${catalogStatus}`).toHaveLength(1);
        expect(problems[0]).toContain('a-film');
        expect(problems[0]).toContain(licenseId);
      }
    }
  });

  it('lets a retired film keep its true license: a draft is never refused', () => {
    for (const licenseId of ['CC-BY-NC-ND-3.0', 'CC-BY-ND-2.0'] as const) {
      expect(filmLicenseProblems(film({ licenseId, catalogStatus: 'draft' }))).toEqual([]);
    }
    expect(() =>
      assertFilmLicensePolicy([
        film(),
        film({ slug: 'retired', licenseId: 'CC-BY-NC-ND-3.0', catalogStatus: 'draft' }),
      ]),
    ).not.toThrow();
  });

  it('stops at once with every offending film named, however many films there are', () => {
    const catalog = [
      film({ slug: 'fine' }),
      film({ slug: 'nc-nd', licenseId: 'CC-BY-NC-ND-3.0' }),
      film({ slug: 'nd', licenseId: 'CC-BY-ND-2.0', catalogStatus: 'published' }),
      film({ slug: 'retired', licenseId: 'CC-BY-ND-2.0', catalogStatus: 'draft' }),
    ];
    expect(() => assertFilmLicensePolicy(catalog)).toThrow(
      /nc-nd.*CC-BY-NC-ND-3\.0.*nd.*CC-BY-ND-2\.0/,
    );
    let message = '';
    try {
      assertFilmLicensePolicy(catalog);
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).not.toContain('fine:');
    expect(message).not.toContain('retired:');
    expect(message).toContain("catalogStatus: 'draft'");
  });

  it("refuses a published film's subtitle or audio track under a NonCommercial or NoDerivatives license", () => {
    const nc = { name: 'CC BY-NC 4.0', url: 'https://creativecommons.org/licenses/by-nc/4.0/' };
    const nd = { name: 'CC BY-ND', url: 'https://creativecommons.org/licenses/by-nd/2.0/' };
    const byUrl = {
      name: 'Their license',
      url: 'https://creativecommons.org/licenses/by-nc-sa/3.0/',
    };
    const noDerivs = { name: 'No Derivatives', url: '' };
    expect(
      filmLicenseProblems(film({ subtitles: [{ language: 'es', license: nc }] })),
    ).toHaveLength(1);
    expect(
      filmLicenseProblems(film({ subtitles: [{ language: 'fr', license: byUrl }] })),
    ).toHaveLength(1);
    expect(
      filmLicenseProblems(film({ audioTracks: [{ language: 'de', license: nd }] })),
    ).toHaveLength(1);
    expect(
      filmLicenseProblems(film({ audioTracks: [{ language: 'de', license: noDerivs }] })),
    ).toHaveLength(1);
    // The same tracks are no problem of a retired film.
    expect(
      filmLicenseProblems(
        film({ catalogStatus: 'draft', subtitles: [{ language: 'es', license: nc }] }),
      ),
    ).toEqual([]);
  });

  it('accepts the licenses the catalog really names for tracks, and tracks with no license of their own', () => {
    const names = [
      CC_BY_4,
      { name: 'CC BY-SA 4.0', url: 'https://creativecommons.org/licenses/by-sa/4.0/' },
      { name: 'CC BY 3.0', url: 'https://creativecommons.org/licenses/by/3.0/' },
      { name: 'CC BY-SA 3.0', url: 'https://creativecommons.org/licenses/by-sa/3.0/' },
      {
        name: 'Public domain (NASA)',
        url: 'https://www.nasa.gov/nasa-brand-center/images-and-media/',
      },
    ];
    expect(
      filmLicenseProblems(
        film({
          subtitles: [...names.map((license) => ({ language: 'en', license })), { language: 'es' }],
          audioTracks: [{ language: 'en' }, { language: 'ru', license: CC_BY_4 }],
        }),
      ),
    ).toEqual([]);
  });
});

describe('the catalog definitions under the license policy', () => {
  it('publish no film outside it, in its own license or in its tracks', () => {
    expect(() => assertFilmLicensePolicy(CATALOG_FILMS)).not.toThrow();
    for (const definition of CATALOG_FILMS) {
      if (definition.catalogStatus === 'draft') continue;
      expect(PUBLISHABLE_FILM_LICENSE_IDS as readonly string[], definition.slug).toContain(
        definition.licenseId,
      );
    }
  });

  it('retire Dreceres (CC BY-NC-ND 3.0) and Agent 327 (CC BY-ND 2.0), with their license stated as it is', () => {
    const retired = CATALOG_FILMS.filter((definition) => definition.catalogStatus === 'draft');
    expect(retired.map((definition) => definition.slug).sort()).toEqual(['agent-327', 'dreceres']);
    const byslug = (slug: string) =>
      CATALOG_FILMS.find((definition) => definition.slug === slug) as CatalogFilmDefinition;
    expect(byslug('dreceres').licenseId).toBe('CC-BY-NC-ND-3.0');
    expect(byslug('agent-327').licenseId).toBe('CC-BY-ND-2.0');
    for (const definition of retired) {
      const fields = definedFilmFields(definition, { creating: false });
      expect(fields.licenseName).toBe(FILM_LICENSES[definition.licenseId].name);
      expect(fields.allowsDerivatives).toBe(false);
      expect(definition.rights.notes).toContain('Retired 2026-12-30');
    }
  });

  it("unpublish a retired film's stored row through the seed's catalog group, and nothing else", () => {
    for (const slug of ['dreceres', 'agent-327']) {
      const definition = CATALOG_FILMS.find((item) => item.slug === slug) as CatalogFilmDefinition;
      // The row as the first run wrote it: published, with the license of the definition.
      const stored = {
        ...definedFilmFields({ ...definition, catalogStatus: undefined }, { creating: true }),
      } as Partial<typeof postFilms.$inferSelect>;
      const changes = filmChanges(
        definedFilmFields(definition, { creating: false }),
        stored,
        new Set(['catalog']),
      );
      expect(changes).toEqual([
        { group: 'catalog', field: 'catalogStatus', from: 'published', to: 'draft' },
      ]);
    }
  });
});
