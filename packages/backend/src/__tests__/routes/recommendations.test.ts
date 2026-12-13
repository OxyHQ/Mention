import express from 'express';
import request from 'supertest';
import { expect, it, vi } from 'vitest';
import router from '../../routes/recommendations';
import { recommendationService } from '../../services/feed/RecommendationService';

vi.mock('../../services/feed/RecommendationService', () => ({
  recommendationService: { getRecommendations: vi.fn(async () => ({ recommendations: [] })) },
  MAX_RECOMMENDATION_OFFSET: 1000,
  RecommendationsUnavailableError: class extends Error {},
}));
vi.mock('../../utils/oxyHelpers', () => ({
  createForegroundOxyProfileClient: () => undefined,
  createScopedOxyClient: () => undefined,
}));

it('rejects delegated personalization before doing any ranking work, while preserving anonymous discovery', async () => {
  const app = express();
  app.use(
    '/delegated',
    (req, _res, next) => {
      Object.assign(req, { user: { id: 'viewer' }, mcp: { activeUserId: 'viewer' } });
      next();
    },
    router,
  );
  app.use('/public', router);
  const denied = await request(app).get('/delegated').expect(403);
  expect(denied.body.code).toBe('SERVICE_DELEGATION_NOT_AUTHORIZED');
  expect(denied.headers['retry-after']).toBeUndefined();
  expect(recommendationService.getRecommendations).not.toHaveBeenCalled();
  await request(app).get('/public').expect(200);
  expect(recommendationService.getRecommendations).toHaveBeenCalledTimes(1);
});
