import { GEMIES_SDK_CSP } from '@gemies/server/csp';
import express, { type ErrorRequestHandler, type RequestHandler } from 'express';
import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as z from 'zod';
import type { CreateAppDependencies } from '../app';
import type { AppRoutes } from '../appRoutes';
import { resolveMentionSoftwareVersion } from '../services/federation/mentionSoftwareVersion';

/** The NodeInfo 2.0 fields this route is required to satisfy. */
const nodeInfo20 = z
  .object({
    version: z.literal('2.0'),
    software: z
      .object({
        name: z.string().regex(/^[a-z0-9-]+$/),
        version: z.string().min(1),
      })
      .strict(),
    protocols: z.array(z.string().min(1)).min(1),
    services: z
      .object({
        inbound: z.array(z.string()),
        outbound: z.array(z.string()),
      })
      .strict(),
    usage: z
      .object({
        users: z
          .object({
            total: z.number().int().nonnegative().optional(),
            activeMonth: z.number().int().nonnegative().optional(),
            activeHalfyear: z.number().int().nonnegative().optional(),
          })
          .strict(),
        localPosts: z.number().int().nonnegative().optional(),
        localComments: z.number().int().nonnegative().optional(),
      })
      .strict(),
    openRegistrations: z.boolean(),
    metadata: z.record(z.string(), z.unknown()),
  })
  .strict();

/** 2.1 is 2.0 plus where the software lives. */
const nodeInfo21 = nodeInfo20.extend({
  version: z.literal('2.1'),
  software: nodeInfo20.shape.software.extend({
    repository: z.url(),
    homepage: z.url(),
  }),
});

const passThrough: RequestHandler = (_req, _res, next) => next();
const errorHandler: ErrorRequestHandler = (_error, _req, res, _next) => {
  res.status(500).json({ error: 'test error' });
};

function routerWith(path: string, body: string): RequestHandler {
  const router = express.Router();
  router.get(path, (_req, res) => res.status(200).send(body));
  return router;
}

function createRoutes(): AppRoutes {
  const apexProxy: RequestHandler = (req, res, next) => {
    if (req.headers.host === 'mention.earth') {
      res.status(200).send('apex');
      return;
    }
    next();
  };

  return {
    health: routerWith('/health/live', 'live'),
    webTelemetry: passThrough,
    legacyRoot: passThrough,
    webfinger: routerWith('/webfinger', 'federation'),
    apRateLimiter: passThrough,
    actor: routerWith('/users/alice', 'actor'),
    federationContent: passThrough,
    media: passThrough,
    crowdSourceWebhook: passThrough,
    peableBoostWebhook: passThrough,
    peableTipsWebhook: passThrough,
    oxyAccountEvents: passThrough,
    oxyFileEvents: passThrough,
    mcpOAuth: passThrough,
    webShell: routerWith('/@alice', 'web-shell'),
    apexProxy,
    publicApi: routerWith('/feed', 'api'),
    requireAuth: passThrough,
    authenticatedApi: passThrough,
  };
}

function createDependencies(): CreateAppDependencies {
  return {
    frontendUrl: 'https://mention.earth',
    federationDomain: 'mention.earth',
    isAllowedOrigin: () => true,
    isApexHost: (req) => req.headers.host === 'mention.earth',
    isApexWebPlaneRequest: (req) => req.headers.host === 'mention.earth',
    getNodeinfoStatistics: vi.fn().mockRejectedValue(new Error('none')),
    getNodeinfoLocalUsers: vi.fn().mockRejectedValue(new Error('none')),
    logger: { debug: vi.fn() },
    middleware: {
      requestObservability: passThrough,
      contentAccessScope: passThrough,
      rateLimiter: passThrough,
      bruteForceProtection: passThrough,
      globalErrorHandler: errorHandler,
    },
    routes: createRoutes(),
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('createApp', () => {
  it('observes public, federation and rejected private requests without a dashboard connection', async () => {
    const { createApp } = await import('../app');
    const deps = createDependencies();
    const responses: Array<{ path: string; status: number }> = [];
    deps.middleware.activity = (req, res, next) => {
      const path = req.path;
      res.once('finish', () => responses.push({ path, status: res.statusCode }));
      next();
    };
    deps.routes.requireAuth = (_req, res) => {
      res.sendStatus(401);
    };
    const app = createApp(deps);
    await request(app).get('/feed').set('Host', 'api.mention.earth').expect(200);
    await request(app).get('/.well-known/webfinger').set('Host', 'mention.earth').expect(200);
    await request(app).get('/private-request').set('Host', 'api.mention.earth').expect(401);
    expect(responses).toEqual([
      { path: '/feed', status: 200 },
      { path: '/.well-known/webfinger', status: 200 },
      { path: '/private-request', status: 401 },
    ]);
    // The first test of the file pays the cold import of the whole app graph, which
    // exceeds the 5 s default on a loaded CI shard.
  }, 30_000);

  it('imports and creates the app without connections, timers, sockets, or listen', async () => {
    vi.resetModules();
    const intervalSpy = vi.spyOn(globalThis, 'setInterval');
    const timeoutSpy = vi.spyOn(globalThis, 'setTimeout');
    const listenSpy = vi.spyOn(express.application, 'listen');
    // The store this asserts about is POSTGRES: constructing the app must open
    // nothing, whichever store the app has.
    const postgres = await import('../db/postgres');
    const redis = await import('../utils/redis');
    const storeConnectSpy = vi.spyOn(postgres, 'connectPostgres');
    const redisClientSpy = vi.spyOn(redis, 'getRedisClient');
    const { createApp } = await import('../app');

    const deps = createDependencies();
    const app = createApp(deps);

    expect(app).toBeDefined();
    expect(app.get('io')).toBeUndefined();
    expect(intervalSpy).not.toHaveBeenCalled();
    expect(timeoutSpy).not.toHaveBeenCalled();
    expect(listenSpy).not.toHaveBeenCalled();
    expect(storeConnectSpy).not.toHaveBeenCalled();
    expect(redisClientSpy).not.toHaveBeenCalled();
    expect(deps.getNodeinfoStatistics).not.toHaveBeenCalled();
  });

  it('runs the edge identity before every other middleware', async () => {
    const { createApp } = await import('../app');
    const deps = createDependencies();
    const order: string[] = [];
    deps.middleware.edgeIdentity = (req, _res, next) => {
      order.push('edgeIdentity');
      req.headers['x-edge-seen'] = '1';
      next();
    };
    deps.middleware.activity = (req, _res, next) => {
      order.push(`activity:${req.headers['x-edge-seen'] ?? ''}`);
      next();
    };
    deps.middleware.requestObservability = (_req, _res, next) => {
      order.push('requestObservability');
      next();
    };
    await request(createApp(deps)).get('/health/live').expect(200, 'live');
    expect(order).toEqual(['edgeIdentity', 'activity:1', 'requestObservability']);
  });

  it('lets the handle host answer its hosts before any route, after request observability', async () => {
    const { createApp } = await import('../app');
    const deps = createDependencies();
    const order: string[] = [];
    deps.middleware.requestObservability = (_req, _res, next) => {
      order.push('requestObservability');
      next();
    };
    deps.middleware.handleHost = (req, res, next) => {
      order.push('handleHost');
      if (req.headers.host === 'nate.mention.earth') {
        res.redirect(301, 'https://mention.org/@nate');
        return;
      }
      next();
    };
    await request(createApp(deps))
      .get('/health/live')
      .set('Host', 'nate.mention.earth')
      .expect(301)
      .expect('Location', 'https://mention.org/@nate');
    await request(createApp(deps)).get('/health/live').expect(200, 'live');
    expect(order).toEqual([
      'requestObservability',
      'handleHost',
      'requestObservability',
      'handleHost',
    ]);
  });

  it('serves health without runtime bootstrap', async () => {
    const { createApp } = await import('../app');
    await request(createApp(createDependencies())).get('/health/live').expect(200, 'live');
  });

  it('keeps federation and web shell ahead of the apex proxy and API routers', async () => {
    const { createApp } = await import('../app');
    const app = createApp(createDependencies());

    await request(app)
      .get('/.well-known/webfinger')
      .set('Host', 'mention.earth')
      .expect(200, 'federation');
    await request(app).get('/ap/users/alice').set('Host', 'mention.earth').expect(200, 'actor');
    await request(app).get('/@alice').set('Host', 'mention.earth').expect(200, 'web-shell');
    await request(app).get('/feed').set('Host', 'mention.earth').expect(200, 'apex');
    await request(app).get('/feed').set('Host', 'api.mention.earth').expect(200, 'api');
  });

  it('applies bounded CORS and handles preflight before application routes', async () => {
    const { createApp } = await import('../app');

    const allowed = createDependencies();
    await request(createApp(allowed))
      .get('/feed')
      .set('Host', 'api.mention.earth')
      .set('Origin', 'https://client.example')
      .expect('Access-Control-Allow-Origin', 'https://client.example')
      .expect('Access-Control-Allow-Credentials', 'true')
      .expect('Cache-Control', /no-store/)
      .expect(200);

    const fallback = createDependencies();
    fallback.isAllowedOrigin = () => false;
    await request(createApp(fallback))
      .get('/feed')
      .set('Host', 'api.mention.earth')
      .set('Origin', 'https://untrusted.example')
      .expect('Access-Control-Allow-Origin', 'https://mention.earth')
      .expect(200);

    const noFallback = createDependencies();
    noFallback.isAllowedOrigin = () => false;
    delete noFallback.frontendUrl;
    const noFallbackResponse = await request(createApp(noFallback))
      .get('/feed')
      .set('Host', 'api.mention.earth')
      .set('Origin', 'https://untrusted.example')
      .expect(200);
    expect(noFallbackResponse.headers['access-control-allow-origin']).toBeUndefined();

    await request(createApp(createDependencies()))
      .options('/anything')
      .set('Host', 'api.mention.earth')
      .expect('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, PATCH, OPTIONS')
      .expect('Access-Control-Allow-Headers', /X-Mention-Expected-Viewer/i)
      .expect('Access-Control-Max-Age', '86400')
      .expect(204);
  });

  it('does not attach API no-store headers to federation or apex web-plane requests', async () => {
    const { createApp } = await import('../app');
    const app = createApp(createDependencies());

    for (const path of ['/ap/users/alice', '/.well-known/webfinger']) {
      const response = await request(app).get(path).set('Host', 'api.mention.earth');
      expect(response.headers['cache-control'] ?? '').not.toContain('no-store');
    }

    const apex = await request(app).get('/feed').set('Host', 'mention.earth').expect(200);
    expect(apex.headers['cache-control'] ?? '').not.toContain('no-store');
  });

  /**
   * Behind the ALB the socket peer is private; behind Cloudflare too, the ALB
   * appends Cloudflare's edge after the client. Every IP-keyed limiter reads
   * `req.ip`, so it must be the client in both shapes and never a forged entry.
   */
  it('resolves req.ip to the real client behind the ALB and Cloudflare', async () => {
    const { createApp } = await import('../app');
    const deps = createDependencies();
    const whoami = express.Router();
    whoami.get('/whoami', (req, res) => res.json({ ip: req.ip }));
    deps.routes.publicApi = whoami;
    const app = createApp(deps);
    const ipFor = async (forwardedFor: string) => {
      const response = await request(app)
        .get('/whoami')
        .set('Host', 'api.mention.earth')
        .set('X-Forwarded-For', forwardedFor)
        .expect(200);
      return (response.body as { ip: string }).ip;
    };

    // Grey (DNS only): the ALB appends the client.
    expect(await ipFor('203.0.113.7')).toBe('203.0.113.7');
    // Orange (proxied): Cloudflare appends the client, the ALB appends Cloudflare.
    expect(await ipFor('203.0.113.7, 172.70.1.2')).toBe('203.0.113.7');
    // A forged left-most entry is never believed, in either shape.
    expect(await ipFor('198.51.100.9, 203.0.113.7')).toBe('203.0.113.7');
    expect(await ipFor('198.51.100.9, 203.0.113.7, 172.70.1.2')).toBe('203.0.113.7');
  });

  it('bypasses API throttles only for the apex web plane', async () => {
    const { createApp } = await import('../app');
    const deps = createDependencies();
    const rateLimiter = vi.fn<RequestHandler>(passThrough);
    const bruteForceProtection = vi.fn<RequestHandler>(passThrough);
    deps.middleware.rateLimiter = rateLimiter;
    deps.middleware.bruteForceProtection = bruteForceProtection;
    const app = createApp(deps);

    await request(app).get('/feed').set('Host', 'mention.earth').expect(200, 'apex');
    expect(rateLimiter).not.toHaveBeenCalled();
    expect(bruteForceProtection).not.toHaveBeenCalled();

    await request(app).get('/feed').set('Host', 'api.mention.earth').expect(200, 'api');
    expect(rateLimiter).toHaveBeenCalledTimes(1);
    expect(bruteForceProtection).toHaveBeenCalledTimes(1);
  });

  /**
   * The CrowdSource webhook signature covers the bytes that arrived. `express.json`
   * consumes the stream and those bytes stop existing, so the mount ORDER is part of
   * the security property rather than a tidiness preference — and it is the kind of
   * thing a later refactor moves without noticing. This asserts what the middleware
   * actually observes: an unconsumed stream and no parsed body.
   */
  it('mounts the CrowdSource webhook ahead of the JSON body parser', async () => {
    const { createApp } = await import('../app');
    const deps = createDependencies();

    const webhook = express.Router();
    webhook.post('/crowdsource', (req, res) => {
      /**
       * Answered from SYNCHRONOUS facts first, deliberately.
       *
       * The obvious version of this test waits for `req.on('end')` — but when a parser
       * ran first the stream is already ended, `end` never fires again, and the failure
       * arrives as a five-second timeout that names nothing. A timeout is also the kind
       * of failure a later reader "fixes" by raising the limit. `req.body` and
       * `readableEnded` are both observable immediately and say exactly what happened.
       */
      const alreadyConsumed = req.readableEnded || req.body !== undefined;
      if (alreadyConsumed) {
        res.json({ parsedBodyType: typeof req.body, readableEnded: req.readableEnded });
        return;
      }

      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        res.json({
          parsedBodyType: typeof req.body,
          readableEnded: false,
          bytes: Buffer.concat(chunks).toString('utf8'),
        });
      });
    });
    deps.routes.crowdSourceWebhook = webhook;

    const app = createApp(deps);

    await request(app)
      .post('/webhooks/crowdsource')
      .set('Host', 'api.mention.earth')
      .set('Content-Type', 'application/json')
      .send('{"id":"evt_1"}')
      .expect(200, {
        // `undefined` is what proves no parser ran; an `object` here means
        // `express.json` consumed and replaced the signed bytes.
        parsedBodyType: 'undefined',
        readableEnded: false,
        bytes: '{"id":"evt_1"}',
      });
  });

  it('mounts the Oxy account-event webhook ahead of every body parser and auth layer', async () => {
    const { createApp } = await import('../app');
    const deps = createDependencies();
    const webhook = express.Router();
    webhook.post('/oxy/account-events', (req, res) => {
      // Synchronous facts only, for the reason the CrowdSource test above gives.
      res.json({ parsedBodyType: typeof req.body, readableEnded: req.readableEnded });
    });
    deps.routes.oxyAccountEvents = webhook;
    const requireAuth = vi.fn((_req: express.Request, res: express.Response) => {
      res.status(401).end();
    });
    deps.routes.requireAuth = requireAuth;

    const app = createApp(deps);

    await request(app)
      .post('/webhooks/oxy/account-events')
      .set('Host', 'api.mention.earth')
      .set('Content-Type', 'application/secevent+jwt')
      .send('a.b.c')
      .expect(200, { parsedBodyType: 'undefined', readableEnded: false });
    expect(requireAuth).not.toHaveBeenCalled();
  });

  it('mounts the Oxy file-event webhook ahead of every body parser and auth layer', async () => {
    const { createApp } = await import('../app');
    const deps = createDependencies();
    const webhook = express.Router();
    webhook.post('/oxy/files', (req, res) => {
      // The HMAC covers the bytes that arrived: a JSON parser ahead of this
      // route would have consumed them (`routes/oxyFileEvents.routes.ts`).
      res.json({ parsedBodyType: typeof req.body, readableEnded: req.readableEnded });
    });
    deps.routes.oxyFileEvents = webhook;
    const requireAuth = vi.fn((_req: express.Request, res: express.Response) => {
      res.status(401).end();
    });
    deps.routes.requireAuth = requireAuth;

    const app = createApp(deps);

    await request(app)
      .post('/webhooks/oxy/files')
      .set('Host', 'api.mention.earth')
      .set('Content-Type', 'application/json')
      .send('{"type":"file.deleted"}')
      .expect(200, { parsedBodyType: 'undefined', readableEnded: false });
    expect(requireAuth).not.toHaveBeenCalled();
  });

  it('captures raw JSON, reconstructs filter queries and handles nodeinfo failures', async () => {
    const { createApp } = await import('../app');
    const deps = createDependencies();
    const publicApi = express.Router();
    publicApi.post('/raw', (req, res) => {
      res.json({
        rawBody: (req as express.Request & { rawBody?: string }).rawBody,
      });
    });
    publicApi.get('/filters', (req, res) => {
      res.json(req.query);
    });
    deps.routes.publicApi = publicApi;
    const inbox = express.Router();
    inbox.post('/inbox', (req, res) => {
      res.json({ rawBody: (req as express.Request & { rawBody?: string }).rawBody });
    });
    deps.routes.actor = inbox;
    const app = createApp(deps);

    // Only an ActivityPub body keeps its raw bytes, for signature verification:
    // one addressed to the inboxes, or one declaring an ActivityPub media type.
    await request(app)
      .post('/ap/inbox')
      .set('Host', 'api.mention.earth')
      .send({ hello: 'world' })
      .expect(200, { rawBody: '{"hello":"world"}' });
    await request(app)
      .post('/raw')
      .set('Host', 'api.mention.earth')
      .set('Content-Type', 'application/activity+json')
      .send('{"hello":"world"}')
      .expect(200, { rawBody: '{"hello":"world"}' });
    await request(app)
      .post('/raw')
      .set('Host', 'api.mention.earth')
      .send({ hello: 'world' })
      .expect(200, {});

    const filters = await request(app)
      .get('/filters')
      .query({
        'filters[language]': 'es',
        'filters[visibility]': 'public',
        untouched: 'yes',
      })
      .set('Host', 'api.mention.earth')
      .expect(200);
    expect(filters.body.filters).toEqual({
      language: 'es',
      visibility: 'public',
    });
    expect(filters.body.untouched).toBe('yes');

    // The canonical web origin, not the federation domain this process serves.
    await request(createApp({ ...deps, frontendUrl: 'https://mention.org' }))
      .get('/.well-known/nodeinfo')
      .set('Host', 'api.mention.earth')
      .expect(200)
      .expect(({ body }) => {
        expect(body.links).toEqual(
          ['2.0', '2.1'].map((version) => ({
            rel: `http://nodeinfo.diaspora.software/ns/schema/${version}`,
            href: `https://mention.org/nodeinfo/${version}`,
          })),
        );
      });

    const stats = {
      measuredAt: Date.UTC(2026, 10, 2),
      local: { posts: 7, comments: 2, total: 9 },
      external: { posts: 3, comments: 1, total: 4 },
      combined: { posts: 10, comments: 3, total: 13 },
      externalActors: { count: 4, exact: false },
    };
    deps.getNodeinfoStatistics = vi.fn().mockResolvedValue(stats);
    deps.getNodeinfoLocalUsers = vi.fn().mockResolvedValue({
      total: 12,
      exact: true,
      computedAt: '2026-11-02T00:00:00.000Z',
      stale: false,
    });
    await request(createApp(deps))
      .get('/nodeinfo/2.0')
      .set('Host', 'api.mention.earth')
      .expect(200)
      .expect(({ body }) => {
        expect(nodeInfo20.parse(body)).toBeTruthy();
        // Standard usage is local only: 12 registered accounts, 7 posts, 2 comments.
        // The 4 remote actor records and the external posts stay in the extension.
        expect(body.usage).toEqual({ users: { total: 12 }, localPosts: 7, localComments: 2 });
        expect(body.usage.users.activeMonth).toBeUndefined();
        expect(body.usage.users.activeHalfyear).toBeUndefined();
        expect(body.metadata['so.oxy.mention.statistics'].standardFields).toBe('local');
        expect(body.metadata['so.oxy.mention.statistics'].version).toBe(4);
        expect(body.metadata['so.oxy.mention.statistics'].users.local.stale).toBe(false);
        expect(body.services).toEqual({ inbound: [], outbound: [] });
        expect(body.metadata['so.oxy.mention.statistics']).toMatchObject({
          posts: { local: 7, external: 3, combined: 10 },
          comments: { local: 2, external: 1, combined: 3 },
          externalActors: { count: 4, exact: false },
        });
      });

    deps.getNodeinfoStatistics = vi.fn().mockRejectedValue(new Error('database unavailable'));
    deps.getNodeinfoLocalUsers = vi.fn().mockRejectedValue(new Error('oxy unavailable'));
    await request(createApp(deps))
      .get('/nodeinfo/2.0')
      .set('Host', 'api.mention.earth')
      .expect(200)
      .expect('Cache-Control', 'public, max-age=60')
      .expect(({ body }) => {
        expect(nodeInfo20.parse(body)).toBeTruthy();
        // Unknown is not zero. Version still comes from the running build.
        expect(body.usage).toEqual({ users: {} });
        expect(body.software.version).toBe(
          resolveMentionSoftwareVersion({
            releaseVersion: process.env.MENTION_RELEASE_VERSION,
          }),
        );
        expect(body.metadata['so.oxy.mention.statistics']).toBeUndefined();
      });
    expect(deps.logger.debug).toHaveBeenCalledWith(
      'nodeinfo: statistics unavailable, omitting counts',
      expect.any(Error),
    );
  });

  it('reports the image release as software.version when no deployment manifest is set', async () => {
    const previous = process.env.MENTION_RELEASE_VERSION;
    process.env.MENTION_RELEASE_VERSION = '0123456789abcdef0123456789abcdef01234567';
    try {
      const { createApp } = await import('../app');
      const response = await request(createApp(createDependencies()))
        .get('/nodeinfo/2.0')
        .set('Host', 'mention.earth')
        .expect(200);
      expect(nodeInfo20.parse(response.body)).toBeTruthy();
      expect(response.body.software).toEqual({
        name: 'mention',
        version: '0123456789abcdef0123456789abcdef01234567',
      });
      const latest = await request(createApp(createDependencies()))
        .get('/nodeinfo/2.1')
        .set('Host', 'mention.earth')
        .expect(200);
      expect(nodeInfo21.parse(latest.body).software).toEqual({
        ...response.body.software,
        repository: 'https://github.com/OxyHQ/Mention',
        homepage: 'https://mention.org',
      });
      for (const body of [response.body, latest.body]) {
        expect(body.metadata).toEqual({
          nodeName: 'Mention',
          nodeDescription: 'Mention: a social network for the web, connected to the Fediverse',
        });
      }
    } finally {
      if (previous === undefined) delete process.env.MENTION_RELEASE_VERSION;
      else process.env.MENTION_RELEASE_VERSION = previous;
    }
  });

  it('serves the FediDB verification file as plain text without a redirect', async () => {
    const { createApp } = await import('../app');
    await request(createApp(createDependencies()))
      .get('/.well-known/fedidb-verification')
      .set('Host', 'mention.earth')
      .expect(200)
      .expect('Content-Type', /^text\/plain/)
      .expect('fedidb-verify=h5jrgk3yh6a5fttrucjovdmb6nynkbqbkruir8nh\n');
  });

  it('serves the Oxy domain proof as the bare token on mention.org', async () => {
    const { createApp } = await import('../app');
    await request(createApp(createDependencies()))
      .get('/.well-known/oxy-domain')
      .set('Host', 'mention.org')
      .expect(200)
      .expect('Content-Type', /^text\/plain/)
      .expect('29a04fe994c0ad9bf6938cd9f7d1676a');
  });

  it('compresses ordinary large responses but honors both opt-out paths', async () => {
    const { createApp } = await import('../app');
    const deps = createDependencies();
    const publicApi = express.Router();
    const largeBody = 'x'.repeat(4096);
    publicApi.get('/large', (_req, res) => res.type('text/plain').send(largeBody));
    publicApi.get('/media/proxy', (_req, res) => res.type('text/plain').send(largeBody));
    deps.routes.publicApi = publicApi;
    const app = createApp(deps);

    await request(app)
      .get('/large')
      .set('Host', 'api.mention.earth')
      .set('Accept-Encoding', 'gzip')
      .expect('Content-Encoding', 'gzip')
      .expect(200);

    const explicitlyDisabled = await request(app)
      .get('/large')
      .set('Host', 'api.mention.earth')
      .set('Accept-Encoding', 'gzip')
      .set('x-no-compression', '1')
      .expect(200);
    expect(explicitlyDisabled.headers['content-encoding']).toBeUndefined();

    const mediaProxy = await request(app)
      .get('/media/proxy')
      .set('Host', 'api.mention.earth')
      .set('Accept-Encoding', 'gzip')
      .expect(200);
    expect(mediaProxy.headers['content-encoding']).toBeUndefined();
  });

  it('states a referrer policy that still identifies this origin', async () => {
    // helmet's default is `no-referrer`, which sends nothing at all. That is not
    // a privacy win worth its cost here: the path never travels under either
    // policy, so the only difference is whether a third party learns the reader
    // came from Mention. Sending nothing made every outbound link look like
    // direct traffic to the site receiving it, and made YouTube refuse to embed
    // (error 153, ERROR_CODE_EMBEDDER_IDENTITY_MISSING_REFERRER).
    //
    // Pinned because the failure mode is silent: delete the option in `app.ts`
    // and helmet quietly restores `no-referrer` with nothing to notice.
    // Deliberately NOT `/health/live`: the health router is mounted ahead of
    // `createOxySecurityHeaders`, so it carries no security headers at all and
    // would assert nothing. Asserting `no-referrer` is absent is not enough
    // either — an endpoint outside the middleware satisfies that too.
    const { createApp } = await import('../app');
    const deps = createDependencies();
    const publicApi = express.Router();
    publicApi.get('/probe', (_req, res) => res.type('text/plain').send('probe'));
    deps.routes.publicApi = publicApi;

    const response = await request(createApp(deps))
      .get('/probe')
      .set('Host', 'api.mention.earth')
      .expect(200);

    expect(response.headers['referrer-policy']).toBe('strict-origin-when-cross-origin');
  });

  it('keeps window.opener for its own popups so the Oxy bridge can answer (oxy#2368)', async () => {
    // `same-origin` (helmet's default) severed the bridge popup's opener, so
    // sign-in never reached the browser's shared Oxy device.
    const { createApp } = await import('../app');
    const response = await request(createApp(createDependencies()))
      .get('/plus')
      .set('Host', 'mention.earth')
      .expect(200);
    expect(response.headers['cross-origin-opener-policy']).toBe('same-origin-allow-popups');
  });

  it('allows Peable checkout and hosted card fields on the actual apex document', async () => {
    const { createApp } = await import('../app');
    const response = await request(createApp(createDependencies()))
      .get('/plus')
      .set('Host', 'mention.earth')
      .expect(200);
    const policy = String(response.headers['content-security-policy']);
    const sources = (name: string) =>
      policy
        .split(';')
        .map((part) => part.trim())
        .find((part) => part.startsWith(`${name} `))
        ?.split(/\s+/)
        .slice(1);
    expect(sources('connect-src')).toContain('https://api.peable.to');
    expect(sources('connect-src')).toContain('https://api.stripe.com');
    expect(sources('script-src')).toContain('https://js.stripe.com');
    for (const origin of [
      'https://checkout.peable.to',
      'https://js.stripe.com',
      'https://hooks.stripe.com',
    ]) {
      expect(sources('frame-src')).toContain(origin);
    }
    for (const directive of ['connect-src', 'script-src', 'frame-src']) {
      expect(sources(directive)).not.toContain('*');
      expect(sources(directive)).not.toContain('https:');
      expect(sources(directive)).not.toContain('https://*.stripe.com');
    }
  });

  it('lets a page reach the alias API origin and its socket beside the API origin', async () => {
    const { createApp } = await import('../app');
    const connectSources = async (deps: CreateAppDependencies) => {
      const response = await request(createApp(deps))
        .get('/plus')
        .set('Host', 'mention.earth')
        .expect(200);
      return String(response.headers['content-security-policy'])
        .split(';')
        .map((part) => part.trim())
        .find((part) => part.startsWith('connect-src '))
        ?.split(/\s+/)
        .slice(1);
    };

    // One policy for every host: the header is not chosen by the request's Host.
    const deps = createDependencies();
    deps.apiAliasOrigins = ['https://api.mention.org'];
    const withAlias = await connectSources(deps);
    for (const origin of [
      'https://api.mention.earth',
      'wss://api.mention.earth',
      'https://api.mention.org',
      'wss://api.mention.org',
    ]) {
      expect(withAlias).toContain(origin);
    }

    // No aliases: exactly the API origin and its socket, as before.
    const without = await connectSources(createDependencies());
    expect(without).toContain('https://api.mention.earth');
    expect(without).toContain('wss://api.mention.earth');
    expect(
      without?.some((source) => {
        try {
          const { hostname } = new URL(source);
          return hostname === 'mention.org' || hostname.endsWith('.mention.org');
        } catch {
          return false;
        }
      }),
    ).toBe(false);
  });

  it('serves the production config with the mention.org API alias', async () => {
    const { config } = await import('../config');
    expect(config.web.apiAliasOrigins).toEqual(['https://api.mention.org']);
    expect(config.web.aliasOrigins).toEqual(['https://mention.org']);
    expect(config.federation.webfingerAliasDomains).toEqual(['mention.org']);
    // The canonical identity is untouched.
    expect(config.web.origin).toBe('https://mention.earth');
    expect(config.federation.domain).toBe('mention.earth');
  });

  it('allows the embedded Gemies client to reach only its exact API origin', async () => {
    const { createApp } = await import('../app');
    const deps = createDependencies();
    const publicApi = express.Router();
    publicApi.get('/probe', (_req, res) => res.type('text/plain').send('probe'));
    deps.routes.publicApi = publicApi;

    const response = await request(createApp(deps))
      .get('/probe')
      .set('Host', 'api.mention.earth')
      .expect(200);

    const policy = response.headers['content-security-policy'];
    expect(policy).toBeTypeOf('string');
    const connectSources = String(policy)
      .split(';')
      .find((directive) => directive.startsWith('connect-src '))
      ?.split(/\s+/)
      .slice(1);

    // Exact tokens, never substrings: everything the embedded Gemies SDK declares
    // (`@gemies/server/csp`) — its API, the voice call's socket, the avatar runtime.
    // The hosts are the SDK's own, never restated here.
    for (const source of GEMIES_SDK_CSP.connectSrc) expect(connectSources).toContain(source);
    expect(connectSources).not.toContain('https:');

    // Stickers animate on the web through WebAssembly: compiling it is allowed,
    // JavaScript `eval` is not.
    const scriptSources = String(policy)
      .split(';')
      .find((directive) => directive.startsWith('script-src '))
      ?.split(/\s+/)
      .slice(1);
    expect(scriptSources).toContain("'wasm-unsafe-eval'");
    // Ask Gemies' avatar runtime and voice worklets are modules from this exact
    // origin; never `blob:`, which would let any blob the page makes run as script.
    for (const source of GEMIES_SDK_CSP.scriptSrc) expect(scriptSources).toContain(source);
    expect(scriptSources).not.toContain('blob:');
    expect(scriptSources).not.toContain('https:');
    expect(scriptSources).not.toContain("'unsafe-eval'");
  });
});

describe('managed instance discovery and branding', () => {
  it('publishes only this process deployment and uses its own API in CSP', async () => {
    const { createApp } = await import('../app');
    const { managedMentionDeploymentSchema, publicDeploymentInfo } = await import(
      '@mention/shared-types/deployment'
    );
    const { default: example } = await import(
      '../../../shared-types/__tests__/fixtures/managed-deployment.json'
    );
    const deployment = managedMentionDeploymentSchema.parse(example);
    const dependencies = createDependencies();
    dependencies.deployment = publicDeploymentInfo(deployment);
    dependencies.federationDomain = 'social.alpha.example';
    dependencies.frontendUrl = deployment.publicBaseUrl;
    const app = createApp(dependencies);
    const discovery = await request(app)
      .get('/.well-known/mention-instance')
      .set('Host', 'api.beta.example')
      .set('X-Forwarded-Host', 'social.beta.example')
      .set('X-Tenant-Id', '22222222-2222-4222-8222-222222222222')
      .expect(200);
    expect(discovery.body).toEqual(publicDeploymentInfo(deployment));
    expect(discovery.text).not.toContain('admin-alpha');
    expect(discovery.text).not.toContain('member-alpha');
    expect(discovery.text).not.toContain(deployment.shellBaseUrl);
    expect(discovery.headers.vary).toContain('Origin');
    expect(discovery.headers['content-security-policy']).toContain(deployment.apiBaseUrl);
    expect(discovery.headers['content-security-policy']).toContain('wss://api.alpha.example');
    expect(discovery.headers['content-security-policy']).not.toContain('api.beta.example');

    const manifest = await request(app).get('/manifest.json').expect(200);
    expect(manifest.headers['content-type']).toContain('application/manifest+json');
    expect(manifest.body.name).toBe(deployment.branding.name);
    expect(manifest.body.theme_color).toBe(deployment.branding.accentColor);
    expect(manifest.body.icons[0].src).toBe(deployment.branding.iconUrl);
    expect(manifest.body.share_target.action).toBe('/compose');
    const nodeinfo = await request(app).get('/nodeinfo/2.0').expect(200);
    expect(nodeinfo.body.openRegistrations).toBe(false);
    expect(nodeinfo.body.software.version).toBe(deployment.release.version);
    expect(nodeInfo20.parse(nodeinfo.body)).toBeTruthy();
    expect(nodeinfo.body.metadata.sourceUrl).toBe(deployment.release.sourceUrl);
    // A managed deployment is its own node, not Mention's.
    expect(nodeinfo.body.metadata.nodeName).toBe(deployment.branding.name);
    const pointer = await request(app).get('/.well-known/nodeinfo').expect(200);
    expect(pointer.body.links[0].href).toBe('https://social.alpha.example/nodeinfo/2.0');
  });

  /**
   * `iconUrl` is OPTIONAL on the branding schema, so a real deployment can omit
   * it — and the manifest has to stay valid when it does. `icons: []` is the
   * honest answer: a manifest with no icons installs with the browser's own
   * fallback, whereas an entry whose `src` is `undefined` serialises to a
   * malformed icon that a user agent rejects, taking the whole manifest with it.
   */
  it('serves an installable manifest for a deployment that ships no icon', async () => {
    const { createApp } = await import('../app');
    const { managedMentionDeploymentSchema, publicDeploymentInfo } = await import(
      '@mention/shared-types/deployment'
    );
    const { default: example } = await import(
      '../../../shared-types/__tests__/fixtures/managed-deployment.json'
    );
    const { iconUrl: _omitted, ...brandingWithoutIcon } = example.branding;
    const deployment = managedMentionDeploymentSchema.parse({
      ...example,
      branding: brandingWithoutIcon,
    });
    expect(deployment.branding.iconUrl).toBeUndefined();

    const dependencies = createDependencies();
    dependencies.deployment = publicDeploymentInfo(deployment);
    dependencies.frontendUrl = deployment.publicBaseUrl;

    const manifest = await request(createApp(dependencies)).get('/manifest.json').expect(200);
    expect(manifest.headers['content-type']).toContain('application/manifest+json');
    expect(manifest.body.icons).toEqual([]);
    expect(manifest.body.name).toBe(deployment.branding.name);
    expect(manifest.body.theme_color).toBe(deployment.branding.accentColor);
  });
});
