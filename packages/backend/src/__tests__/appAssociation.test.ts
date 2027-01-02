/**
 * App Links / Universal Links gate (#1126).
 *
 * `/.well-known/assetlinks.json` and `/.well-known/apple-app-site-association`
 * used to fall through to the apex SPA proxy and come back `200 text/html`, so
 * neither Android nor iOS could verify `mention.earth`. This pins three things:
 * the documents are JSON from the backend, an unknown well-known path is a 404
 * and never reaches the SPA, and the ids in the documents are the ids the app
 * is actually built with (`packages/frontend/bloom.json`).
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import express, { type ErrorRequestHandler, type RequestHandler } from 'express';
import request from 'supertest';
import { describe, expect, it, mock } from 'bun:test';
import type { CreateAppDependencies } from '../app';
import { createApp } from '../app';
import type { AppRoutes } from '../appRoutes';
import {
  ANDROID_SIGNING_CERT_SHA256,
  MENTION_APP_ID,
  MENTION_NATIVE_APP_ID,
  MENTION_PLAY_STORE_URL,
  createAppAssociationRouter,
  getTheAppDestination,
} from '../routes/appAssociation.routes';
import {
  APPLE_PAY_DOMAIN_ASSOCIATION,
  APPLE_PAY_DOMAIN_ASSOCIATION_SHA256,
} from '../routes/applePayDomainAssociation';

import { config, parseRuntimeEnvironment } from '../config';

const APEX = 'mention.earth';

/** The React Native template debug keystore. Its private key is public. */
const RN_TEMPLATE_DEBUG_CERT =
  'FA:C6:17:45:DC:09:03:78:6F:B9:ED:E6:2A:96:2B:39:9F:73:48:F0:BB:6F:89:9B:83:32:66:75:91:03:3B:9C';

/** `app.id` of the Bloom app's manifest (a JSON file with comments): the package Android installs. */
function bloomAppId(): string | undefined {
  const manifest = readFileSync(path.resolve(__dirname, '../../../frontend/bloom.json'), 'utf8');
  return /"app"\s*:\s*\{[^}]*?"id"\s*:\s*"([^"]+)"/.exec(manifest)?.[1];
}

const passThrough: RequestHandler = (_req, _res, next) => next();
const errorHandler: ErrorRequestHandler = (_error, _req, res, _next) => {
  res.status(500).json({ error: 'test error' });
};

function createTestApp() {
  // Stands in for the real apex proxy: the shell Worker's SPA fallback answers
  // every path it is asked for with the HTML shell.
  const apexProxy = mock<RequestHandler>((req, res, next) => {
    if (req.headers.host !== APEX) return next();
    res.status(200).type('html').send('<!doctype html><div id="root"></div>');
  });
  const routes: AppRoutes = {
    health: passThrough,
    webTelemetry: passThrough,
    legacyRoot: passThrough,
    webfinger: passThrough,
    apRateLimiter: passThrough,
    actor: passThrough,
    federationContent: passThrough,
    media: passThrough,
    crowdSourceWebhook: passThrough,
    peableBoostWebhook: passThrough,
    peableTipsWebhook: passThrough,
    oxyAccountEvents: passThrough,
    oxyFileEvents: passThrough,
    mcpOAuth: passThrough,
    webShell: passThrough,
    apexProxy,
    publicApi: passThrough,
    requireAuth: passThrough,
    authenticatedApi: passThrough,
  };
  const deps: CreateAppDependencies = {
    frontendUrl: `https://${APEX}`,
    federationDomain: APEX,
    isAllowedOrigin: () => true,
    isApexHost: (req) => req.headers.host === APEX,
    isApexWebPlaneRequest: (req) => req.headers.host === APEX,
    getNodeinfoStatistics: mock().mockRejectedValue(new Error('none')),
    getNodeinfoLocalUsers: mock().mockRejectedValue(new Error('none')),
    logger: { debug: mock() },
    middleware: {
      requestObservability: passThrough,
      contentAccessScope: passThrough,
      rateLimiter: passThrough,
      bruteForceProtection: passThrough,
      globalErrorHandler: errorHandler,
    },
    routes,
  };
  return { app: createApp(deps), apexProxy };
}

describe('app association documents', () => {
  it('serves assetlinks.json on the apex as JSON, with no redirect and without the SPA', async () => {
    const { app, apexProxy } = createTestApp();
    const res = await request(app).get('/.well-known/assetlinks.json').set('Host', APEX);

    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/^application\/json\b/);
    expect(res.headers.location).toBeUndefined();
    expect(apexProxy).not.toHaveBeenCalled();
    expect(res.body).toEqual(
      [MENTION_APP_ID, MENTION_NATIVE_APP_ID].map((package_name) => ({
        relation: ['delegate_permission/common.handle_all_urls'],
        target: {
          namespace: 'android_app',
          package_name,
          sha256_cert_fingerprints: [...ANDROID_SIGNING_CERT_SHA256],
        },
      })),
    );
    expect(MENTION_NATIVE_APP_ID).toBe('org.mention.app');
  });

  it("serves Stripe's Apple Pay domain file on the apex, byte for byte, without the SPA", async () => {
    // https://stripe.com/files/apple-pay/apple-developer-merchantid-domain-association
    const STRIPE_FILE_SHA256 = '2de7b483319c713bf649352f7f158f1fedbda92f546bebfe576ae0a2d2c526c6';
    expect(APPLE_PAY_DOMAIN_ASSOCIATION_SHA256).toBe(STRIPE_FILE_SHA256);
    expect(createHash('sha256').update(APPLE_PAY_DOMAIN_ASSOCIATION).digest('hex')).toBe(
      STRIPE_FILE_SHA256,
    );

    const { app, apexProxy } = createTestApp();
    const res = await request(app)
      .get('/.well-known/apple-developer-merchantid-domain-association')
      .set('Host', APEX)
      .buffer(true)
      .parse((response, done) => {
        const chunks: Buffer[] = [];
        response.on('data', (chunk: Buffer) => chunks.push(chunk));
        response.on('end', () => done(null, Buffer.concat(chunks)));
      });

    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/^text\/plain\b/);
    expect(res.headers.location).toBeUndefined();
    expect(apexProxy).not.toHaveBeenCalled();
    expect(
      createHash('sha256')
        .update(res.body as Buffer)
        .digest('hex'),
    ).toBe(STRIPE_FILE_SHA256);
  });

  it('lists only well-formed fingerprints, and never the public React Native debug key', () => {
    expect(ANDROID_SIGNING_CERT_SHA256.length).toBeGreaterThan(0);
    for (const fingerprint of ANDROID_SIGNING_CERT_SHA256) {
      expect(fingerprint).toMatch(/^[0-9A-F]{2}(?::[0-9A-F]{2}){31}$/);
    }
    expect(ANDROID_SIGNING_CERT_SHA256).not.toContain(RN_TEMPLATE_DEBUG_CERT);
  });

  it('answers the AASA with JSON: the document when a Team ID is set, else a 404', async () => {
    const { app, apexProxy } = createTestApp();
    const res = await request(app).get('/.well-known/apple-app-site-association').set('Host', APEX);
    expect(res.headers['content-type']).toMatch(/^application\/json\b/);
    expect(apexProxy).not.toHaveBeenCalled();
    expect(res.status).toBe(config.appAssociation.appleTeamId ? 200 : 404);

    const configured = express().use(createAppAssociationRouter('ABCDE12345'));
    const aasa = await request(configured)
      .get('/.well-known/apple-app-site-association')
      .expect(200);
    expect(aasa.headers['content-type']).toMatch(/^application\/json\b/);
    expect(aasa.body.applinks.details).toEqual([
      expect.objectContaining({ appIDs: [`ABCDE12345.${MENTION_APP_ID}`] }),
    ]);
    // Backend-owned apex surfaces must stay in the browser; the catch-all is last.
    const components = aasa.body.applinks.details[0].components as Array<Record<string, unknown>>;
    expect(components.at(-1)).toEqual({ '/': '/*' });
    for (const excluded of ['/.well-known/*', '/ap/*', '/xrpc/*', '/media/*']) {
      expect(components).toContainEqual({ '/': excluded, exclude: true });
    }
  });

  it('uses configured app identities without removing the direct-install certificate', async () => {
    const previous = { ...config.appAssociation };
    const playFingerprint = Array.from({ length: 32 }, () => 'AB').join(':');
    try {
      config.appAssociation.appleTeamId = 'ABCDE12345';
      config.appAssociation.androidSigningCertSha256 = [playFingerprint, playFingerprint];
      const { app } = createTestApp();
      const apple = await request(app).get('/.well-known/apple-app-site-association').expect(200);
      expect(apple.body.applinks.details[0].appIDs).toEqual([`ABCDE12345.${MENTION_APP_ID}`]);
      const android = await request(app).get('/.well-known/assetlinks.json').expect(200);
      for (const entry of android.body) {
        expect(entry.target.sha256_cert_fingerprints).toEqual([
          ...ANDROID_SIGNING_CERT_SHA256,
          playFingerprint,
        ]);
      }
      expect(
        android.body.map((e: { target: { package_name: string } }) => e.target.package_name),
      ).toEqual([MENTION_APP_ID, MENTION_NATIVE_APP_ID]);
    } finally {
      Object.assign(config.appAssociation, previous);
    }
  });

  it('keeps whatever app identities are configured well formed, and never the public debug certificate', () => {
    // They are constants in `fixedEnvironment`, absent until the identifiers are
    // known; whatever is set there has to be one a store would issue.
    const { APPLE_TEAM_ID, ANDROID_APP_SIGNING_SHA256 } = parseRuntimeEnvironment({});
    if (APPLE_TEAM_ID !== undefined) expect(APPLE_TEAM_ID).toMatch(/^[A-Z0-9]{10}$/);
    for (const fingerprint of ANDROID_APP_SIGNING_SHA256) {
      expect(fingerprint).toMatch(/^[0-9A-F]{2}(?::[0-9A-F]{2}){31}$/);
      expect(fingerprint).not.toBe(RN_TEMPLATE_DEBUG_CERT);
    }
  });

  it('never lets an unknown /.well-known path fall through to the SPA shell', async () => {
    const { app, apexProxy } = createTestApp();
    const res = await request(app).get('/.well-known/does-not-exist').set('Host', APEX);
    expect(res.status).toBe(404);
    expect(res.headers['content-type']).toMatch(/^application\/json\b/);
    expect(apexProxy).not.toHaveBeenCalled();
  });

  it('names the package the app is built with', () => {
    expect(bloomAppId()).toBe(MENTION_NATIVE_APP_ID);
  });
});

describe('the one "get the app" link, /app', () => {
  const ANDROID =
    'Mozilla/5.0 (Linux; Android 16; Pixel 8 Pro) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36';
  const IPHONE =
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
  const DESKTOP =
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';

  it('sends an Android phone to the Play listing of the app it is built as', async () => {
    expect(MENTION_PLAY_STORE_URL).toBe(
      `https://play.google.com/store/apps/details?id=${bloomAppId()}`,
    );
    const { app, apexProxy } = createTestApp();
    const res = await request(app).get('/app').set('Host', APEX).set('User-Agent', ANDROID);
    expect(res.status).toBe(302);
    expect(res.headers.location).toBe(MENTION_PLAY_STORE_URL);
    expect(apexProxy).not.toHaveBeenCalled();
  });

  it("sends an iPhone and a computer to the web's home, with no query", async () => {
    const { app } = createTestApp();
    for (const agent of [IPHONE, DESKTOP]) {
      const res = await request(app).get('/app').set('Host', APEX).set('User-Agent', agent);
      expect(res.status).toBe(302);
      expect(res.headers.location).toBe(`https://${APEX}/`);
    }
  });

  it('is never kept: the answer depends on the device asking', async () => {
    const { app } = createTestApp();
    const res = await request(app).get('/app').set('Host', APEX).set('User-Agent', DESKTOP);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.headers.vary).toContain('User-Agent');
  });

  it('reads the device from the whole word Android only', () => {
    expect(getTheAppDestination(undefined, 'https://mention.org')).toBe('https://mention.org/');
    expect(getTheAppDestination('NotAndroidish', 'https://mention.org')).toBe(
      'https://mention.org/',
    );
    expect(getTheAppDestination(ANDROID, 'https://mention.org')).toBe(MENTION_PLAY_STORE_URL);
  });
});
