import { describe, expect, it } from 'bun:test';
import type { FaircoinMarket } from '@mention/shared-types';
import { createFaircoinMarketWatcher } from '../faircoinMarketWatcher';

const market = (usd: number, blockHeight: number, updatedAt: string): FaircoinMarket => ({
  symbol: 'FAIR',
  name: 'FairCoin',
  price: { USD: usd, EUR: usd / 1.1 },
  change24h: 0,
  marketCapUsd: usd * 7_778_270,
  volume24hUsd: null,
  liquidityUsd: 2454,
  circulatingSupply: 7_778_270,
  totalSupply: 7_778_270,
  blockHeight,
  masternodeCount: 11,
  updatedAt,
});

describe('createFaircoinMarketWatcher', () => {
  it('tells the clients only when what a reader sees changed', async () => {
    const reads = [
      market(0.49, 1, '2026-12-12T10:00:00.000Z'),
      market(0.49, 2, '2026-12-12T10:00:45.000Z'),
      market(0.5, 2, '2026-12-12T10:01:30.000Z'),
    ];
    const told: string[] = [];
    const watcher = createFaircoinMarketWatcher({
      market: { refresh: async () => reads.shift() as FaircoinMarket },
      notify: (updatedAt) => told.push(updatedAt),
      samples: { record: async () => {} },
    });
    await watcher.runOnce();
    await watcher.runOnce();
    await watcher.runOnce();
    // The first read, then the price's change; a new block alone is no news.
    expect(told).toEqual(['2026-12-12T10:00:00.000Z', '2026-12-12T10:01:30.000Z']);
  });

  it('tells nothing while the Explorer fails, and one read runs at a time', async () => {
    let calls = 0;
    const told: string[] = [];
    const kept: number[] = [];
    const watcher = createFaircoinMarketWatcher({
      market: {
        refresh: async () => {
          calls += 1;
          throw new Error('down');
        },
      },
      notify: (updatedAt) => told.push(updatedAt),
      samples: { record: async () => kept.push(1) },
    });
    await Promise.all([watcher.runOnce(), watcher.runOnce()]);
    expect(calls).toBe(1);
    expect(told).toEqual([]);
    expect(kept).toEqual([]);
  });

  it("keeps each read's price as a sample, at the time of the read", async () => {
    const kept: [number, number][] = [];
    let clock = 1_000;
    const watcher = createFaircoinMarketWatcher({
      market: { refresh: async () => market(0.49, 1, '2026-12-12T10:00:00.000Z') },
      notify: () => {},
      samples: { record: async (at, usd) => void kept.push([at, usd]) },
      now: () => clock,
    });
    await watcher.runOnce();
    clock = 46_000;
    await watcher.runOnce();
    expect(kept).toEqual([
      [1_000, 0.49],
      [46_000, 0.49],
    ]);
  });
});
