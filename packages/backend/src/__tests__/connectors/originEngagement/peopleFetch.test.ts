/**
 * The three engager lists: what each asks its origin for, how an answer becomes
 * people, and which answers mean "this list is not published". The fixtures have
 * the shapes the public AppView, a Mastodon 4.x server and FxTwitter answer with.
 */

import { Readable } from 'node:stream';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ safeFetch: vi.fn(), xrpcGet: vi.fn() }));

vi.mock('@oxy.so/core/server', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@oxy.so/core/server')>()),
  safeFetch: mocks.safeFetch,
}));
vi.mock('../../../connectors/atproto/xrpcClient', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../connectors/atproto/xrpcClient')>()),
  xrpcGet: mocks.xrpcGet,
}));
vi.mock('../../../utils/cache', async () => {
  const { createMemoryCache } = await import('../../helpers/memoryCache');
  return { createCache: () => createMemoryCache() };
});

import { BSKY_MODERATION_LABELER } from '../../../connectors/atproto/constants';
import { XrpcError } from '../../../connectors/atproto/xrpcClient';
import {
  fetchOriginPeople,
  isOriginCursor,
  mastodonStatusRef,
  publishesList,
} from '../../../connectors/originEngagement/peopleFetch';
import type { OriginTarget } from '../../../connectors/originEngagement/target';

const POST = 'at://did:plc:aaaaaaaaaaaaaaaaaaaaaaaa/app.bsky.feed.post/3abc';
const BLUESKY: OriginTarget = { source: 'atproto', uri: POST, host: 'bluesky' };
const X: OriginTarget = { source: 'x', tweetId: '20', host: 'api.fxtwitter.com' };
const status = (host: string, path = '/users/ada/statuses/101'): OriginTarget => ({
  source: 'activitypub',
  uri: `https://${host}${path}`,
  host,
});

const did = (letter: string) => `did:plc:${letter.repeat(24)}`;
const profile = (letter: string, handle: string, extra: Record<string, unknown> = {}) => ({
  did: did(letter),
  handle,
  displayName: `Person ${letter}`,
  avatar: `https://cdn.bsky.app/img/avatar/plain/${did(letter)}/cid`,
  labels: [],
  ...extra,
});

function answer(status: number, body: unknown, headers: Record<string, string> = {}) {
  return {
    status,
    headers,
    response: Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), {}),
  };
}

/** A Mastodon-compatible server: NodeInfo, robots.txt, then whatever `api` answers. */
function server(
  api: (url: URL) => ReturnType<typeof answer>,
  { software = 'mastodon', robots = '' } = {},
) {
  mocks.safeFetch.mockImplementation(async (raw: string) => {
    const url = new URL(raw);
    if (url.pathname === '/.well-known/nodeinfo') {
      return answer(200, {
        links: [
          {
            rel: 'http://nodeinfo.diaspora.software/ns/schema/2.0',
            href: `${url.origin}/nodeinfo/2.0`,
          },
        ],
      });
    }
    if (url.pathname === '/nodeinfo/2.0') return answer(200, { software: { name: software } });
    if (url.pathname === '/robots.txt') {
      return { status: 200, headers: {}, response: Readable.from([Buffer.from(robots)]) };
    }
    return api(url);
  });
}

const account = (acct: string, extra: Record<string, unknown> = {}) => {
  const [name, domain = 'one.example'] = acct.split('@');
  return {
    id: '1',
    acct,
    username: name,
    display_name: name.toUpperCase(),
    uri: `https://${domain}/users/${name}`,
    url: `https://${domain}/@${name}`,
    avatar: `https://files.${domain}/${name}.gif`,
    avatar_static: `https://files.${domain}/${name}.png`,
    emojis: [],
    ...extra,
  };
};

const requested = () =>
  mocks.safeFetch.mock.calls.map(([url]) => String(url)).filter((url) => url.includes('/api/'));

beforeEach(() => {
  mocks.safeFetch.mockReset();
  mocks.xrpcGet.mockReset();
});

describe('which lists an origin publishes', () => {
  it('knows without asking', () => {
    expect(publishesList(BLUESKY, 'likes')).toBe(true);
    expect(publishesList(BLUESKY, 'reposts')).toBe(true);
    expect(publishesList(X, 'likes')).toBe(false);
    expect(publishesList(X, 'reposts')).toBe(true);
    expect(publishesList(status('one.example'), 'likes')).toBe(true);
    expect(publishesList(status('one.example', '/ap/users/9/statuses/101'), 'likes')).toBe(true);
    // Pleroma, Misskey, GoToSocial: no status id this API takes.
    expect(publishesList(status('one.example', '/objects/3f1c'), 'likes')).toBe(false);
    expect(publishesList(status('one.example', '/notes/abc'), 'likes')).toBe(false);
    expect(publishesList(status('one.example', '/users/a/statuses/01HZX'), 'likes')).toBe(false);
    expect(mastodonStatusRef('http://one.example/users/a/statuses/1')).toBeUndefined();
    expect(mocks.safeFetch).not.toHaveBeenCalled();
  });

  it('accepts only a cursor its network could hand out', () => {
    expect(isOriginCursor('activitypub', '328114407')).toBe(true);
    expect(isOriginCursor('activitypub', '1&limit=80')).toBe(false);
    expect(isOriginCursor('atproto', '2026-11-29T23:52:22.891Z')).toBe(true);
    expect(isOriginCursor('x', 'has space')).toBe(false);
    expect(isOriginCursor('x', 'a'.repeat(513))).toBe(false);
  });
});

describe('Bluesky', () => {
  it('reads likes once, and takes each actor as the list describes them', async () => {
    mocks.xrpcGet.mockResolvedValue({
      likes: [
        { actor: profile('a', 'ada.bsky.social'), createdAt: 'x' },
        { actor: profile('b', 'grace.example.org') },
      ],
      cursor: 'next-page',
    });

    await expect(fetchOriginPeople(BLUESKY, 'likes', 'this-page')).resolves.toEqual({
      kind: 'ok',
      next: 'next-page',
      people: [
        {
          key: did('a'),
          resolve: did('a'),
          handle: 'ada@bsky.social',
          displayName: 'Person a',
          avatarUrl: `https://cdn.bsky.app/img/avatar_thumbnail/plain/${did('a')}/cid`,
        },
        expect.objectContaining({ handle: 'grace.example.org@bsky.social' }),
      ],
    });
    expect(mocks.xrpcGet).toHaveBeenCalledWith(
      expect.any(String),
      'app.bsky.feed.getLikes',
      { uri: POST, limit: 30, cursor: 'this-page' },
      { attempts: 1 },
    );
  });

  it('reads reposters from their own endpoint, and ends on an empty page', async () => {
    mocks.xrpcGet.mockResolvedValue({ repostedBy: [], cursor: 'ignored' });
    await expect(fetchOriginPeople(BLUESKY, 'reposts')).resolves.toEqual({
      kind: 'ok',
      people: [],
      next: undefined,
    });
    expect(mocks.xrpcGet.mock.calls[0][1]).toBe('app.bsky.feed.getRepostedBy');
  });

  it('leaves out a hidden account, and the picture of a labelled one', async () => {
    const labelled = (letter: string, val: string, src = BSKY_MODERATION_LABELER) =>
      profile(letter, `${letter}.bsky.social`, { labels: [{ src, val }] });
    mocks.xrpcGet.mockResolvedValue({
      repostedBy: [
        labelled('a', '!hide'),
        labelled('b', '!takedown'),
        labelled('c', 'porn', did('c')),
        // A labeler nobody here reads.
        labelled('d', 'porn', did('z')),
        { did: 'not-a-did', handle: 'x.bsky.social' },
      ],
    });
    const result = await fetchOriginPeople(BLUESKY, 'reposts');
    if (result.kind !== 'ok') throw new Error('expected people');
    expect(result.people.map((person) => [person.key, Boolean(person.avatarUrl)])).toEqual([
      [did('c'), false],
      [did('d'), true],
    ]);
  });

  it('passes on the wait a throttled AppView asked for', async () => {
    mocks.xrpcGet.mockRejectedValue(new XrpcError('limited', 429, 90_000));
    await expect(fetchOriginPeople(BLUESKY, 'likes')).resolves.toEqual({
      kind: 'status',
      status: 429,
      retryAfter: '90',
    });
  });
});

describe('Mastodon', () => {
  it('reads favourited_by and follows its Link header', async () => {
    server(() =>
      answer(
        200,
        [
          account('ada@two.example'),
          account('local', {
            uri: 'https://one.example/users/local',
            url: 'https://one.example/@local',
            display_name: 'Local :blobcat: Person',
            emojis: [{ shortcode: 'blobcat' }],
          }),
          account('gone@two.example', { suspended: true }),
          account('plain@two.example', {
            uri: undefined,
            avatar: 'https://two.example/avatars/original/missing.png',
            avatar_static: 'https://two.example/avatars/original/missing.png',
          }),
        ],
        {
          link: '<https://one.example/api/v1/statuses/101/favourited_by?limit=40&max_id=77>; rel="next", <https://one.example/api/v1/statuses/101/favourited_by?since_id=99>; rel="prev"',
        },
      ),
    );

    const result = await fetchOriginPeople(status('one.example'), 'likes', '88');

    expect(requested()).toEqual([
      'https://one.example/api/v1/statuses/101/favourited_by?limit=40&max_id=88',
    ]);
    expect(result).toEqual({
      kind: 'ok',
      next: '77',
      // The suspended account was listed and is not shown.
      omitted: true,
      people: [
        {
          key: 'https://two.example/users/ada',
          handle: 'ada@two.example',
          resolve: 'ada@two.example',
          displayName: 'ADA',
          avatarUrl: 'https://files.two.example/ada.png',
        },
        expect.objectContaining({ handle: 'local@one.example', displayName: 'Local Person' }),
        {
          key: 'plain@two.example',
          handle: 'plain@two.example',
          resolve: 'plain@two.example',
          displayName: 'PLAIN',
          avatarUrl: undefined,
        },
      ],
    });
  });

  it('reads reblogged_by for reposts, and has no next page without rel="next"', async () => {
    server(() =>
      answer(200, [account('ada@two.example')], {
        link: '<https://three.example/api/v1/statuses/101/reblogged_by?since_id=9>; rel="prev"',
      }),
    );
    await expect(fetchOriginPeople(status('three.example'), 'reposts')).resolves.toMatchObject({
      kind: 'ok',
      next: undefined,
    });
    expect(requested()[0]).toContain('/reblogged_by?');
  });

  it.each([401, 403, 422])('takes a %s as a list the server does not publish', async (code) => {
    const host = `closed-${code}.example`;
    server(() => answer(code, { error: 'This method requires an authenticated user' }));
    await expect(fetchOriginPeople(status(host), 'likes')).resolves.toEqual({ kind: 'closed' });
  });

  it.each([404, 429, 500])('reports a %s as it came', async (code) => {
    const host = `status-${code}.example`;
    server(() => answer(code, {}, code === 429 ? { 'retry-after': '120' } : {}));
    await expect(fetchOriginPeople(status(host), 'likes')).resolves.toMatchObject({
      kind: 'status',
      status: code,
      retryAfter: code === 429 ? '120' : undefined,
    });
  });

  it('never calls the API of other software, or of a server whose robots.txt closes it', async () => {
    server(() => answer(200, []), { software: 'akkoma' });
    await expect(fetchOriginPeople(status('akkoma.example'), 'likes')).resolves.toEqual({
      kind: 'closed',
    });
    server(() => answer(200, []), { robots: 'User-agent: *\nDisallow: /api/\n' });
    await expect(fetchOriginPeople(status('robots.example'), 'likes')).resolves.toEqual({
      kind: 'closed',
    });
    expect(requested()).toEqual([]);
  });
});

describe('what an origin may put in a name', () => {
  const RLO = '\u202E';

  it('cannot reorder the text around it, on any network', async () => {
    mocks.xrpcGet.mockResolvedValue({
      likes: [
        {
          actor: profile('a', 'ada.bsky.social', {
            displayName: `\u2067Ada${RLO} \u200FL\u2069`,
          }),
        },
      ],
    });
    await expect(fetchOriginPeople(BLUESKY, 'likes')).resolves.toMatchObject({
      people: [{ displayName: 'Ada L' }],
    });

    server(() => answer(200, [account('eve@two.example', { display_name: `${RLO}evE` })]));
    await expect(fetchOriginPeople(status('names.example'), 'likes')).resolves.toMatchObject({
      people: [{ displayName: 'evE' }],
    });
  });

  it('is cleaned by Oxy’s rule for a synced name, and none is left when nothing real is', async () => {
    server(() =>
      answer(200, [
        account('benroyce@two.example', {
          display_name: '⏩︎VOTE⏪︎ ᶜʸⁿⁱᶜⁱˢᵐ⁼ᵃᶜᶜᵉᵖᵗᵃⁿᶜᵉ (Ben Royce)',
        }),
        account('fire@two.example', { display_name: '🔥🔥 2024' }),
      ]),
    );
    const page = await fetchOriginPeople(status('clean.example'), 'likes');
    expect(page).toMatchObject({
      people: [
        { handle: 'benroyce@two.example', displayName: 'VOTE cynicism acceptance Ben Royce' },
        { handle: 'fire@two.example' },
      ],
    });
    expect(page.kind === 'ok' && page.people[1].displayName).toBeUndefined();
  });

  it('leaves out a handle that hides characters', async () => {
    server(() => answer(200, [account(`eve${RLO}@two.example`), account('ok@two.example')]));
    await expect(fetchOriginPeople(status('handles.example'), 'likes')).resolves.toMatchObject({
      people: [{ handle: 'ok@two.example' }],
      omitted: true,
    });
  });

  it('asks no list of a server that will not say what it runs', async () => {
    mocks.safeFetch.mockImplementation(async () => answer(500, {}));
    await expect(fetchOriginPeople(status('silent.example'), 'likes')).resolves.toEqual({
      kind: 'unknown-server',
    });
    expect(requested()).toEqual([]);
  });
});

describe('X, through FxTwitter', () => {
  const user = (screenName: string, extra: Record<string, unknown> = {}) => ({
    type: 'profile',
    id: '9',
    screen_name: screenName,
    name: `Name ${screenName}`,
    avatar_url: `https://pbs.twimg.com/profile_images/1/${screenName}_normal.jpg`,
    protected: false,
    ...extra,
  });

  it('reads reposters, leaving protected accounts out', async () => {
    mocks.safeFetch.mockResolvedValue(
      answer(200, {
        code: 200,
        results: [user('Ada'), user('shy', { protected: true }), user('bad handle')],
        cursor: { top: 'a', bottom: 'b+/=' },
      }),
    );
    await expect(fetchOriginPeople(X, 'reposts')).resolves.toEqual({
      kind: 'ok',
      next: 'b+/=',
      omitted: true,
      people: [
        {
          key: 'ada@x.com',
          handle: 'ada@x.com',
          resolve: 'ada@x.com',
          displayName: 'Name Ada',
          avatarUrl: 'https://pbs.twimg.com/profile_images/1/Ada_normal.jpg',
        },
      ],
    });
    expect(mocks.safeFetch.mock.calls[0][0]).toBe(
      'https://api.fxtwitter.com/2/status/20/reposts?count=40',
    );
  });

  it('never asks for likes, which X does not publish', async () => {
    await expect(fetchOriginPeople(X, 'likes')).resolves.toEqual({ kind: 'closed' });
    expect(mocks.safeFetch).not.toHaveBeenCalled();
  });

  it('ends a list on a 404 past the first page, and concludes nothing from one on the first', async () => {
    mocks.safeFetch.mockImplementation(async () => answer(404, {}));
    await expect(fetchOriginPeople(X, 'reposts', 'b')).resolves.toEqual({
      kind: 'ok',
      people: [],
    });
    await expect(fetchOriginPeople(X, 'reposts')).resolves.toMatchObject({
      kind: 'status',
      status: 404,
    });
  });
});
