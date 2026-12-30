/**
 * What each license of a catalog film permits (docs/film-catalog.md "Licences"). The one place the
 * permissions come from: the seed writes them on the film block from the film's `licenseId`, and only
 * a written permission (`permissionDocUrl`, private) adds to them.
 *
 * The table lists every license a film's record may state truthfully, a retired film's included;
 * which of them a PUBLISHED film may carry is Oxy's policy below ({@link PUBLISHABLE_FILM_LICENSE_IDS}).
 */

import type { FilmCatalogStatus } from '@mention/shared-types';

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

/**
 * Oxy's license policy for a published film (docs/film-catalog.md "Licences"): CC BY, CC BY-SA, CC0
 * or worldwide public domain, and nothing else. Never NonCommercial (Mention has ads) and never
 * NoDerivatives. A film under another license stays in the table above, and in the catalog as a
 * `draft` (retired) with its license stated truthfully, but is never `published`.
 */
export const PUBLISHABLE_FILM_LICENSE_IDS = [
  'CC-BY-2.5',
  'CC-BY-3.0',
  'CC-BY-4.0',
  'CC-BY-SA-3.0',
  'CC-BY-SA-4.0',
  'CC0-1.0',
  'PDM',
] as const satisfies readonly FilmLicenseId[];

const PUBLISHABLE = new Set<string>(PUBLISHABLE_FILM_LICENSE_IDS);

/** A license a track or file states by name and address (`{ name, url }`). */
interface NamedLicense {
  name: string;
  url: string;
}

/** What the policy reads of a catalog film's definition (a `CatalogFilmDefinition` is one). */
export interface FilmLicensePolicyInput {
  slug: string;
  licenseId: FilmLicenseId;
  /** Absent: published when the film is created, and as stored on one already there. */
  catalogStatus?: FilmCatalogStatus;
  /** Its subtitle tracks, each possibly under a license of its own. */
  subtitles?: readonly { language: string; license?: NamedLicense }[];
  /** Its audio tracks, each extra one under the license of its source. */
  audioTracks?: readonly { language: string; license?: NamedLicense }[];
}

/** A license named or linked as NonCommercial or NoDerivatives (`CC BY-NC-SA 4.0`, `…/licenses/by-nd/2.0/`). */
function restrictsReuse(license: NamedLicense): boolean {
  return (
    /\b(NC|ND)\b|non[- ]?commercial|no[- ]?deriv(s|atives?)\b/i.test(license.name) ||
    /creativecommons\.org\/licenses\/by-n[cd]/i.test(license.url)
  );
}

/**
 * Why a film of the catalog may not be `published`, one line per reason; none for a film that is
 * retired (`catalogStatus: 'draft'`) or whose licenses, its own and those of its subtitle and audio
 * tracks, are all within the policy.
 */
export function filmLicenseProblems(film: FilmLicensePolicyInput): string[] {
  if (film.catalogStatus === 'draft') return [];
  const problems: string[] = [];
  if (!PUBLISHABLE.has(film.licenseId)) {
    problems.push(
      `${film.slug}: license ${film.licenseId} is not allowed on a published film (only ${PUBLISHABLE_FILM_LICENSE_IDS.join(', ')})`,
    );
  }
  const tracks = [
    ...(film.subtitles ?? []).map((track) => ({ kind: 'subtitle', ...track })),
    ...(film.audioTracks ?? []).map((track) => ({ kind: 'audio', ...track })),
  ];
  for (const { kind, language, license } of tracks) {
    if (license && restrictsReuse(license)) {
      problems.push(
        `${film.slug}: its ${language} ${kind} track is under ${license.name}, a NonCommercial or NoDerivatives license`,
      );
    }
  }
  return problems;
}

/**
 * Refuses a catalog with a published film outside the policy, naming each one, so the seed stops
 * before it reads or writes anything. To retire a film set its `catalogStatus` to `'draft'`: its
 * `licenseId` keeps stating the license it truly has.
 */
export function assertFilmLicensePolicy(films: readonly FilmLicensePolicyInput[]): void {
  const problems = films.flatMap(filmLicenseProblems);
  if (problems.length) {
    throw new Error(
      `${problems.join('; ')}. Oxy publishes only CC BY, CC BY-SA, CC0 or worldwide public domain, never NonCommercial or NoDerivatives: retire the film with catalogStatus: 'draft'.`,
    );
  }
}
