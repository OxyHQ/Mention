/**
 * What each license of a catalog film permits (docs/film-catalog.md "Licenses"). The one place the
 * permissions come from: the seed writes them on the film block from the film's `licenseId`, and only
 * a written permission (`permissionDocUrl`, private) adds to them. {@link deriveFilmPermissions} turns
 * them, the written permission and the lock into what a surface may do with the film; the database
 * derives the monetization part the same way (`db/schema/filmMonetization.ts`).
 */

import type { FilmPermissions } from '@mention/shared-types/film';
import { FILM_USE_SCOPES } from '../../db/schema/filmMonetization';

export const FILM_LICENSES = {
  'CC-BY-4.0': {
    name: 'CC BY 4.0',
    url: 'https://creativecommons.org/licenses/by/4.0/',
    allowsCommercial: true,
    allowsDerivatives: true,
    shareAlike: false,
    requiresAttribution: true,
  },
  'CC-BY-2.5': {
    name: 'CC BY 2.5',
    url: 'https://creativecommons.org/licenses/by/2.5/',
    allowsCommercial: true,
    allowsDerivatives: true,
    shareAlike: false,
    requiresAttribution: true,
  },
  'CC-BY-3.0': {
    name: 'CC BY 3.0',
    url: 'https://creativecommons.org/licenses/by/3.0/',
    allowsCommercial: true,
    allowsDerivatives: true,
    shareAlike: false,
    requiresAttribution: true,
  },
  'CC-BY-ND-2.0': {
    name: 'CC BY-ND 2.0',
    url: 'https://creativecommons.org/licenses/by-nd/2.0/',
    allowsCommercial: true,
    allowsDerivatives: false,
    shareAlike: false,
    requiresAttribution: true,
  },
  'CC-BY-SA-3.0': {
    name: 'CC BY-SA 3.0',
    url: 'https://creativecommons.org/licenses/by-sa/3.0/',
    allowsCommercial: true,
    allowsDerivatives: true,
    shareAlike: true,
    requiresAttribution: true,
  },
  'CC-BY-SA-4.0': {
    name: 'CC BY-SA 4.0',
    url: 'https://creativecommons.org/licenses/by-sa/4.0/',
    allowsCommercial: true,
    allowsDerivatives: true,
    shareAlike: true,
    requiresAttribution: true,
  },
  'CC-BY-NC-ND-3.0': {
    name: 'CC BY-NC-ND 3.0',
    url: 'https://creativecommons.org/licenses/by-nc-nd/3.0/',
    allowsCommercial: false,
    allowsDerivatives: false,
    shareAlike: false,
    requiresAttribution: true,
  },
  'CC-BY-NC-SA-3.0': {
    name: 'CC BY-NC-SA 3.0',
    url: 'https://creativecommons.org/licenses/by-nc-sa/3.0/',
    allowsCommercial: false,
    allowsDerivatives: true,
    shareAlike: true,
    requiresAttribution: true,
  },
  'CC-BY-NC-SA-4.0': {
    name: 'CC BY-NC-SA 4.0',
    url: 'https://creativecommons.org/licenses/by-nc-sa/4.0/',
    allowsCommercial: false,
    allowsDerivatives: true,
    shareAlike: true,
    requiresAttribution: true,
  },
  'CC0-1.0': {
    name: 'CC0 1.0',
    url: 'https://creativecommons.org/publicdomain/zero/1.0/',
    allowsCommercial: true,
    allowsDerivatives: true,
    shareAlike: false,
    requiresAttribution: false,
  },
  PDM: {
    name: 'Public Domain Mark 1.0',
    url: 'https://creativecommons.org/publicdomain/mark/1.0/',
    allowsCommercial: true,
    allowsDerivatives: true,
    shareAlike: false,
    requiresAttribution: false,
  },
  /** Terms of their own: nothing is permitted without a written permission. */
  custom: {
    name: 'Custom license',
    url: '',
    allowsCommercial: false,
    allowsDerivatives: false,
    shareAlike: false,
    requiresAttribution: true,
  },
} as const;

export type FilmLicenseId = keyof typeof FILM_LICENSES;

/** The uses of a film that monetize it: each needs the license's commercial rights or a written permission. */
export const FILM_USES = ['ads', 'paywall', 'promotion'] as const;
export type FilmUse = (typeof FILM_USES)[number];

/** What a film block states about its rights, as the rules below read it. */
export interface FilmRights {
  allowsCommercial: boolean;
  permissionDocUrl: string | null;
  permissionScope: readonly string[];
  /** Never monetized, whatever else it states. */
  nonMonetizedLock: boolean;
}

/**
 * Whether the film may be used for `use`: never when it is locked; else when its license allows
 * commercial use; else only when a written permission names that use. The same rule the database
 * derives `allows_ads`, `allows_paywall` and `allows_promotion` with (`db/schema/filmMonetization.ts`).
 */
export function filmMayBeUsed(film: FilmRights, use: FilmUse): boolean {
  if (film.nonMonetizedLock) return false;
  return (
    film.allowsCommercial ||
    (!!film.permissionDocUrl?.trim() && film.permissionScope.includes(FILM_USE_SCOPES[use]))
  );
}

/** Whether the film may carry ads (`'ads'`), or sit behind a paywall or paid access (`'paid'`). */
export function canMonetize(film: FilmRights, kind: 'ads' | 'paid'): boolean {
  return filmMayBeUsed(film, kind === 'ads' ? 'ads' : 'paywall');
}

/**
 * Whether a film may be `published`: its license allows commercial use, or there is a written
 * permission, or it is locked out of monetization (a noncommercial license needs the lock).
 */
export function mayPublishFilm(film: FilmRights): boolean {
  return film.allowsCommercial || !!film.permissionDocUrl || film.nonMonetizedLock;
}

/**
 * A license that allows NO derivatives (NoDerivatives, "ND"): CC BY-ND and CC BY-NC-ND (and the
 * 1.0-era CC BY-ND-NC) of any version, named by its code (`CC-BY-ND-2.0`, `CC BY-NC-ND 3.0`) or by
 * its Creative Commons address (`https://creativecommons.org/licenses/by-nc-nd/3.0/`). Any one of
 * them naming an ND license is enough: they are read from different places (the license id, the
 * name shown beside the player, the URL) and a typo in one must not open the film to adaptation.
 */
export function licenseForbidsDerivatives(license: {
  id?: string | null;
  name?: string | null;
  url?: string | null;
}): boolean {
  const ndCode = (code: string | null | undefined): boolean =>
    !!code &&
    /^CC-BY-(?:NC-)?ND(?:-NC)?(?:-|$)/.test(
      code
        .trim()
        .toUpperCase()
        .replace(/[\s_]+/g, '-'),
    );
  const ndUrl =
    !!license.url &&
    /^https?:\/\/(?:www\.)?creativecommons\.org\/licenses\/by-(?:nc-)?nd(?:-nc)?(?:\/|$)/i.test(
      license.url.trim(),
    );
  return ndCode(license.id) || ndCode(license.name) || ndUrl;
}

/** What a film block states about its license, as {@link filmArtworkMayBeAltered} reads it. */
export interface FilmDerivativeRights {
  licenseId: string | null;
  licenseName?: string | null;
  licenseUrl: string | null;
  allowsDerivatives: boolean;
}

/**
 * Whether Mention may alter a film's imagery: crop, resize, blur, composite it into a share card,
 * adapt its title logo. Only when its license allows derivatives (`allowsDerivatives`, written by
 * the seed from {@link FILM_LICENSES}) AND is no NoDerivatives license by its code, name or URL. A
 * film that may not shows its artwork as published (`filmOriginalArtwork`).
 */
export function filmArtworkMayBeAltered(film: FilmDerivativeRights): boolean {
  return (
    film.allowsDerivatives === true &&
    !licenseForbidsDerivatives({ id: film.licenseId, name: film.licenseName, url: film.licenseUrl })
  );
}

/** What a film block states, as {@link deriveFilmPermissions} reads it. */
export interface FilmPermissionInputs extends FilmRights, FilmDerivativeRights {
  shareAlike: boolean;
  requiresAttribution: boolean;
}

/**
 * What a film allows, from its license, its written permission and its lock: the one rule the
 * stored `post_films` columns are held to (the seed checks the row it wrote against it, a test
 * holds it equal to the database's own derivation). `allowsDerivatives` is
 * {@link filmArtworkMayBeAltered}: a NoDerivatives license is never loosened, by a written permission
 * either.
 */
export function deriveFilmPermissions(film: FilmPermissionInputs): FilmPermissions {
  return {
    allowsAds: filmMayBeUsed(film, 'ads'),
    allowsPaywall: filmMayBeUsed(film, 'paywall'),
    allowsPromotion: filmMayBeUsed(film, 'promotion'),
    allowsDerivatives: filmArtworkMayBeAltered(film),
    requiresShareAlike: film.shareAlike,
    requiresAttribution: film.requiresAttribution,
  };
}

/**
 * Whether a license, by its id alone, lets Mention make derivatives (translated subtitles, dubs, an
 * adapted title logo): its table says so and it is no NoDerivatives license. What the seed and the
 * track checks ask before they write one.
 */
export function licenseAllowsDerivatives(licenseId: string): boolean {
  const license = FILM_LICENSES[licenseId as FilmLicenseId];
  return !!license && license.allowsDerivatives && !licenseForbidsDerivatives({ id: licenseId });
}
