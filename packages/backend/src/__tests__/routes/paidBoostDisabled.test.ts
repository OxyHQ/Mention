import type { HydratedPost } from '@mention/shared-types';
import { attachPromotionBalances } from '../../services/monetization/promotion/boostPot';
import { discloseBoosts } from '../../services/monetization/promotion/disclosure';
import express, { type RequestHandler } from 'express';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';

vi.mock('../../config', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../config')>();
  return {
    ...actual,
    MtnConfig: {
      ...actual.MtnConfig,
      promotion: { ...actual.MtnConfig.promotion, enabled: false },
    },
  };
});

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

  it('omits the post fields when the code default is rolled back', async () => {
    const post = { id: 'plain-post' } as HydratedPost;
    await attachPromotionBalances([post], 'viewer');
    await discloseBoosts([post]);
    expect(post.promotionBalance).toBeUndefined();
    expect(post.paidPromotion).toBeUndefined();
  });

  it('keeps the organic source registry and ranking signals unchanged', () => {
    const registry = new FeedModuleRegistry();
    registerAllModules(registry);
    expect(registry.has('promotion')).toBe(false);
    expect(RANKING_SIGNALS.map((signal) => signal.id)).not.toContain('promotion');
    expect(forYouDefinition.sources.map((source) => source.module)).not.toContain('promotion');
    expect(forYouDefinition.signals.map((signal) => signal.module)).not.toContain('promotion');
  });
});
