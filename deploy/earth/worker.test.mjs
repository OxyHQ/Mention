import { describe, expect, it } from 'bun:test';
import { handle, resolveDid, route } from './worker.mjs';

const DID = 'did:plc:abcdefghijklmnopqrstuvwx';
const env = { MENTION_API_ORIGIN: 'https://api.mention.org' };

/** Mention's API: `ana` turned her handle on, everyone else is unknown. Records every call. */
function api(did = DID) {
  const calls = [];
  const fetchImpl = async (input) => {
    const url = typeof input === 'string' ? input : input.url;
    calls.push(url);
    if (url === 'https://api.mention.org/atproto/handles/ana/did') return Response.json({ did });
    if (url.startsWith('https://api.mention.org/')) return new Response('{}', { status: 404 });
    return new Response('origin', { status: 200 });
  };
  return { calls, fetchImpl };
}

const get = (url, init) => new Request(url, init);

describe('<user>.mention.earth', () => {
  it('serves the DID as text/plain', async () => {
    const { fetchImpl, calls } = api();
    const response = await handle(
      get('https://ana.mention.earth/.well-known/atproto-did'),
      env,
      fetchImpl,
    );
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('text/plain; charset=utf-8');
    expect(await response.text()).toBe(DID);
    expect(calls).toEqual(['https://api.mention.org/atproto/handles/ana/did']);
  });

  it('answers 404 for an unknown handle', async () => {
    const { fetchImpl } = api();
    const response = await handle(
      get('https://nobody.mention.earth/.well-known/atproto-did'),
      env,
      fetchImpl,
    );
    expect(response.status).toBe(404);
    expect(await response.text()).not.toContain('did:');
  });

  it('answers 404 when the API fails or returns something that is not a DID', async () => {
    const failing = async () => {
      throw new Error('down');
    };
    expect(
      (await handle(get('https://ana.mention.earth/.well-known/atproto-did'), env, failing)).status,
    ).toBe(404);
    const { fetchImpl } = api('not-a-did');
    expect(
      (await handle(get('https://ana.mention.earth/.well-known/atproto-did'), env, fetchImpl))
        .status,
    ).toBe(404);
    expect(await resolveDid('ana', {}, api().fetchImpl)).toBeNull();
  });

  it('matches the handle whatever the case of the host', async () => {
    const { fetchImpl } = api();
    const response = await handle(
      get('https://ANA.Mention.Earth/.well-known/atproto-did'),
      env,
      fetchImpl,
    );
    expect(await response.text()).toBe(DID);
  });

  it('redirects any other path to the profile on mention.org', async () => {
    for (const path of ['/', '/posts/1', '/.well-known/webfinger?resource=x', '/@ana']) {
      const response = await handle(get(`https://ana.mention.earth${path}`), env, api().fetchImpl);
      expect(response.status).toBe(301);
      expect(response.headers.get('location')).toBe('https://mention.org/@ana');
    }
  });

  it('never asks the API for a path other than the DID', async () => {
    const { fetchImpl, calls } = api();
    await handle(get('https://ana.mention.earth/profile'), env, fetchImpl);
    expect(calls).toEqual([]);
  });

  it('refuses a label that cannot be a handle', () => {
    for (const host of ['-ana.mention.earth', 'ana-.mention.earth', 'a.b.mention.earth']) {
      expect(
        route(get(`https://${host}/.well-known/atproto-did`), { federationPassthrough: true }).kind,
      ).toBe('notFound');
    }
  });

  it('passes the service hosts to their origin', async () => {
    for (const host of ['api', 'mcp', 'cloud', 'shell', 'auth']) {
      const response = await handle(
        get(`https://${host}.mention.earth/health`),
        env,
        api().fetchImpl,
      );
      expect(await response.text()).toBe('origin');
    }
  });
});

describe('mention.earth and www', () => {
  it('redirects to the same path and query on mention.org', async () => {
    const response = await handle(
      get('https://mention.earth/@ana/posts?tab=media'),
      env,
      api().fetchImpl,
    );
    expect(response.status).toBe(301);
    expect(response.headers.get('location')).toBe('https://mention.org/@ana/posts?tab=media');
    const www = await handle(get('https://www.mention.earth/explore'), env, api().fetchImpl);
    expect(www.headers.get('location')).toBe('https://mention.org/explore');
  });

  it('keeps the federation paths on mention.earth while it is the ActivityPub identity', () => {
    const passthrough = { federationPassthrough: true };
    for (const request of [
      get('https://mention.earth/ap/users/ana'),
      get('https://mention.earth/.well-known/webfinger?resource=acct:ana@mention.earth'),
      get('https://mention.earth/.well-known/host-meta'),
      get('https://mention.earth/nodeinfo/2.0'),
      get('https://mention.earth/ap/inbox', { method: 'POST', body: '{}' }),
      get('https://mention.earth/@ana', { headers: { accept: 'application/activity+json' } }),
    ]) {
      expect(route(request, passthrough).kind).toBe('origin');
    }
    expect(route(get('https://mention.earth/@ana'), passthrough).kind).toBe('redirect');
  });

  it('redirects the federation paths too once the identity has moved', async () => {
    const moved = { ...env, FEDERATION_PASSTHROUGH: 'off' };
    const response = await handle(
      get('https://mention.earth/ap/users/ana'),
      moved,
      api().fetchImpl,
    );
    expect(response.status).toBe(301);
    expect(response.headers.get('location')).toBe('https://mention.org/ap/users/ana');
  });
});
