import type { HydratedPost } from '@mention/shared-types';
import { MtnConfig, parseRuntimeEnvironment } from '../../config';
import { attachPromotionBalances } from '../../services/monetization/promotion/boostPot';
import express, { type RequestHandler } from 'express';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';

vi.mock('../../utils/oxyHelpers', () => ({
  getServiceOxyClient: vi.fn(() => ({})),
  createScopedOxyClient: vi.fn(() => ({})),
}));

import { createAppRoutes } from '../../appRoutes';
import { forYouDefinition } from '../../mtn/feed/definitions/presets';
import { FeedModuleRegistry, registerAllModules } from '../../mtn/feed/engine';
import { RANKING_SIGNALS } from '../../services/feed/ranking/signals/registry';

describe('paid Boost is disabled', () => {
  it('returns 404 for every former endpoint before required authentication', async () => {
    const authenticate: RequestHandler = (_req, res) => {
      res.sendStatus(401);
    };
    const routes = createAppRoutes({
      oxy: { middleware: { auth: () => authenticate } } as unknown as Parameters<
        typeof createAppRoutes
      >[0]['oxy'],
      optionalAuth: (_req, _res, next) => next(),
    });
    const app = express();
    app.use(express.json(), routes.publicApi);
    app.use(routes.requireAuth, routes.authenticatedApi);

    const post = '/posts/00000000-0000-4000-8000-000000000001';
    const api = request(app);
    const responses = await Promise.all([
      api.get(`${post}/boost?currency=EUR`),
      api.post(`${post}/boost/contributions`).send({ amount: 5, currency: 'EUR' }),
      api.delete('/posts/boost/contributions/00000000-0000-4000-8000-000000000002'),
      api.post(`${post}/boost/remove`),
      api.get(`${post}/boost/checkout`),
      api.get(`${post}/promotion/why`),
      api.get('/posts/boost/contributions/withdrawable'),
      api.post('/posts/boost/contributions/00000000-0000-4000-8000-000000000002/withdrawal'),
      api.get('/transparency/boosts'),
    ]);

    for (const response of responses) {
      expect(response.status).toBe(404);
      expect(response.body).toEqual({ message: 'Not found' });
    }
  });

  it('defaults both environment switches off and omits the post fields', async () => {
    expect(parseRuntimeEnvironment({})).toMatchObject({
      BOOST_ENABLED: false,
      BOOST_LABEL_ENABLED: false,
    });
    expect(parseRuntimeEnvironment({ BOOST_ENABLED: 'true' })).toMatchObject({
      BOOST_ENABLED: true,
      BOOST_LABEL_ENABLED: false,
    });
    const post = { id: 'plain-post' } as HydratedPost;
    await attachPromotionBalances([post], 'viewer');
    expect(post.promotionBalance).toBeUndefined();
    expect(post.paidPromotion).toBeUndefined();
  });

  it('keeps the organic source registry and ranking signals unchanged', () => {
    expect(Reflect.set(MtnConfig.promotion, 'enabled', true)).toBe(false);
    expect(MtnConfig.promotion.enabled).toBe(false);

    const registry = new FeedModuleRegistry();
    registerAllModules(registry);
    expect(registry.has('promotion')).toBe(false);
    expect(RANKING_SIGNALS.map((signal) => signal.id)).not.toContain('promotion');
    expect(forYouDefinition.sources.map((source) => source.module)).not.toContain('promotion');
    expect(forYouDefinition.signals.map((signal) => signal.module)).not.toContain('promotion');
  });
});
