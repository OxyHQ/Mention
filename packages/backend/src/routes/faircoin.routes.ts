import { Router } from 'express';
import { config } from '../config';
import { feedIPRateLimiter } from '../middleware/security';
import { faircoinMarket } from '../services/faircoin/faircoinMarket';

/**
 * FairCoin's market (`$FAIR`'s page, the right rail's price widget).
 *
 * PUBLIC ROUTE - No authentication required: the same answer for everyone, read by the server from the
 * FairCoin Explorer and kept a minute (`services/faircoin/faircoinMarket.ts`), so no client ever asks the
 * Explorer itself; the edge keeps it as long.
 */
export function createFaircoinRouter({
  market = faircoinMarket,
}: {
  market?: Pick<typeof faircoinMarket, 'read'>;
} = {}): Router {
  const router = Router();
  if (config.runtime.isProduction) router.use(feedIPRateLimiter);

  /**
   * GET /api/faircoin/market: the price (USD, EUR when the ECB's rate is fresh), 24 h change, supply and market data.
   * `?at=<updatedAt>` (a `faircoin:updated` notice's time) is read by nobody here: it makes the address new at the edge.
   */
  router.get('/market', async (_req, res) => {
    const current = await market.read();
    if (!current) {
      res.set('Cache-Control', 'no-store');
      res.status(503).json({ error: 'The FairCoin market is not available right now' });
      return;
    }
    res.set('Cache-Control', 'public, max-age=60, s-maxage=60');
    res.json({ market: current });
  });

  return router;
}

export default createFaircoinRouter();
