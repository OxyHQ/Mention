import express from 'express';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { namedRoutePattern, requestObservability } from '../../middleware/requestObservability';
import { logger } from '../../utils/logger';
import { metrics } from '../../utils/metrics';

describe('requestObservability', () => {
  const app = express();
  app.use(requestObservability);
  app.get('/posts/:id', (_req, res) => res.status(200).json({ ok: true }));
  app.get(namedRoutePattern(/^\/p\/([^/]+)$/, '/p/:id'), (_req, res) => res.status(200).end());
  app.get('/health/ready', (req, res) => res.status(req.query.down ? 503 : 200).end());
  app.get('/', (_req, res) => res.status(200).type('html').send('<!DOCTYPE html>'));
  app.get('/u/:handle', (_req, res) => res.status(200).type('html').send('<!DOCTYPE html>'));
  app.get('/me', (req, _res, next) => {
    (req as typeof req & { user: { id: string } }).user = { id: 'oxy-user-1' };
    next();
  });
  app.get('/me', (_req, res) => res.status(200).json({ ok: true }));

  beforeEach(() => {
    metrics.reset();
    vi.clearAllMocks();
  });

  it('uses a route template and never records the concrete identifier', async () => {
    const concreteId = '65fdc8c8c8c8c8c8c8c8c8c8';
    const response = await request(app)
      .get(`/posts/${concreteId}`)
      .set('x-request-id', 'request-safe-123')
      .expect(200);

    expect(response.headers['x-request-id']).toBe('request-safe-123');
    expect(
      metrics.getSeries('http_request_duration_ms').find(
        ({ labels }) =>
          JSON.stringify(labels) ===
          JSON.stringify({
            method: 'GET',
            route: '/posts/:id',
            status: '2xx',
            client: 'human',
            route_group: 'api',
          }),
      )?.count,
    ).toBe(1);
    expect(logger.info).toHaveBeenCalledWith(
      'HTTP request completed',
      expect.objectContaining({ route: '/posts/:id', requestId: 'request-safe-123' }),
    );
    expect(JSON.stringify(vi.mocked(logger.info).mock.calls)).not.toContain(concreteId);
  });

  it('collapses unmatched paths instead of labeling attacker-controlled URLs', async () => {
    await request(app).get('/private-user-alice').expect(404);

    expect(
      metrics.getSeries('http_request_duration_ms').find(
        ({ labels }) =>
          JSON.stringify(labels) ===
          JSON.stringify({
            method: 'GET',
            route: '/unmatched',
            status: '4xx',
            client: 'human',
            route_group: 'api',
          }),
      )?.count,
    ).toBe(1);
  });

  it('reports a RegExp route under its name, not as unmatched', async () => {
    await request(app).get('/p/65fdc8c8c8c8c8c8c8c8c8c8').expect(200);

    expect(
      metrics
        .getSeries('http_request_duration_ms')
        .find(({ labels }) => labels.route === '/p/:id' && labels.status === '2xx')?.count,
    ).toBe(1);
  });

  it('measures the readiness probe but logs it only when it fails', async () => {
    await request(app).get('/health/ready').expect(200);
    expect(logger.info).not.toHaveBeenCalled();
    expect(
      metrics
        .getSeries('http_request_duration_ms')
        .find(({ labels }) => labels.route === '/health/ready')?.count,
    ).toBe(1);

    await request(app).get('/health/ready?down=1').expect(503);
    expect(logger.info).toHaveBeenCalledWith(
      'HTTP request completed',
      expect.objectContaining({ route: '/health/ready', statusCode: 503 }),
    );
  });

  /** The labels of the one request recorded since the last reset. */
  function recordedLabels() {
    const series = metrics.getSeries('http_request_duration_ms');
    expect(series).toHaveLength(1);
    return series[0]?.labels;
  }

  const BROWSER =
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

  describe('client', () => {
    it('labels a crawler by its User-Agent', async () => {
      await request(app)
        .get('/u/alice')
        .set(
          'User-Agent',
          'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)',
        )
        .expect(200);

      expect(recordedLabels()).toMatchObject({ client: 'crawler', route_group: 'web' });
      expect(logger.info).toHaveBeenCalledWith(
        'HTTP request completed',
        expect.objectContaining({ route: '/u/:handle', client: 'crawler', routeGroup: 'web' }),
      );
    });

    it('labels a browser as a person', async () => {
      await request(app).get('/u/alice').set('User-Agent', BROWSER).expect(200);

      expect(recordedLabels()).toMatchObject({ client: 'human', route_group: 'web' });
      expect(logger.info).toHaveBeenCalledWith(
        'HTTP request completed',
        expect.objectContaining({ client: 'human', routeGroup: 'web' }),
      );
    });

    it("labels a crawler by the edge's verified-bot header, whatever its User-Agent", async () => {
      await request(app)
        .get('/posts/65fdc8c8c8c8c8c8c8c8c8c8')
        .set('User-Agent', BROWSER)
        .set('x-verified-bot', '1')
        .expect(200);

      expect(recordedLabels()).toMatchObject({ client: 'crawler', route_group: 'api' });
    });

    it('labels a signed-in request as a person, whatever its User-Agent', async () => {
      await request(app).get('/me').set('User-Agent', 'ExampleBot/1.0').expect(200);

      expect(recordedLabels()).toMatchObject({ client: 'human', route_group: 'api' });
    });
  });

  describe('route group', () => {
    it('groups an HTML page as web and a JSON answer as api', async () => {
      await request(app).get('/u/alice').set('User-Agent', BROWSER).expect(200);
      expect(recordedLabels()).toMatchObject({ route: '/u/:handle', route_group: 'web' });

      metrics.reset();
      await request(app).get('/posts/65fdc8c8c8c8c8c8c8c8c8c8').set('User-Agent', BROWSER);
      expect(recordedLabels()).toMatchObject({ route: '/posts/:id', route_group: 'api' });
    });

    it('keeps the readiness probe and the uptime HEAD out of both', async () => {
      await request(app)
        .get('/health/ready')
        .set('User-Agent', 'ELB-HealthChecker/2.0')
        .expect(200);
      expect(recordedLabels()).toMatchObject({ client: 'human', route_group: 'probe' });

      metrics.reset();
      await request(app).head('/').expect(200);
      expect(recordedLabels()).toMatchObject({ method: 'HEAD', route: '/', route_group: 'probe' });

      metrics.reset();
      await request(app).get('/').set('User-Agent', BROWSER).expect(200);
      expect(recordedLabels()).toMatchObject({ method: 'GET', route: '/', route_group: 'web' });
    });
  });
});
