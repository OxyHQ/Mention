import { describe, expect, it } from 'bun:test';
import {
  createFaircoinMarketReader,
  ECB_DAILY_URL,
  EXPLORER_BASE_URL,
  parsePrice,
  parseReferenceRate,
  parseStats,
} from '../faircoinMarket';

// The Explorer's live shapes (2026-12-12) and the ECB's daily XML.
const PRICE = {
  price: 0.4908275003129989,
  change24h: -3.25,
  volume24h: null,
  liquidityUsd: 2454.137501565,
  marketCapUsd: null,
  source: 'wfair-base',
  updatedAt: '2026-12-12T07:09:34.813Z',
};
const STATS = {
  stats: {
    blockHeight: 277828,
    totalSupply: 7778270,
    circulatingSupply: 7778270,
    masternodeCount: 11,
    phase: 'PoS',
  },
  network: 'mainnet',
};
const ECB = `<gesmes:Envelope><Cube><Cube time='2026-12-11'><Cube currency='USD' rate='1.1000'/><Cube currency='JPY' rate='160.1'/></Cube></Cube></gesmes:Envelope>`;
const DAY = Date.parse('2026-12-12T08:00:00Z');

function explorer(overrides: Partial<Record<string, () => Response>> = {}) {
  const asked: string[] = [];
  const fetchImpl = (async (input: string | URL | Request) => {
    const url = String(input);
    asked.push(url);
    const answer =
      overrides[url] ??
      (() => {
        if (url === `${EXPLORER_BASE_URL}/api/price`) return Response.json(PRICE);
        if (url === `${EXPLORER_BASE_URL}/api/stats?network=mainnet`) return Response.json(STATS);
        if (url === ECB_DAILY_URL) return new Response(ECB);
        return new Response('not found', { status: 404 });
      });
    return answer();
  }) as typeof fetch;
  return { asked, fetchImpl };
}

describe('the Explorer and ECB shapes', () => {
  it('reads the price with its change, and refuses one without a positive price or a time', () => {
    expect(parsePrice(PRICE)).toMatchObject({
      usd: PRICE.price,
      change24h: -3.25,
      marketCapUsd: null,
    });
    expect(() => parsePrice({ ...PRICE, price: 0 })).toThrow();
    expect(() => parsePrice({ ...PRICE, updatedAt: 'later' })).toThrow();
  });

  it('reads the stats, and refuses them without a height or a supply', () => {
    expect(parseStats(STATS)).toEqual({
      blockHeight: 277828,
      circulatingSupply: 7778270,
      totalSupply: 7778270,
      masternodeCount: 11,
    });
    expect(() => parseStats({ stats: { blockHeight: 1 } })).toThrow();
  });

  it('reads the USD per EUR rate of the day', () => {
    expect(parseReferenceRate(ECB)).toEqual({
      usdPerEur: 1.1,
      observedAt: Date.parse('2026-12-11T15:00:00Z'),
    });
    expect(() => parseReferenceRate('<Cube/>')).toThrow();
  });
});

// The shared cache's own behaviour (fresh for a minute, the last good copy while a source fails) is utils/cache.ts's,
// tested there; here every read computes.
const uncached = {
  getOrComputeConfirmed: <T>(_key: string, compute: () => Promise<T>) => compute(),
};
const reader = (fetchImpl: typeof fetch, now = DAY) =>
  createFaircoinMarketReader({
    fetchImpl,
    now: () => now,
    marketCache: uncached,
    rateCache: uncached,
  });

describe('createFaircoinMarketReader', () => {
  it('answers the market in USD and EUR, its market cap the price times the supply', async () => {
    const { asked, fetchImpl } = explorer();
    expect(await reader(fetchImpl).read()).toEqual({
      symbol: 'FAIR',
      name: 'FairCoin',
      price: { USD: PRICE.price, EUR: PRICE.price / 1.1 },
      change24h: -3.25,
      marketCapUsd: PRICE.price * 7778270,
      volume24hUsd: null,
      liquidityUsd: 2454.137501565,
      circulatingSupply: 7778270,
      totalSupply: 7778270,
      blockHeight: 277828,
      masternodeCount: 11,
      updatedAt: '2026-12-12T07:09:34.813Z',
    });
    expect(asked.every((url) => url.startsWith(EXPLORER_BASE_URL) || url === ECB_DAILY_URL)).toBe(
      true,
    );
  });

  it('keeps the price when the stats or the rate cannot be read', async () => {
    const { fetchImpl } = explorer({
      [`${EXPLORER_BASE_URL}/api/stats?network=mainnet`]: () =>
        new Response('down', { status: 502 }),
      [ECB_DAILY_URL]: () => new Response('down', { status: 503 }),
    });
    expect(await reader(fetchImpl).read()).toMatchObject({
      price: { USD: PRICE.price, EUR: null },
      circulatingSupply: null,
      marketCapUsd: null,
    });
  });

  it('has no market while the Explorer cannot price FAIR, and no EUR without a fresh rate', async () => {
    const down = explorer({
      [`${EXPLORER_BASE_URL}/api/price`]: () => new Response('', { status: 500 }),
    });
    expect(await reader(down.fetchImpl).read()).toBeNull();

    const { fetchImpl } = explorer();
    const market = await reader(fetchImpl, DAY + 7 * 24 * 60 * 60_000).read();
    expect(market?.price).toEqual({ USD: PRICE.price, EUR: null });
  });
});

describe('refresh', () => {
  it('reads the Explorer and keeps the market as the cached one', async () => {
    const { fetchImpl } = explorer();
    const kept: unknown[] = [];
    const cache = {
      ...uncached,
      set: async (_key: string, value: unknown) => void kept.push(value),
    };
    const market = await createFaircoinMarketReader({
      fetchImpl,
      now: () => DAY,
      marketCache: cache,
      rateCache: uncached,
    }).refresh();
    expect(kept).toEqual([market]);
    expect(market.price.USD).toBe(PRICE.price);
  });
});
