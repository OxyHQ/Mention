/**
 * The country Cloudflare places the reader's address in (`CF-IPCountry`, ISO 3166-1 alpha-2).
 * Cloudflare sets the header on every request that reaches this API through its edge and replaces
 * any value the client sent; its `XX` (unknown) and `T1` (Tor) are no country. A page the Bloom web's
 * edge Worker asks for carries the READER's country instead of the Worker's (`bloomEdgeIdentity`).
 *
 * Read for the Plus checkout's billing country (a suggestion: the payer can choose another) and for
 * the film catalog's geo-blocking (`services/watch/filmCatalog.ts`).
 */
export function readerCountry(header: string | string[] | undefined): string | null {
  const value = (Array.isArray(header) ? header[0] : header)?.trim().toUpperCase();
  if (!value || !/^[A-Z]{2}$/.test(value) || value === 'XX' || value === 'T1') return null;
  return value;
}
