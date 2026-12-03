/**
 * App Links / Universal Links gate (#1126).
 *
 * `/.well-known/assetlinks.json` and `/.well-known/apple-app-site-association`
 * used to fall through to the apex SPA proxy and come back `200 text/html`, so
 * neither Android nor iOS could verify `mention.earth`. This pins three things:
 * the documents are JSON from the backend, an unknown well-known path is a 404
 * and never reaches the SPA, and the ids in the documents are the ids the app
 * is actually built with (`packages/frontend/app.config.js`).
 */
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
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
  createAppAssociationRouter,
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

interface ExpoIntentFilter {
  autoVerify?: boolean;
  data: Array<{ scheme: string; host: string }>;
}

function loadProductionAppConfig() {
  const require = createRequire(import.meta.url);
  const configPath = path.resolve(__dirname, '../../../frontend/app.config.js');
  const saved = { env: process.env.EXPO_PUBLIC_ENV, variant: process.env.APP_VARIANT };
  process.env.EXPO_PUBLIC_ENV = 'production';
  delete process.env.APP_VARIANT;
  try {
    const factory = require(configPath) as (config: unknown) => {
      expo: {
        ios: { bundleIdentifier: string; associatedDomains?: string[] };
        android: { package: string; intentFilters: ExpoIntentFilter[] };
      };
    };
    return factory({}).expo;
  } finally {
    if (saved.env === undefined) delete process.env.EXPO_PUBLIC_ENV;
    else process.env.EXPO_PUBLIC_ENV = saved.env;
    if (saved.variant !== undefined) process.env.APP_VARIANT = saved.variant;
  }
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

  it('validates optional signing configuration and refuses malformed or public debug certificates', () => {
    expect(
      parseRuntimeEnvironment({ APPLE_TEAM_ID: '', ANDROID_APP_SIGNING_SHA256: '' }),
    ).toMatchObject({ APPLE_TEAM_ID: undefined, ANDROID_APP_SIGNING_SHA256: [] });
    expect(
      parseRuntimeEnvironment({
        APPLE_TEAM_ID: 'ABCDE12345',
        ANDROID_APP_SIGNING_SHA256: ANDROID_SIGNING_CERT_SHA256[0].toLowerCase(),
      }),
    ).toMatchObject({
      APPLE_TEAM_ID: 'ABCDE12345',
      ANDROID_APP_SIGNING_SHA256: [...ANDROID_SIGNING_CERT_SHA256],
    });
    expect(() => parseRuntimeEnvironment({ APPLE_TEAM_ID: 'invalid.team' })).toThrow(
      'APPLE_TEAM_ID',
    );
    expect(() =>
      parseRuntimeEnvironment({ ANDROID_APP_SIGNING_SHA256: 'not-a-fingerprint' }),
    ).toThrow('ANDROID_APP_SIGNING_SHA256');
    expect(() =>
      parseRuntimeEnvironment({ ANDROID_APP_SIGNING_SHA256: RN_TEMPLATE_DEBUG_CERT }),
    ).toThrow('public React Native debug certificate');
  });

  it('never lets an unknown /.well-known path fall through to the SPA shell', async () => {
    const { app, apexProxy } = createTestApp();
    const res = await request(app).get('/.well-known/does-not-exist').set('Host', APEX);
    expect(res.status).toBe(404);
    expect(res.headers['content-type']).toMatch(/^application\/json\b/);
    expect(apexProxy).not.toHaveBeenCalled();
  });

  it('names the package and bundle id the app is built with, and verifies only hosts it serves', () => {
    const expo = loadProductionAppConfig();
    expect(expo.android.package).toBe(MENTION_APP_ID);
    expect(expo.ios.bundleIdentifier).toBe(MENTION_APP_ID);
    expect(expo.ios.associatedDomains).toEqual([`applinks:${APEX}`]);

    // Every https host in an autoVerify filter must serve our assetlinks.json.
    // This backend serves it for the apex only, so any other host (it once
    // claimed all of `https://oxy.so`) is a verification that cannot pass.
    const verifiedHttpsHosts = expo.android.intentFilters
      .filter((filter) => filter.autoVerify)
      .flatMap((filter) => filter.data)
      .filter((data) => data.scheme === 'https')
      .map((data) => data.host);
    expect(verifiedHttpsHosts).toEqual([APEX]);
  });
});
