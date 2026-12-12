import { describe, expect, it } from 'bun:test';
import type { FaircoinHistory, FaircoinMarket } from '@mention/shared-types';
import express from 'express';
import request from 'supertest';
import { createFaircoinRouter } from '../../../routes/faircoin.routes';

const MARKET: FaircoinMarket = {
  symbol: 'FAIR',
  name: 'FairCoin',
  price: { USD: 0.49, EUR: 0.45 },
  change24h: 1.5,
  marketCapUsd: 3_811_352,
  volume24hUsd: null,
  liquidityUsd: 2454,
  circulatingSupply: 7_778_270,
  totalSupply: 7_778_270,
  blockHeight: 277_828,
  masternodeCount: 11,
  updatedAt: '2026-12-12T07:09:34.813Z',
};

const HISTORY: FaircoinHistory = {
  range: '1d',
  points: [
    { at: '2026-12-12T07:00:00.000Z', usd: 0.48, volumeUsd: null },
    { at: '2026-12-12T07:05:00.000Z', usd: 0.485, volumeUsd: null },
  ],
  hasVolume: false,
  updatedAt: '2026-12-12T07:05:00.000Z',
};

const app = (market: FaircoinMarket | null, history: FaircoinHistory | null = HISTORY) => {
  const asked: string[] = [];
  const router = createFaircoinRouter({
    market: { read: async () => market },
    history: {
      read: async (range) => {
        asked.push(range);
        return history && { ...history, range };
      },
    },
  });
  return Object.assign(express().use('/faircoin', router), { asked });
};

describe('GET /faircoin/market', () => {
  it('answers the market, kept a minute at the edge', async () => {
    const response = await request(app(MARKET)).get('/faircoin/market');
    expect(response.status).toBe(200);
    expect(response.headers['cache-control']).toBe('public, max-age=60, s-maxage=60');
    expect(response.body).toEqual({ market: MARKET });
  });

  it('is unavailable, and not cached, before the Explorer ever answered', async () => {
    const response = await request(app(null)).get('/faircoin/market');
    expect(response.status).toBe(503);
    expect(response.headers['cache-control']).toBe('no-store');
  });
});

describe('GET /faircoin/market/history', () => {
  it('answers the range ending at the current price, kept as long as the range', async () => {
    const server = app(MARKET);
    const response = await request(server).get('/faircoin/market/history?range=1d&at=x');
    expect(response.status).toBe(200);
    expect(response.headers['cache-control']).toBe('public, max-age=60, s-maxage=60');
    expect(server.asked).toEqual(['1d']);
    expect(response.body.history.points.map((p: { usd: number }) => p.usd)).toEqual([
      0.48, 0.485, 0.49,
    ]);
    expect(response.body.history.updatedAt).toBe(MARKET.updatedAt);
    expect(response.body.history.hasVolume).toBe(false);

    const year = await request(app(MARKET)).get('/faircoin/market/history?range=1y');
    expect(year.headers['cache-control']).toBe('public, max-age=3600, s-maxage=3600');
    expect(year.body.history.range).toBe('1y');
  });

  it('answers the history as it is without a market', async () => {
    const response = await request(app(null)).get('/faircoin/market/history?range=1w');
    expect(response.status).toBe(200);
    expect(response.body.history.points).toHaveLength(2);
  });

  it('refuses a range it does not know', async () => {
    for (const query of ['', '?range=24h', '?range=1d&range=1w']) {
      const response = await request(app(MARKET)).get(`/faircoin/market/history${query}`);
      expect(response.status).toBe(400);
      expect(response.headers['cache-control']).toBe('no-store');
    }
  });

  it('is unavailable, and not cached, while the Explorer has no history', async () => {
    const response = await request(app(MARKET, null)).get('/faircoin/market/history?range=all');
    expect(response.status).toBe(503);
    expect(response.headers['cache-control']).toBe('no-store');
  });
});
