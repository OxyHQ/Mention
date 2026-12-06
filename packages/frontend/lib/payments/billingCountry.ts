import { isCountryCode } from '@mention/shared-types/job';

/**
 * Derive a default billing country from a BCP-47 locale tag.
 *
 * Extracts the region subtag (e.g. 'en-US' → 'US', 'pt-BR' → 'BR',
 * 'en' → null, 'en-ZZ' → null) and only returns it if it is a valid
 * ISO 3166-1 alpha-2 code (member of COUNTRY_CODES, enforced by the
 * shared-types guard).
 */
export function defaultCountryFrom(locale: string): string | null {
  // BCP-47: first segment is language, second (if present) is region
  // e.g. 'en-US', 'es-ES', 'en', 'en-ZZ', 'pt-BR'
  const parts = locale.split('-');
  if (parts.length < 2) return null;
  const region = parts[1];
  if (region.length !== 2) return null;
  return isCountryCode(region) ? region.toUpperCase() : null;
}
