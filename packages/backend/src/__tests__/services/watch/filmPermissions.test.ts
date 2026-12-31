import { describe, expect, it } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { FILM_MONETIZATION_SQL } from '../../../db/schema/filmMonetization';
import { CATALOG_FILMS } from '../../../services/watch/catalogFilms';
import {
  canMonetize,
  deriveFilmPermissions,
  FILM_LICENSES,
  FILM_USES,
  type FilmLicenseId,
  type FilmPermissionInputs,
  licenseAllowsDerivatives,
} from '../../../services/watch/filmLicense';
import {
  filmAllows,
  filmPermissionDrift,
  filmPermissionsOf,
  type FilmPermissionRow,
} from '../../../services/watch/filmPermissions';

/** A film block's inputs as the seed writes them from its license, then what a case states. */
function inputs(
  licenseId: FilmLicenseId,
  film: Partial<FilmPermissionInputs> = {},
): FilmPermissionInputs {
  const license = FILM_LICENSES[licenseId];
  return {
    licenseId,
    licenseName: license.name,
    licenseUrl: license.url,
    allowsCommercial: license.allowsCommercial,
    allowsDerivatives: license.allowsDerivatives,
    shareAlike: license.shareAlike,
    requiresAttribution: license.requiresAttribution,
    permissionDocUrl: null,
    permissionScope: [],
    nonMonetizedLock: false,
    ...film,
  };
}

const NOTHING_MONETIZED = { allowsAds: false, allowsPaywall: false, allowsPromotion: false };
const EVERYTHING_MONETIZED = { allowsAds: true, allowsPaywall: true, allowsPromotion: true };

describe('what a film’s license allows', () => {
  it('a permissive license (CC BY) allows ads, a paywall, promotion and derivatives, and owes the credit', () => {
    expect(deriveFilmPermissions(inputs('CC-BY-3.0'))).toEqual({
      ...EVERYTHING_MONETIZED,
      allowsDerivatives: true,
      requiresShareAlike: false,
      requiresAttribution: true,
    });
  });

  it('NonCommercial (CC BY-NC-SA 3.0) allows no ads, no paywall and no promotion, and states ShareAlike', () => {
    for (const id of ['CC-BY-NC-SA-3.0', 'CC-BY-NC-SA-4.0'] as const) {
      expect(deriveFilmPermissions(inputs(id, { nonMonetizedLock: true }))).toEqual({
        ...NOTHING_MONETIZED,
        allowsDerivatives: true,
        requiresShareAlike: true,
        requiresAttribution: true,
      });
      // The lock is not what keeps it commercial-free: the license is.
      expect(deriveFilmPermissions(inputs(id))).toMatchObject(NOTHING_MONETIZED);
    }
  });

  it('NonCommercial NoDerivatives (CC BY-NC-ND 3.0) allows neither monetization nor derivatives', () => {
    expect(deriveFilmPermissions(inputs('CC-BY-NC-ND-3.0', { nonMonetizedLock: true }))).toEqual({
      ...NOTHING_MONETIZED,
      allowsDerivatives: false,
      requiresShareAlike: false,
      requiresAttribution: true,
    });
  });

  it('NoDerivatives alone (CC BY-ND 2.0) may be monetized but never altered', () => {
    expect(deriveFilmPermissions(inputs('CC-BY-ND-2.0'))).toEqual({
      ...EVERYTHING_MONETIZED,
      allowsDerivatives: false,
      requiresShareAlike: false,
      requiresAttribution: true,
    });
  });

  it('ShareAlike (CC BY-SA) is recorded and allows derivatives', () => {
    for (const id of ['CC-BY-SA-3.0', 'CC-BY-SA-4.0'] as const) {
      expect(deriveFilmPermissions(inputs(id))).toMatchObject({
        ...EVERYTHING_MONETIZED,
        allowsDerivatives: true,
        requiresShareAlike: true,
      });
    }
  });

  it('CC0 and the Public Domain Mark owe no attribution; every other license does', () => {
    for (const id of Object.keys(FILM_LICENSES) as FilmLicenseId[]) {
      const owed = deriveFilmPermissions(inputs(id)).requiresAttribution;
      expect(owed, id).toBe(id !== 'CC0-1.0' && id !== 'PDM');
    }
  });

  it('a lock removes every monetization, even from a permissive or public-domain film, and even with a written permission', () => {
    expect(deriveFilmPermissions(inputs('PDM', { nonMonetizedLock: true }))).toMatchObject({
      ...NOTHING_MONETIZED,
      allowsDerivatives: true,
    });
    const permitted = inputs('CC-BY-4.0', {
      nonMonetizedLock: true,
      permissionDocUrl: 'private://permission',
      permissionScope: ['ads', 'paid', 'promotion'],
    });
    expect(deriveFilmPermissions(permitted)).toMatchObject(NOTHING_MONETIZED);
  });

  it('a written permission adds exactly the uses it names, only with the document, never to an ND license’s derivatives', () => {
    const base = inputs('CC-BY-NC-SA-4.0');
    const withScope = (
      permissionScope: string[],
      permissionDocUrl: string | null = 'private://p',
    ) => deriveFilmPermissions({ ...base, permissionDocUrl, permissionScope });
    expect(withScope(['ads'])).toMatchObject({ ...NOTHING_MONETIZED, allowsAds: true });
    expect(withScope(['paid'])).toMatchObject({ ...NOTHING_MONETIZED, allowsPaywall: true });
    expect(withScope(['promotion'])).toMatchObject({ ...NOTHING_MONETIZED, allowsPromotion: true });
    expect(withScope(['ads', 'paid', 'promotion'])).toMatchObject(EVERYTHING_MONETIZED);
    // A scope with no document is nothing; a document with no scope is nothing.
    expect(withScope(['ads', 'paid', 'promotion'], null)).toMatchObject(NOTHING_MONETIZED);
    expect(withScope([])).toMatchObject(NOTHING_MONETIZED);
    // A cleared (blank) document is no document.
    expect(withScope(['ads', 'paid', 'promotion'], '')).toMatchObject(NOTHING_MONETIZED);
    expect(withScope(['ads', 'paid', 'promotion'], '  ')).toMatchObject(NOTHING_MONETIZED);
    // `derivatives` never loosens NoDerivatives.
    const nd = deriveFilmPermissions({
      ...inputs('CC-BY-NC-ND-3.0'),
      permissionDocUrl: 'private://p',
      permissionScope: ['derivatives'],
    });
    expect(nd.allowsDerivatives).toBe(false);
  });

  it('a NoDerivatives name or address wins over a flag that says derivatives are allowed', () => {
    const typo = inputs('CC-BY-3.0', { licenseName: 'CC BY-ND 3.0', allowsDerivatives: true });
    expect(deriveFilmPermissions(typo).allowsDerivatives).toBe(false);
    expect(licenseAllowsDerivatives('CC-BY-NC-ND-3.0')).toBe(false);
    expect(licenseAllowsDerivatives('CC-BY-ND-2.0')).toBe(false);
    expect(licenseAllowsDerivatives('CC-BY-NC-SA-3.0')).toBe(true);
    expect(licenseAllowsDerivatives('CC-BY-SA-4.0')).toBe(true);
    expect(licenseAllowsDerivatives('made-up')).toBe(false);
  });

  it('a custom license allows nothing without a written permission', () => {
    expect(deriveFilmPermissions(inputs('custom'))).toMatchObject({
      ...NOTHING_MONETIZED,
      allowsDerivatives: false,
    });
  });

  it('keeps canMonetize the same rule as the derivation', () => {
    for (const id of Object.keys(FILM_LICENSES) as FilmLicenseId[]) {
      for (const nonMonetizedLock of [false, true]) {
        for (const permissionScope of [[], ['ads'], ['paid'], ['promotion']]) {
          const film = inputs(id, { nonMonetizedLock, permissionDocUrl: 'p', permissionScope });
          const derived = deriveFilmPermissions(film);
          expect(canMonetize(film, 'ads')).toBe(derived.allowsAds);
          expect(canMonetize(film, 'paid')).toBe(derived.allowsPaywall);
        }
      }
    }
  });
});

describe('the stored permissions', () => {
  const stored = (film: FilmPermissionInputs, over: Partial<FilmPermissionRow> = {}) => {
    const derived = deriveFilmPermissions(film);
    return {
      ...film,
      allowsAds: derived.allowsAds,
      allowsPaywall: derived.allowsPaywall,
      allowsPromotion: derived.allowsPromotion,
      ...over,
    } as FilmPermissionRow;
  };

  it('are read as the API states them, and fail closed on a row that does not say', () => {
    const row = stored(inputs('CC-BY-NC-ND-3.0', { nonMonetizedLock: true }));
    expect(filmPermissionsOf(row)).toEqual(
      deriveFilmPermissions(inputs('CC-BY-NC-ND-3.0', { nonMonetizedLock: true })),
    );
    const blank = filmPermissionsOf({} as FilmPermissionRow);
    expect(blank).toMatchObject({ ...NOTHING_MONETIZED, allowsDerivatives: false });
    expect(blank.requiresAttribution).toBe(true);
    for (const use of FILM_USES) expect(filmAllows(blank, use)).toBe(false);
  });

  it('show no drift when they are what the license gives, and name each column that is not', () => {
    for (const id of Object.keys(FILM_LICENSES) as FilmLicenseId[]) {
      expect(filmPermissionDrift(stored(inputs(id))), id).toEqual([]);
    }
    const nc = stored(inputs('CC-BY-NC-SA-3.0', { nonMonetizedLock: true }));
    expect(filmPermissionDrift({ ...nc, allowsAds: true })).toEqual([
      'allowsAds: stored true, derived false',
    ]);
    expect(filmPermissionDrift({ ...nc, allowsCommercial: true })).toContain(
      'allowsCommercial: stored true, CC BY-NC-SA 3.0 says false',
    );
    expect(filmPermissionDrift({ ...nc, licenseId: 'nope' })[0]).toContain(
      'not one of the license',
    );
    expect(filmPermissionDrift({ ...nc, licenseId: null })[0]).toContain('(none)');
  });
});

describe('every film of the catalog', () => {
  for (const film of CATALOG_FILMS) {
    it(`${film.slug}: its permissions follow its license and lock, and never loosen them`, () => {
      const license = FILM_LICENSES[film.licenseId];
      const permissions = deriveFilmPermissions(
        inputs(film.licenseId, { nonMonetizedLock: film.nonMonetizedLock === true }),
      );
      if (!license.allowsCommercial || film.nonMonetizedLock) {
        expect(permissions, 'NC or locked: no ads, no paywall, no promotion').toMatchObject(
          NOTHING_MONETIZED,
        );
      } else {
        expect(permissions).toMatchObject(EVERYTHING_MONETIZED);
      }
      if (/-ND-/.test(film.licenseId)) expect(permissions.allowsDerivatives).toBe(false);
      expect(permissions.requiresShareAlike).toBe(license.shareAlike);
      // A film that may not be altered carries nothing Mention made from it.
      if (!permissions.allowsDerivatives) {
        expect(film.trailer).toBeUndefined();
        expect(film.subtitles?.some((track) => track.source === 'translation') ?? false).toBe(
          false,
        );
        expect(film.titleLogos?.some((logo) => logo.source === 'adapted') ?? false).toBe(false);
      }
    });
  }

  it('Dreceres (CC BY-NC-ND 3.0) allows no ads, no paywall, no promotion and no derivatives', () => {
    const dreceres = CATALOG_FILMS.find((film) => film.slug === 'dreceres');
    expect(dreceres?.licenseId).toBe('CC-BY-NC-ND-3.0');
    expect(
      deriveFilmPermissions(
        inputs('CC-BY-NC-ND-3.0', { nonMonetizedLock: dreceres?.nonMonetizedLock === true }),
      ),
    ).toMatchObject({ ...NOTHING_MONETIZED, allowsDerivatives: false });
  });

  it('La Educación Prohibida (CC BY-NC-SA 3.0) has no ads, no paywall and no Boost or campaign, and states ShareAlike and attribution', () => {
    const film = CATALOG_FILMS.find((entry) => entry.slug === 'la-educacion-prohibida');
    expect(film?.licenseId).toBe('CC-BY-NC-SA-3.0');
    expect(film?.nonMonetizedLock).toBe(true);
    expect(deriveFilmPermissions(inputs('CC-BY-NC-SA-3.0', { nonMonetizedLock: true }))).toEqual({
      allowsAds: false,
      allowsPaywall: false,
      allowsPromotion: false,
      allowsDerivatives: true,
      requiresShareAlike: true,
      requiresAttribution: true,
    });
  });

  it('Agent 327 (CC BY-ND 2.0) is whole and unaltered, and monetizable', () => {
    const film = CATALOG_FILMS.find((entry) => entry.slug === 'agent-327');
    expect(film?.licenseId).toBe('CC-BY-ND-2.0');
    expect(deriveFilmPermissions(inputs('CC-BY-ND-2.0'))).toMatchObject({
      ...EVERYTHING_MONETIZED,
      allowsDerivatives: false,
    });
  });

  it('keeps every NonCommercial license of the table out of monetization unless a permission names it', () => {
    for (const id of Object.keys(FILM_LICENSES) as FilmLicenseId[]) {
      if (FILM_LICENSES[id].allowsCommercial) continue;
      expect(deriveFilmPermissions(inputs(id)), id).toMatchObject(NOTHING_MONETIZED);
    }
  });
});

describe('the database’s derivation', () => {
  it('is the text the migration writes, so the column and the rule cannot drift apart', () => {
    const drizzle = join(__dirname, '../../../../drizzle');
    const file = readdirSync(drizzle).find((name) =>
      /^0\d+_film_license_permissions\.sql$/.test(name),
    );
    expect(file).toBeDefined();
    const sql = readFileSync(join(drizzle, file as string), 'utf8');
    for (const [name, expression] of Object.entries({
      allows_ads: FILM_MONETIZATION_SQL.ads,
      allows_paywall: FILM_MONETIZATION_SQL.paywall,
      allows_promotion: FILM_MONETIZATION_SQL.promotion,
    })) {
      expect(sql).toContain(
        `"${name}" boolean GENERATED ALWAYS AS (${expression}) STORED NOT NULL`,
      );
    }
    expect(sql).toContain(`"license_id" IN ('CC0-1.0', 'PDM')`);
  });
});
