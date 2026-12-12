import { Router } from 'express';
import { config } from '../config';
import { feedIPRateLimiter } from '../middleware/security';
import {
  endAtCurrent,
  faircoinHistory,
  isHistoryRange,
  RANGE_SOURCES,
} from '../services/faircoin/faircoinHistory';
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
  history = faircoinHistory,
}: {
  market?: Pick<typeof faircoinMarket, 'read'>;
  history?: Pick<typeof faircoinHistory, 'read'>;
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

  /**
   * GET /api/faircoin/market/history?range=1d|1w|1m|1y|all: FAIR's USD price over the range, oldest first, at most
   * 200 points, ending at the market's current price (`{ history: { range, points: [{ at, usd, volumeUsd }],
   * hasVolume, updatedAt } }`). Kept at the edge as long as the server keeps the range: a minute for a day, up to
   * an hour for a year. `?at=` is read by nobody here, as on `/market`.
   */
  router.get('/market/history', async (req, res) => {
    const range = req.query.range;
    if (!isHistoryRange(range)) {
      res.set('Cache-Control', 'no-store');
      res.status(400).json({ error: 'range must be one of 1d, 1w, 1m, 1y, all' });
      return;
    }
    const [read, current] = await Promise.all([history.read(range), market.read()]);
    if (!read) {
      res.set('Cache-Control', 'no-store');
      res.status(503).json({ error: 'The FairCoin price history is not available right now' });
      return;
    }
    const seconds = Math.round(RANGE_SOURCES[range].freshMs / 1000);
    res.set('Cache-Control', `public, max-age=${seconds}, s-maxage=${seconds}`);
    res.json({
      history: endAtCurrent(
        read,
        current ? { at: current.updatedAt, usd: current.price.USD } : null,
      ),
    });
  });

  return router;
}

export default createFaircoinRouter();
