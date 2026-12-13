import type { Request, Response } from 'express';
import { readerCountry } from '../utils/readerCountry';

/** `GET /plus/billing-country`: `{ country }`, the reader's country or null; private, never cached. */
export function getPlusBillingCountry(req: Request, res: Response): void {
  res
    .set('Cache-Control', 'private, no-store')
    .json({ country: readerCountry(req.headers['cf-ipcountry']) });
}
