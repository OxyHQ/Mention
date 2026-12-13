/**
 * The country Cloudflare places the reader's address in (`CF-IPCountry`, ISO 3166-1 alpha-2).
 * The header reaches this function only when it is proven (`middleware/bloomEdgeIdentity.ts`
 * removes it otherwise): a request that crossed Mention's own zone, where Cloudflare sets it and
 * replaces any value the client sent, or a page the Bloom web's edge Worker asks for, which carries
 * the READER's country instead of the Worker's. Its `XX` (unknown) and `T1` (Tor) are no country.
 *
 * Read for the Plus checkout's billing country (a suggestion: the payer can choose another) and for
 * the film catalog's geo-blocking (`services/watch/filmCatalog.ts`).
 */
export function readerCountry(header: string | readonly string[] | undefined): string | null {
  const value = (Array.isArray(header) ? header[0] : header)?.trim().toUpperCase();
  if (!value || !/^[A-Z]{2}$/.test(value) || value === 'XX' || value === 'T1') return null;
  return value;
}
