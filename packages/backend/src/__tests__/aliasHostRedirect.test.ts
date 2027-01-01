import { describe, expect, it, vi } from 'vitest';
import { oxyTrustProxy } from '@oxy.so/core/server';
import express from 'express';
import request from 'supertest';

// The web origin apart from the alias that used to be it, as production has it.
vi.hoisted(() => {
  process.env.MENTION_WEB_ORIGIN = 'https://mention.org';
  process.env.MENTION_WEB_ALIAS_ORIGINS = 'https://mention.earth';
});

import { config } from '../config';
import { redirectAliasPageToCanonical } from '../services/webshell/aliasHostRedirect';

const ACTIVITY_JSON = 'application/activity+json';
const LD_JSON = 'application/ld+json; profile="https://www.w3.org/ns/activitystreams"';
const BROWSER = 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8';

/**
 * The gate in front of answers that stand in for the app's: what it lets
 * through is answered by the route below it, so a request that is not
 * redirected is observable as the route's own body.
 */
function makeApp() {
  const app = express();
  app.set('trust proxy', oxyTrustProxy);
  app.use(redirectAliasPageToCanonical);
  app.get('/ap/users/:name', (_req, res) => {
    res.type(ACTIVITY_JSON).status(200).send({ type: 'Person', id: 'actor' });
  });
  // A local profile and a post answer ActivityPub with a redirect to their object.
  app.get('/@:handle', (req, res) => {
    res.redirect(302, `https://mention.org/ap/users/${req.params.handle}`);
  });
  app.get('/p/:id', (_req, res) => {
    res.redirect(302, 'https://mention.org/ap/users/nate/posts/1');
  });
  app.use((_req, res) => {
    res.status(200).type('html').send('<div id="root"></div>');
  });
  return app;
}

describe('an alias web host (mention.earth)', () => {
  it('is the alias of the canonical origin, as in production', () => {
    expect(config.web.origin).toBe('https://mention.org');
    expect(config.web.aliasOrigins).toEqual(['https://mention.earth']);
  });

  describe.each([
    ['mention.earth', 'Host'],
    ['www.mention.earth', 'Host'],
    ['mention.earth', 'X-Forwarded-Host'],
  ])('%s by %s', (host, header) => {
    const ask = (path: string, accept?: string) => {
      const pending = request(makeApp()).get(path).set(header, host);
      return accept ? pending.set('Accept', accept) : pending;
    };

    it.each([
      ['ActivityPub JSON', ACTIVITY_JSON],
      ['profiled ld+json', LD_JSON],
      ['a browser', BROWSER],
      ['no Accept', undefined],
    ])('sends a page to the canonical origin in one hop for %s', async (_label, accept) => {
      const cases: Array<[string, string]> = [
        ['/', 'https://mention.org/'],
        ['/hashtag/ccc', 'https://mention.org/hashtag/ccc'],
        ['/explore?tab=latest', 'https://mention.org/explore?tab=latest'],
        ['/@nymag.com@bsky.social', 'https://mention.org/@nymag.com@bsky.social'],
        ['/@nymag.com%40bsky.social', 'https://mention.org/@nymag.com@bsky.social'],
        ['/@NYMag.com%40Bsky.Social/', 'https://mention.org/@nymag.com@bsky.social'],
        ['/%40nymag.com%40bsky.social/media', 'https://mention.org/@nymag.com@bsky.social/media'],
        [
          '/@nymag.com%40bsky.social?x=A%2Bb&utm_source=y',
          'https://mention.org/@nymag.com@bsky.social?x=A%2Bb',
        ],
        ['/@nate/replies', 'https://mention.org/@nate/replies'],
        ['/explore/', 'https://mention.org/explore'],
      ];
      for (const [path, location] of cases) {
        const res = await ask(path, accept);
        expect(res.status, path).toBe(301);
        expect(res.headers.location, path).toBe(location);
        expect(res.headers.vary, path).toContain('Accept');
        expect(res.headers['cache-control'], path).toBe('public, max-age=3600');
      }
    });

    it('decodes %40 only in a profile path and leaves every other escape', async () => {
      const page = await ask('/settings/a%40b?q=%40', LD_JSON);
      expect(page.headers.location).toBe('https://mention.org/settings/a%40b?q=%40');
      const profile = await ask('/@a%2Fb%40c.example/%41', LD_JSON);
      expect(profile.headers.location).toBe('https://mention.org/@a%2Fb@c.example/%41');
    });

    it('answers a HEAD the same way', async () => {
      const res = await request(makeApp()).head('/@A%40B.example').set(header, host);
      expect(res.status).toBe(301);
      expect(res.headers.location).toBe('https://mention.org/@a@b.example');
    });

    it('sends a profile or a post to the canonical origin for a browser too', async () => {
      expect((await ask('/@nate', BROWSER)).headers.location).toBe('https://mention.org/@nate');
      expect((await ask('/p/123', BROWSER)).headers.location).toBe('https://mention.org/p/123');
    });

    it('leaves a true ActivityPub answer alone', async () => {
      for (const accept of [ACTIVITY_JSON, LD_JSON]) {
        // The actor document: JSON, never a redirect.
        const actor = await ask('/ap/users/nate', accept);
        expect(actor.status).toBe(200);
        expect(actor.headers['content-type']).toContain(ACTIVITY_JSON);
        expect(actor.body).toEqual({ type: 'Person', id: 'actor' });
        // The two addresses that answer ActivityPub themselves (a local profile, a post).
        const profile = await ask('/@nate', accept);
        expect(profile.status).toBe(302);
        expect(profile.headers.location).toBe('https://mention.org/ap/users/nate');
        const post = await ask('/p/123', accept);
        expect(post.status).toBe(302);
        expect(post.headers.location).toBe('https://mention.org/ap/users/nate/posts/1');
      }
    });

    it('leaves federation, well-known, media, assets, oEmbed and files alone', async () => {
      for (const path of [
        '/ap/users/nate/outbox?page=true',
        '/.well-known/webfinger?resource=acct%3Anate%40mention.earth',
        '/.well-known/host-meta',
        '/nodeinfo/2.1',
        '/xrpc/com.atproto.server.describeServer',
        '/media/abc%40def',
        '/assets/fonts/inter.woff2',
        '/_expo/static/js/web/entry-abc123.js',
        '/robots.txt',
        '/sitemap.xml',
        '/sitemaps/remote-00-0.xml',
        '/trust.php',
        '/oembed?url=https%3A%2F%2Fmention.org%2Fp%2F1',
      ]) {
        const res = await ask(path, LD_JSON);
        expect(res.status, path).not.toBe(301);
        expect(res.headers.location, path).toBeUndefined();
      }
    });

    it('never redirects a write', async () => {
      const res = await request(makeApp()).post('/explore').set(header, host);
      expect(res.status).toBe(200);
    });
  });

  it('leaves the canonical host and the API hosts alone', async () => {
    for (const host of ['mention.org', 'api.mention.earth', 'api.mention.org']) {
      for (const accept of [ACTIVITY_JSON, BROWSER]) {
        const res = await request(makeApp())
          .get('/hashtag/ccc')
          .set('Host', host)
          .set('Accept', accept);
        expect(res.status, host).toBe(200);
        expect(res.headers.location, host).toBeUndefined();
      }
    }
  });

  it('follows the client host the edge forwarded, not the one it reached', async () => {
    const forwarded = await request(makeApp())
      .get('/explore')
      .set('Host', 'api.mention.org')
      .set('X-Forwarded-Host', 'mention.earth');
    expect(forwarded.status).toBe(301);
    expect(forwarded.headers.location).toBe('https://mention.org/explore');

    // The Bloom Worker reaches this service for the canonical host, whatever host it calls.
    const worker = await request(makeApp())
      .get('/explore')
      .set('Host', 'api.mention.earth')
      .set('X-Forwarded-Host', 'mention.org');
    expect(worker.status).toBe(200);
  });
});
