/**
 * What each license of a catalog film permits (docs/film-catalog.md "Licences"). The one place the
 * permissions come from: the seed writes them on the film block from the film's `licenseId`, and only
 * a written permission (`permissionDocUrl`, private) adds to them.
 */

export const FILM_LICENSES = {
  'CC-BY-4.0': {
    name: 'CC BY 4.0',
    url: 'https://creativecommons.org/licenses/by/4.0/',
    allowsCommercial: true,
    allowsDerivatives: true,
    shareAlike: false,
  },
  'CC-BY-2.5': {
    name: 'CC BY 2.5',
    url: 'https://creativecommons.org/licenses/by/2.5/',
    allowsCommercial: true,
    allowsDerivatives: true,
    shareAlike: false,
  },
  'CC-BY-3.0': {
    name: 'CC BY 3.0',
    url: 'https://creativecommons.org/licenses/by/3.0/',
    allowsCommercial: true,
    allowsDerivatives: true,
    shareAlike: false,
  },
  'CC-BY-ND-2.0': {
    name: 'CC BY-ND 2.0',
    url: 'https://creativecommons.org/licenses/by-nd/2.0/',
    allowsCommercial: true,
    allowsDerivatives: false,
    shareAlike: false,
  },
  'CC-BY-SA-3.0': {
    name: 'CC BY-SA 3.0',
    url: 'https://creativecommons.org/licenses/by-sa/3.0/',
    allowsCommercial: true,
    allowsDerivatives: true,
    shareAlike: true,
  },
  'CC-BY-SA-4.0': {
    name: 'CC BY-SA 4.0',
    url: 'https://creativecommons.org/licenses/by-sa/4.0/',
    allowsCommercial: true,
    allowsDerivatives: true,
    shareAlike: true,
  },
  'CC-BY-NC-ND-3.0': {
    name: 'CC BY-NC-ND 3.0',
    url: 'https://creativecommons.org/licenses/by-nc-nd/3.0/',
    allowsCommercial: false,
    allowsDerivatives: false,
    shareAlike: false,
  },
  'CC-BY-NC-SA-4.0': {
    name: 'CC BY-NC-SA 4.0',
    url: 'https://creativecommons.org/licenses/by-nc-sa/4.0/',
    allowsCommercial: false,
    allowsDerivatives: true,
    shareAlike: true,
  },
  'CC0-1.0': {
    name: 'CC0 1.0',
    url: 'https://creativecommons.org/publicdomain/zero/1.0/',
    allowsCommercial: true,
    allowsDerivatives: true,
    shareAlike: false,
  },
  PDM: {
    name: 'Public Domain Mark 1.0',
    url: 'https://creativecommons.org/publicdomain/mark/1.0/',
    allowsCommercial: true,
    allowsDerivatives: true,
    shareAlike: false,
  },
  /** Terms of their own: nothing is permitted without a written permission. */
  custom: {
    name: 'Custom license',
    url: '',
    allowsCommercial: false,
    allowsDerivatives: false,
    shareAlike: false,
  },
} as const;

export type FilmLicenseId = keyof typeof FILM_LICENSES;

export const FILM_MONETIZATION_KINDS = ['ads', 'paid', 'derivatives'] as const;
export type FilmPermission = (typeof FILM_MONETIZATION_KINDS)[number];

/** What a film block states about its rights, as the rules below read it. */
export interface FilmRights {
  allowsCommercial: boolean;
  permissionDocUrl: string | null;
  permissionScope: readonly string[];
  /** Never monetized, whatever else it states. */
  nonMonetizedLock: boolean;
}

/** Whether the film may carry ads, or sit behind a paywall or a paid promotion. */
export function canMonetize(film: FilmRights, kind: 'ads' | 'paid'): boolean {
  if (film.nonMonetizedLock) return false;
  return film.allowsCommercial || (!!film.permissionDocUrl && film.permissionScope.includes(kind));
}

/**
 * Whether a film may be `published`: its license allows commercial use, or there is a written
 * permission, or it is locked out of monetization (a noncommercial license needs the lock).
 */
export function mayPublishFilm(film: FilmRights): boolean {
  return film.allowsCommercial || !!film.permissionDocUrl || film.nonMonetizedLock;
}
