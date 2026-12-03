/**
 * WebFinger `resource` as an HTTPS actor id or profile URL of a local account
 * (RFC 7033: any URI), through the real engine router, the real alias wrapper and
 * the real handle-domain wrapper. Each URL form must answer the SAME JRD as the
 * `acct:` query for that account, and nothing remote is ever resolved.
 */
import express from 'express';
import request from 'supertest';
import { describe, expect, it } from 'bun:test';
import { createUrlBuilders } from '@oxy.so/federation';
import { createWebfingerRouter } from '@oxy.so/federation/node';
import { createFederationHandlePolicy } from '../connectors/activitypub/federationHandleDomain';
import { withWebfingerAliasDomains } from '../connectors/activitypub/webfingerAliasDomains';
import { withWebfingerHandleDomain } from '../connectors/activitypub/webfingerHandleDomain';
import {
  webfingerUrlResource,
  withWebfingerUrlResources,
} from '../connectors/activitypub/webfingerUrlResources';

const EARTH = 'mention.earth';
const ORG = 'mention.org';
const urls = createUrlBuilders(EARTH, EARTH);
const options = { domain: EARTH, actorDomain: EARTH, aliasDomains: [ORG] };

function engine() {
  return createWebfingerRouter({
    domain: EARTH,
    federationEnabled: true,
    httpCacheTtlSeconds: 0,
    urls,
    resolveUser: async (username) => (username === 'alice' ? { id: 'u1' } : null),
    consent: {
      isSharingEnabledFromUser: () => true,
      getSharingStateByUsername: async (username) =>
        username === 'alice' ? 'enabled' : 'unknown-user',
    },
    cache: { get: async () => null, set: () => {} },
    logger: { error: () => {} },
  });
}

function appFor(switchedAccounts: 'none' | 'alice') {
  const aliased = withWebfingerAliasDomains(engine(), { domain: EARTH, aliasDomains: [ORG] });
  const policy = createFederationHandlePolicy({
    federationDomain: EARTH,
    handleDomain: switchedAccounts === 'none' ? undefined : ORG,
    accounts: switchedAccounts === 'none' ? [] : ['alice'],
  });
  const router = withWebfingerUrlResources(
    withWebfingerHandleDomain(aliased, { policy, urls, webOrigin: `https://${ORG}` }),
    options,
  );
  const app = express();
  app.use('/.well-known', router);
  return app;
}

const get = (app: express.Express, resource: string) =>
  request(app).get('/.well-known/webfinger').query({ resource });

describe.each(['none', 'alice'] as const)('WebFinger URL resources (switched: %s)', (switched) => {
  const app = appFor(switched);

  it('answers acct: as before', async () => {
    const res = await get(app, `acct:alice@${ORG}`);
    expect(res.status).toBe(200);
    expect(res.body.links.find((l: { rel: string }) => l.rel === 'self').href).toBe(
      urls.actor('alice'),
    );
  });

  it.each([
    [`https://${EARTH}/ap/users/alice`, `acct:alice@${EARTH}`],
    [`https://${EARTH}/@alice`, `acct:alice@${EARTH}`],
    [`https://${ORG}/ap/users/alice`, `acct:alice@${ORG}`],
    [`https://${ORG}/@alice`, `acct:alice@${ORG}`],
    [`https://${ORG}/@Alice/`, `acct:alice@${ORG}`],
  ])('answers %s with the JRD of %s', async (resource, acct) => {
    const expected = await get(app, acct);
    expect(expected.status).toBe(200);
    const res = await get(app, resource);
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('application/jrd+json');
    expect(res.body).toEqual(expected.body);
  });

  it('404s an unknown local user and an unmapped local path', async () => {
    expect((await get(app, `https://${ORG}/ap/users/nobody`)).status).toBe(404);
    expect((await get(app, `https://${ORG}/@nobody`)).status).toBe(404);
    expect((await get(app, `https://${ORG}/about`)).status).toBe(404);
    expect((await get(app, `https://${ORG}/ap/users/alice/inbox`)).status).toBe(404);
  });

  it('rejects other hosts without resolving them', async () => {
    expect((await get(app, 'https://remote.example/ap/users/alice')).status).toBe(404);
    expect((await get(app, 'https://remote.example/@alice')).status).toBe(404);
    expect((await get(app, `https://${ORG}.evil.example/@alice`)).status).toBe(404);
    expect((await get(app, `https://${ORG}:8443/@alice`)).status).toBe(404);
  });

  it('keeps a 400 for malformed and unsupported resources', async () => {
    expect((await request(app).get('/.well-known/webfinger')).status).toBe(400);
    expect((await get(app, `http://${ORG}/@alice`)).status).toBe(400);
    expect((await get(app, 'https://')).status).toBe(400);
    expect((await get(app, 'mailto:alice@mention.org')).status).toBe(400);
    expect((await get(app, 'alice')).status).toBe(400);
  });
});

describe('webfingerUrlResource', () => {
  it('maps a federation-domain URL to the federation acct and an alias URL to its own', () => {
    expect(webfingerUrlResource(`https://${EARTH}/@alice`, options)).toEqual({
      kind: 'acct',
      resource: `acct:alice@${EARTH}`,
    });
    expect(webfingerUrlResource(`https://${ORG}/ap/users/alice`, options)).toEqual({
      kind: 'acct',
      resource: `acct:alice@${ORG}`,
    });
  });

  it('refuses credentials, a query and a fragment', () => {
    expect(webfingerUrlResource(`https://u:p@${ORG}/@alice`, options).kind).toBe('invalid');
    expect(webfingerUrlResource(`https://${ORG}/@alice?x=1`, options).kind).toBe('not-found');
    expect(webfingerUrlResource(`https://${ORG}/@alice#x`, options).kind).toBe('not-found');
  });
});
