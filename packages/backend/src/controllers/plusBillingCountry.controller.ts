import type { Request, Response } from 'express';

/**
 * The country Cloudflare places the reader's address in (`CF-IPCountry`, ISO 3166-1 alpha-2), for the
 * Plus checkout's billing country: it is the reader's own country before they choose one, never a
 * fixed default. Cloudflare sets the header on every request that reaches this API through its edge
 * and replaces any value the client sent; its `XX` (unknown) and `T1` (Tor) are no country.
 *
 * A suggestion only: the payer can choose another country, and the tax is Peable's, from the country
 * the checkout is started with.
 */
export function readerCountry(header: string | string[] | undefined): string | null {
  const value = (Array.isArray(header) ? header[0] : header)?.trim().toUpperCase();
  if (!value || !/^[A-Z]{2}$/.test(value) || value === 'XX' || value === 'T1') return null;
  return value;
}

/** `GET /plus/billing-country`: `{ country }`, the reader's country or null; private, never cached. */
export function getPlusBillingCountry(req: Request, res: Response): void {
  res
    .set('Cache-Control', 'private, no-store')
    .json({ country: readerCountry(req.headers['cf-ipcountry']) });
}
