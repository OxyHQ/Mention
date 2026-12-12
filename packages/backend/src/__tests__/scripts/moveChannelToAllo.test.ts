import { describe, expect, it } from 'bun:test';

/**
 * The move of Mention's channel to Allo (Allo ADR 0004 §8), over fakes of every side:
 * Mention's posts and mapping, Oxy's files and Allo's channel API.
 *
 * What a reviewer has to believe before it runs against production:
 *  1. The plan writes nothing and calls nobody.
 *  2. Apply publishes oldest first, with each post's original date and `sourceRef`,
 *     re-links Oxy files, copies the rest, and writes the mapping only after Allo answered.
 *  3. A rerun publishes nothing twice.
 *  4. Delete removes only posts with a mapping row.
 */

const { alloHandleFrom, createAlloChannelsClient, moveChannelToAllo, planLineOf, sourceRefOf } =
  await import('../../scripts/moveChannelToAllo');
type Deps = import('../../scripts/moveChannelToAllo').MoveDeps;
type SourcePost = import('../../scripts/moveChannelToAllo').SourcePost;
type SourceMedia = import('../../scripts/moveChannelToAllo').SourceMedia;
type ChannelMove = import('../../db/channels/channelMoveRepository').ChannelMove;

const CHANNEL = 'channel-account';
const TARGET = { channelOxyUserId: CHANNEL, alloHandle: 'oxy_news', name: 'Oxy News' };

function media(overrides: Partial<SourceMedia> = {}): SourceMedia {
  return {
    mediaId: 'file-1',
    type: 'image',
    mime: 'image/png',
    width: 800,
    height: 600,
    alt: 'A chart',
    sizeBytes: 1234,
    remoteUrl: null,
    cachedFromFederation: false,
    withheld: null,
    ...overrides,
  };
}

function post(id: string, minute: number, overrides: Partial<SourcePost> = {}): SourcePost {
  return {
    id,
    type: 'text',
    createdAt: new Date(Date.UTC(2026, 0, 1, 0, minute)),
    text: `post ${id} https://example.com/${id}`,
    linkUrl: null,
    quoteOf: null,
    media: [],
    visibility: 'public',
    sensitive: false,
    attachments: [],
    hasLocation: false,
    ...overrides,
  };
}

function fakes(source: SourcePost[]) {
  const moves = new Map<string, ChannelMove>();
  const published: Array<{ channelId: string; body: Record<string, unknown> }> = [];
  const bySourceRef = new Map<string, string>();
  const copied: string[] = [];
  const deleted: string[] = [];
  let channels = 0;
  let failPublishFor: string | null = null;
  const deps: Deps = {
    listChannelPosts: async (id) => (id === CHANNEL ? source : []),
    findMoves: async (ids) => new Map([...moves].filter(([id]) => ids.includes(id))),
    recordMove: async (move) => {
      if (!moves.has(move.mentionPostId))
        moves.set(move.mentionPostId, { ...move, movedAt: new Date() });
    },
    oxyFileUrl: (mediaId) => `https://cloud.oxy.so/${mediaId}`,
    copyMedia: async ({ from }) => {
      copied.push(from);
      return `https://cloud.oxy.so/copied-${copied.length}`;
    },
    deletePost: async (postId) => {
      deleted.push(postId);
      return true;
    },
    allo: {
      findOrCreateChannel: async (target) => {
        channels++;
        return { id: 'allo-channel', handle: target.alloHandle };
      },
      publish: async (channelId, body) => {
        if (failPublishFor === body.sourceRef) throw new Error('Allo answered 503');
        published.push({ channelId, body });
        // Allo's own idempotency: the same sourceRef is the same message.
        const existing = bySourceRef.get(body.sourceRef);
        if (existing) return { id: existing };
        const id = `allo-${bySourceRef.size + 1}`;
        bySourceRef.set(body.sourceRef, id);
        return { id };
      },
    },
  };
  return {
    deps,
    moves,
    published,
    copied,
    deleted,
    channels: () => channels,
    failPublish: (ref: string | null) => {
      failPublishFor = ref;
    },
  };
}

describe('moveChannelToAllo', () => {
  it('plans without writing or calling anybody, and says what is skipped and why', async () => {
    const source = [
      post('a', 1, {
        media: [
          media(),
          media({
            mediaId: 'x',
            cachedFromFederation: true,
            remoteUrl: 'https://remote.example/x.jpg',
          }),
        ],
      }),
      post('poll', 2, { type: 'poll' }),
      post('long', 3, { text: 'x'.repeat(5000) }),
      post('withheld', 4, { text: '', media: [media({ withheld: 'dmca' })] }),
    ];
    const f = fakes(source);
    const report = await moveChannelToAllo('plan', TARGET, f.deps);

    expect(f.channels()).toBe(0);
    expect(f.published).toHaveLength(0);
    expect(f.copied).toHaveLength(0);
    expect(f.moves.size).toBe(0);
    expect(report).toMatchObject({
      postsRead: 4,
      pending: 1,
      skipped: 3,
      mediaRelinked: 1,
      mediaCopied: 1,
    });
    expect(report.posts.map((p) => [p.postId, p.status])).toEqual([
      ['a', 'pending'],
      ['poll', 'skipped'],
      ['long', 'skipped'],
      ['withheld', 'skipped'],
    ]);
  });

  it('skips, never cuts, what a public Allo channel post cannot hold whole', async () => {
    const source = [
      post('followers', 1, { visibility: 'followers_only' }),
      post('with-poll', 2, { attachments: ['poll'] }),
      post('article', 3, { attachments: ['article', 'event'] }),
      post('sensitive', 4, { sensitive: true, media: [media()] }),
      post('placed', 5, { hasLocation: true }),
    ];
    const f = fakes(source);
    const report = await moveChannelToAllo('plan', TARGET, f.deps);

    expect(report).toMatchObject({ postsRead: 5, pending: 1, skipped: 4 });
    expect(report.posts).toEqual([
      {
        postId: 'followers',
        status: 'skipped',
        reason: 'visibility followers_only: an Allo standard channel is public',
      },
      {
        postId: 'with-poll',
        status: 'skipped',
        reason: 'carries poll, which an Allo channel post has no form for',
      },
      {
        postId: 'article',
        status: 'skipped',
        reason: 'carries article, event, which an Allo channel post has no form for',
      },
      {
        postId: 'sensitive',
        status: 'skipped',
        reason: 'marked sensitive: an Allo channel post has no content warning',
      },
      expect.objectContaining({ postId: 'placed', status: 'pending', droppedLocation: true }),
    ]);
  });

  it('logs each planned post by its place and shape, never its text or id', async () => {
    const source = [
      post('quoted', 1, {
        type: 'quote',
        quoteOf: 'q',
        media: [
          media(),
          media({
            mediaId: 'v',
            type: 'video',
            cachedFromFederation: true,
            remoteUrl: 'https://r.example/v.mp4',
          }),
        ],
      }),
      post('poll', 2, { type: 'poll' }),
    ];
    const f = fakes(source);
    const report = await moveChannelToAllo('plan', TARGET, f.deps);
    const lines = report.posts.map((plan, index) =>
      planLineOf(plan as never, source[index], index + 1),
    );

    expect(lines).toEqual([
      {
        position: 1,
        postedAt: '2026-01-01T00:01:00.000Z',
        status: 'pending',
        type: 'quote',
        textChars: expect.any(Number),
        links: 2,
        quote: true,
        media: ['image:relink', 'video:copy'],
        droppedMedia: 0,
        droppedLocation: false,
      },
      {
        position: 2,
        postedAt: '2026-01-01T00:02:00.000Z',
        status: 'skipped',
        type: 'poll',
        reason: 'type poll has no Allo form',
      },
    ]);
    expect(JSON.stringify(lines)).not.toContain('post quoted');
    expect(JSON.stringify(lines)).not.toContain('"quoted"');
  });

  it('applies oldest first with original dates and sourceRefs, mapping each only after Allo answered', async () => {
    const source = [
      post('one', 1, { media: [media()] }),
      post('two', 2, {
        type: 'quote',
        quoteOf: 'quoted',
        linkUrl: 'https://card.example/',
        media: [
          media({
            mediaId: 'r',
            cachedFromFederation: true,
            remoteUrl: 'https://remote.example/r.mp4',
            type: 'video',
            mime: 'video/mp4',
          }),
        ],
      }),
    ];
    const f = fakes(source);
    const report = await moveChannelToAllo('apply', TARGET, f.deps);

    expect(report).toMatchObject({
      moved: 2,
      failed: 0,
      alloChannelId: 'allo-channel',
      mediaRelinked: 1,
      mediaCopied: 1,
    });
    expect(f.published.map((p) => p.body.sourceRef)).toEqual([
      sourceRefOf('one'),
      sourceRefOf('two'),
    ]);
    expect(f.published[0].body).toMatchObject({
      text: 'post one https://example.com/one',
      publishedAt: '2026-01-01T00:01:00.000Z',
      media: [
        {
          kind: 'image',
          url: 'https://cloud.oxy.so/file-1',
          mime: 'image/png',
          width: 800,
          height: 600,
          alt: 'A chart',
          bytes: 1234,
        },
      ],
    });
    const second = f.published[1].body as {
      text: string;
      media: Array<{ kind: string; url: string }>;
    };
    expect(second.text).toContain('https://card.example/');
    expect(second.text).toMatch(/\/p\/quoted$/);
    expect(second.media).toEqual([
      expect.objectContaining({ kind: 'video', url: 'https://cloud.oxy.so/copied-1' }),
    ]);
    expect(f.copied).toEqual(['https://remote.example/r.mp4']);
    expect(
      [...f.moves.values()].map((m) => [m.mentionPostId, m.alloChannelHandle, m.alloPostId]),
    ).toEqual([
      ['one', 'oxy_news', 'allo-1'],
      ['two', 'oxy_news', 'allo-2'],
    ]);
  });

  it('is idempotent: a rerun publishes nothing twice, and a failed post is retried alone', async () => {
    const source = [post('one', 1), post('two', 2), post('three', 3)];
    const f = fakes(source);
    f.failPublish(sourceRefOf('two'));
    const first = await moveChannelToAllo('apply', TARGET, f.deps);
    expect(first).toMatchObject({ moved: 2, failed: 1 });
    expect(f.moves.has('two')).toBe(false);

    f.failPublish(null);
    const second = await moveChannelToAllo('apply', TARGET, f.deps);
    expect(second).toMatchObject({ alreadyMoved: 2, moved: 1, failed: 0 });
    expect(f.published.map((p) => p.body.sourceRef)).toEqual([
      sourceRefOf('one'),
      sourceRefOf('three'),
      sourceRefOf('two'),
    ]);

    const third = await moveChannelToAllo('apply', TARGET, f.deps);
    expect(third).toMatchObject({ alreadyMoved: 3, moved: 0 });
    expect(f.published).toHaveLength(3);
  });

  it('a crash between Allo and the mapping is answered by Allo with the same message', async () => {
    const source = [post('one', 1)];
    const f = fakes(source);
    const recordMove = f.deps.recordMove;
    f.deps.recordMove = async () => {
      throw new Error('database gone');
    };
    const first = await moveChannelToAllo('apply', TARGET, f.deps);
    expect(first).toMatchObject({ moved: 0, failed: 1 });
    f.deps.recordMove = recordMove;
    await moveChannelToAllo('apply', TARGET, f.deps);
    expect(f.moves.get('one')?.alloPostId).toBe('allo-1');
  });

  it('deletes only posts that have a mapping row', async () => {
    const source = [post('one', 1), post('two', 2)];
    const f = fakes(source);
    f.moves.set('one', {
      mentionPostId: 'one',
      alloChannelHandle: 'oxy_news',
      alloPostId: 'allo-1',
      movedAt: new Date(),
    });
    const report = await moveChannelToAllo('delete', TARGET, f.deps);
    expect(f.deleted).toEqual(['one']);
    expect(report).toMatchObject({ deleted: 1, failed: 0 });
    expect(f.published).toHaveLength(0);
  });

  it('derives an Allo handle and refuses one it cannot make', () => {
    expect(alloHandleFrom('@Oxy.News')).toBe('oxy_news');
    expect(() => alloHandleFrom('ab')).toThrow();
  });
});

describe('the Allo channel client', () => {
  function server(answers: Array<{ status: number; body?: unknown }>) {
    const calls: Array<{
      method: string;
      url: string;
      headers: Record<string, string>;
      body?: unknown;
    }> = [];
    const fetchImpl = (async (url: string, init: RequestInit) => {
      calls.push({
        method: String(init.method),
        url,
        headers: init.headers as Record<string, string>,
        body: init.body ? JSON.parse(String(init.body)) : undefined,
      });
      const answer = answers.shift() ?? { status: 500 };
      return new Response(answer.body === undefined ? '' : JSON.stringify(answer.body), {
        status: answer.status,
      });
    }) as unknown as typeof fetch;
    return { calls, fetchImpl };
  }

  it('creates the channel when the handle is free, as the operator', async () => {
    const s = server([{ status: 404 }, { status: 201, body: { id: 'c1', handle: 'oxy_news' } }]);
    const client = createAlloChannelsClient({
      baseUrl: 'https://allo.test/',
      token: 'secret',
      fetchImpl: s.fetchImpl,
    });
    expect(await client.findOrCreateChannel(TARGET)).toEqual({ id: 'c1', handle: 'oxy_news' });
    expect(s.calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      'GET https://allo.test/v1/channels/oxy_news',
      'POST https://allo.test/v1/channels',
    ]);
    expect(s.calls[1].headers.Authorization).toBe('Bearer secret');
    expect(s.calls[1].body).toEqual({
      ownerAccountId: CHANNEL,
      handle: 'oxy_news',
      name: 'Oxy News',
      kind: 'standard',
    });
  });

  it('reuses an existing channel of the same account and refuses another account’s', async () => {
    const mine = server([
      {
        status: 200,
        body: {
          channel: { id: 'c1', handle: 'oxy_news', ownerAccountId: CHANNEL, kind: 'standard' },
        },
      },
    ]);
    expect(
      await createAlloChannelsClient({
        baseUrl: 'https://allo.test',
        token: 't',
        fetchImpl: mine.fetchImpl,
      }).findOrCreateChannel(TARGET),
    ).toEqual({ id: 'c1', handle: 'oxy_news' });

    const theirs = server([
      {
        status: 200,
        body: { id: 'c2', handle: 'oxy_news', ownerAccountId: 'someone', kind: 'standard' },
      },
    ]);
    await expect(
      createAlloChannelsClient({
        baseUrl: 'https://allo.test',
        token: 't',
        fetchImpl: theirs.fetchImpl,
      }).findOrCreateChannel(TARGET),
    ).rejects.toThrow('another account');
  });

  it('takes 200 (the same sourceRef again) and 201 as published, anything else as a failure without the token', async () => {
    const s = server([
      { status: 201, body: { post: { id: 'p1' } } },
      { status: 200, body: { id: 'p1' } },
      { status: 403, body: { error: { code: 'forbidden' } } },
    ]);
    const client = createAlloChannelsClient({
      baseUrl: 'https://allo.test',
      token: 'secret',
      fetchImpl: s.fetchImpl,
    });
    const body = {
      text: 't',
      media: [],
      sourceRef: 'mention:1',
      publishedAt: '2026-01-01T00:00:00.000Z',
    };
    expect(await client.publish('c1', body)).toEqual({ id: 'p1' });
    expect(await client.publish('c1', body)).toEqual({ id: 'p1' });
    const failure = await client.publish('c1', body).catch((error: Error) => error);
    expect(String(failure)).toContain('403 (forbidden)');
    expect(String(failure)).not.toContain('secret');
  });
});
