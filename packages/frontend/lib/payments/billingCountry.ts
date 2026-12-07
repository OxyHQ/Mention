import { isCountryCode } from '@mention/shared-types/job';

/**
 * Derive a default billing country from a BCP-47 locale tag.
 *
 * Splits on `-` or `_`, ignores index 0 (the language subtag), and
 * returns the first later segment that is exactly 2 letters, upper-cased,
 * and a member of COUNTRY_CODES.  Language-only tags like `'es'` or
 * `'ca'` therefore return null — they are never mistaken for country
 * codes.
 *
 * Handles script subtags (e.g. `zh-Hant-TW` → TW) and underscore
 * separators (e.g. `es_MX` → MX).
 */
export function defaultCountryFrom(locale: string): string | null {
  const segments = locale.split(/[-_]/);
  // Ignore index 0 (language); only look at what follows.
  for (let i = 1; i < segments.length; i++) {
    const seg = segments[i];
    if (/^[A-Za-z]{2}$/.test(seg)) {
      const code = seg.toUpperCase();
      if (isCountryCode(code)) return code;
      // Not a valid country — keep scanning (e.g. `en-Latn-US`).
    }
  }
  return null;
}
