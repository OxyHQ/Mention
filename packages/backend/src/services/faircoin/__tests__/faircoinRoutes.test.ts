import { describe, expect, it } from 'bun:test';
import type { FaircoinMarket } from '@mention/shared-types';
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

const app = (market: FaircoinMarket | null) =>
  express().use('/faircoin', createFaircoinRouter({ market: { read: async () => market } }));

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
