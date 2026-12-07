import { isCountryCode } from '@mention/shared-types/job';

/**
 * Derive a default billing country from a BCP-47 locale tag.
 *
 * Takes the last segment (e.g. 'en-US' → 'US', 'zh-Hant-TW' → 'TW',
 * 'en' → null, 'en-ZZ' → null) and only returns it if it is a valid
 * ISO 3166-1 alpha-2 code (member of COUNTRY_CODES, enforced by the
 * shared-types guard).  Normalises to upper-case before the guard so
 * lower-case regions such as 'en-us' or 'en-gb' still resolve.
 */
export function defaultCountryFrom(locale: string): string | null {
  const parts = locale.split('-');
  const region = parts.at(-1);
  if (region?.length === 2) {
    const code = region.toUpperCase();
    return isCountryCode(code) ? code : null;
  }
  return null;
}
