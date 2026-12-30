/**
 * Where a catalog film may be shown (docs/film-catalog.md "Geo-blocking"): the one definition of a
 * title's country list and of who it admits.
 *
 * A film has an optional allowlist of ISO 3166-1 alpha-2 countries (`post_films.allowed_countries`,
 * `allowedCountries` in its definition). No list, or an empty one, is a film shown worldwide; a
 * list is the only countries it is shown in, any set of them (`["US"]`, `["ES", "FR", "DE"]`).
 *
 * The reader's country is Cloudflare's `CF-IPCountry`, believed only on a request that crossed
 * Mention's own zone (`middleware/bloomEdgeIdentity.ts`, `utils/readerCountry.ts`). A reader whose
 * country is not known (no proof, `XX`, Tor's `T1`) is admitted to the worldwide films only: the
 * check fails closed.
 */

import { isCountryCode } from '@mention/shared-types';

/** Cloudflare reports Kosovo as `XK`, which ISO 3166-1 has not assigned: it is a country a reader can be in. */
const CLOUDFLARE_COUNTRY_EXTRAS: readonly string[] = ['XK'];

/** A country list a definition or a row states wrongly. */
export class FilmAvailabilityError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'FilmAvailabilityError';
  }
}

/** Whether `value` is a country a reader's address can be placed in: an assigned ISO 3166-1 alpha-2 code, upper case. */
export function isFilmCountry(value: unknown): value is string {
  return (
    typeof value === 'string' && (isCountryCode(value) || CLOUDFLARE_COUNTRY_EXTRAS.includes(value))
  );
}

/**
 * A title's countries as they are stored: each code trimmed, upper-cased and checked, repeats
 * removed, in alphabetical order; null for none (null, undefined or an empty list: worldwide).
 * Throws {@link FilmAvailabilityError} naming a code that is not a country, so a typo (`UK`, `usa`,
 * `U S`) stops a seed run rather than silently showing the film to nobody.
 */
export function normalizeAllowedCountries(
  countries: readonly string[] | null | undefined,
): string[] | null {
  if (countries === null || countries === undefined) return null;
  if (!Array.isArray(countries)) {
    throw new FilmAvailabilityError('allowedCountries must be a list of ISO 3166-1 alpha-2 codes');
  }
  const codes = new Set<string>();
  for (const raw of countries) {
    const code = typeof raw === 'string' ? raw.trim().toUpperCase() : raw;
    if (!isFilmCountry(code)) {
      throw new FilmAvailabilityError(
        `allowedCountries has "${String(raw)}", which is not an ISO 3166-1 alpha-2 country code`,
      );
    }
    codes.add(code);
  }
  return codes.size === 0 ? null : [...codes].sort();
}

/** Whether a title is shown in some countries only (a list that names at least one); false: worldwide. */
export function isCountryLimited(
  allowedCountries: readonly string[] | null | undefined,
): allowedCountries is readonly string[] {
  return allowedCountries !== null && allowedCountries !== undefined && allowedCountries.length > 0;
}

/**
 * Whether a title may be shown to a reader in `country` (a proven one, `readerCountry`; null:
 * unknown). A worldwide title is shown to everyone; a limited one only where the reader's country
 * is listed, never to a reader whose country is not known.
 */
export function filmAllowedIn(
  allowedCountries: readonly string[] | null | undefined,
  country: string | null | undefined,
): boolean {
  if (!isCountryLimited(allowedCountries)) return true;
  const here = country?.trim().toUpperCase();
  if (!here) return false;
  return allowedCountries.some((allowed) => allowed.toUpperCase() === here);
}

/**
 * A definition's countries ({@link normalizeAllowedCountries}), the error naming the film: what a
 * seed run checks before it downloads, encodes or writes anything, so a typo stops it.
 */
export function definedCountries(film: {
  slug: string;
  allowedCountries?: readonly string[] | null;
}): string[] | null {
  try {
    return normalizeAllowedCountries(film.allowedCountries);
  } catch (error) {
    if (error instanceof FilmAvailabilityError) {
      throw new FilmAvailabilityError(`${film.slug}: ${error.message}`);
    }
    throw error;
  }
}

/**
 * Whether a limited title's FILES are restricted by country where they are served, not only
 * Mention's pages and API (docs/film-catalog.md "What it does not cover"). They are not: a film's
 * files are public on Oxy's CDN (`cloud.oxy.so`), whose Worker blocks a country only for a file Oxy's
 * legal-order flow marked, and Oxy offers an application no way to mark its own, to read a private file
 * as itself, or to mint a time-limited address (Mention's registered scopes are `files:read` and
 * `files:write`). Until it does, and the seed stores a limited title's files that way, this stays
 * false and the seed refuses a title with a country list: an address once named to a reader inside
 * would play anywhere.
 */
export const FILES_ARE_COUNTRY_RESTRICTED = false;

/**
 * A definition's countries ({@link definedCountries}), refused when the title would be limited while
 * its files are not ({@link FILES_ARE_COUNTRY_RESTRICTED}). What the seed checks, in a plan as in a run.
 */
export function publishableCountries(
  film: { slug: string; allowedCountries?: readonly string[] | null },
  filesRestricted: boolean = FILES_ARE_COUNTRY_RESTRICTED,
): string[] | null {
  const countries = definedCountries(film);
  if (countries && !filesRestricted) {
    throw new FilmAvailabilityError(
      `${film.slug}: limited to ${countries.join(', ')}, but its files would stay publicly playable from Oxy's CDN in every country; ` +
        `a title with a country list is not written until Oxy can restrict a file by country (docs/film-catalog.md "What it does not cover")`,
    );
  }
  return countries;
}
