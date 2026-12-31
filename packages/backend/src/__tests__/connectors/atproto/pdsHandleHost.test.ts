import express from 'express';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import type { HandleHostAccount } from '../../../db/atproto/accountRepository';
import { blueskyHandleHost } from '../../../connectors/atproto/pds/handleHost';

const DID = 'did:plc:abcdefghijklmnopqrstuvwx';

function appWith(accounts: Record<string, HandleHostAccount>, fail = false) {
  const findAccount = vi.fn(async (handle: string) => {
    if (fail) throw new Error('database down');
    return accounts[handle] ?? null;
  });
  const app = express();
  app.use(blueskyHandleHost({ findAccount, webOrigin: 'https://mention.org/' }));
  app.use((_req, res) => res.status(200).send('the app'));
  return { app, findAccount };
}

const active: HandleHostAccount = { did: DID, username: 'Nate_Isern', status: 'active' };

describe('blueskyHandleHost', () => {
  it('answers the DID of an active account as text/plain', async () => {
    const { app } = appWith({ 'nate-isern.mention.earth': active });
    const res = await request(app)
      .get('/.well-known/atproto-did')
      .set('Host', 'nate-isern.mention.earth')
      .expect(200);
    expect(res.text).toBe(DID);
    expect(res.headers['content-type']).toMatch(/^text\/plain/);
    expect(res.headers['cache-control']).toBe('public, max-age=300');
  });

  it('answers a provisioning account that has its DID, so the PDS can verify the handle', async () => {
    const { app } = appWith({
      'new.mention.earth': { did: DID, username: 'new', status: 'provisioning' },
    });
    const res = await request(app)
      .get('/.well-known/atproto-did')
      .set('Host', 'new.mention.earth')
      .expect(200);
    expect(res.text).toBe(DID);
  });

  it("answers the official account's DID on mention.mention.earth", async () => {
    const { app } = appWith({
      'mention.mention.earth': { did: DID, username: 'mention', status: 'active' },
    });
    const res = await request(app)
      .get('/.well-known/atproto-did')
      .set('Host', 'mention.mention.earth')
      .expect(200);
    expect(res.text).toBe(DID);
    expect(res.headers['content-type']).toMatch(/^text\/plain/);
  });

  it('answers 404 without a DID or while deactivated', async () => {
    const { app } = appWith({
      'p.mention.earth': { did: null, username: 'p', status: 'provisioning' },
      'd.mention.earth': { did: DID, username: 'd', status: 'deactivated' },
    });
    for (const host of ['p.mention.earth', 'd.mention.earth', 'nobody.mention.earth']) {
      const res = await request(app).get('/.well-known/atproto-did').set('Host', host).expect(404);
      expect(res.text).toBe('Not Found');
    }
  });

  it('redirects every other path and method to the profile on mention.org', async () => {
    const { app } = appWith({ 'nate-isern.mention.earth': active });
    for (const path of ['/', '/p/123', '/api/posts', '/.well-known/webfinger']) {
      await request(app)
        .get(path)
        .set('Host', 'nate-isern.mention.earth')
        .expect(301)
        .expect('Location', 'https://mention.org/@Nate_Isern');
    }
    await request(app)
      .post('/.well-known/atproto-did')
      .set('Host', 'nate-isern.mention.earth')
      .expect(301)
      .expect('Location', 'https://mention.org/@Nate_Isern');
  });

  it("redirects a handle nobody holds to mention.org's home", async () => {
    const { app } = appWith({});
    await request(app)
      .get('/anything')
      .set('Host', 'nobody.mention.earth')
      .expect(301)
      .expect('Location', 'https://mention.org/');
  });

  it('passes every other host through without a lookup', async () => {
    const { app, findAccount } = appWith({});
    for (const host of ['mention.earth', 'api.mention.earth', 'mention.org', 'a.b.mention.earth']) {
      const res = await request(app).get('/.well-known/atproto-did').set('Host', host).expect(200);
      expect(res.text).toBe('the app');
    }
    expect(findAccount).not.toHaveBeenCalled();
  });

  it('answers 503, uncached, when the lookup fails', async () => {
    const { app } = appWith({}, true);
    const res = await request(app)
      .get('/.well-known/atproto-did')
      .set('Host', 'nate.mention.earth')
      .expect(503);
    expect(res.headers['cache-control']).toBe('no-store');
  });
});
