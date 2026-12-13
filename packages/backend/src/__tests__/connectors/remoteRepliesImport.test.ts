/**
 * Copying an imported Bluesky post's replies when somebody opens it, against a
 * mocked `app.bsky.feed.getPostThread`: the first view imports the first page in
 * the background, the cooldown holds a second view back, a signed-in reader's
 * next pages walk the origin's list, a failure says so (and rests the host), and
 * a signed-out reader gets the first page too. The claim itself is a Redis
 * script (`limits.redis.test.ts`) and the post import its own suites.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  claim: vi.fn(),
  release: vi.fn(),
  backOff: vi.fn(),
  xrpc: vi.fn(),
  importViews: vi.fn(),
  emit: vi.fn(),
  stored: new Set<string>(),
  progress: new Map<string, unknown>(),
  originRows: new Map<string, { replies: number | null }>(),
}));

vi.mock('../../connectors/originEngagement/limits', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../connectors/originEngagement/limits')>()),
  claimOriginReads: state.claim,
  releaseOriginClaims: state.release,
  backOffOriginHost: state.backOff,
}));
vi.mock('../../connectors/atproto/xrpcClient', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../connectors/atproto/xrpcClient')>()),
  xrpcGet: state.xrpc,
}));
vi.mock('../../connectors/atproto/post.mapper', () => ({
  importPostViews: state.importViews,
}));
vi.mock('../../connectors/shared/upstreamPostKey', () => ({
  findPostsByFederatedObjects: vi.fn(async (uris: readonly string[]) => {
    const found = new Map<string, { id: string }>();
    for (const uri of uris) if (state.stored.has(uri)) found.set(uri, { id: `local:${uri}` });
    return found;
  }),
}));
vi.mock('../../connectors/activitypub/constants', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../connectors/activitypub/constants')>()),
  isBlockedDomain: (domain: string) => domain.endsWith('spam.example'),
}));
vi.mock('../../services/engagement/postEngagementBroadcast', () => ({
  emitPostEngagement: state.emit,
  POST_ENGAGEMENT_EVENTS: { REPLIED: 'post:replied' },
}));
vi.mock('../../db/posts/originEngagementRepository', () => ({
  readOriginRows: vi.fn(async () => state.originRows),
}));
vi.mock('../../db/posts/postRepository', () => ({
  readPostCounters: vi.fn(async () => ({ oxyUserId: 'author-1', commentsCount: 7 })),
}));
vi.mock('../../utils/cache', async () => {
  const { createMemoryCache } = await import('../helpers/memoryCache');
  return { createCache: () => createMemoryCache(state.progress) };
});

import { XrpcError } from '../../connectors/atproto/xrpcClient';
import {
  FIRST_PAGE_COOLDOWN_MS,
  importNextOriginReplies,
  NEXT_PAGE_CLAIM_MS,
  originRepliesForFirstPage,
  originRepliesInFlight,
  originRepliesKeys,
  REPLIES_PER_IMPORT,
  type RepliesPost,
  resetOriginReplies,
} from '../../connectors/remoteRepliesImport';

const PARENT = 'at://did:plc:author/app.bsky.feed.post/root';
const POST: RepliesPost = {
  id: 'post-1',
  oxyUserId: 'author-1',
  visibility: 'public',
  status: 'published',
  boostOf: null,
  federation: { activityId: PARENT },
};

interface ReplyOptions {
  parent?: string;
  handle?: string;
  postLabels?: Array<{ src: string; val: string }>;
  authorLabels?: Array<{ src: string; val: string }>;
  type?: string;
}

const MODERATION = 'did:plc:ar7c4by46qjdydhdevvrndac';

function reply(index: number, options: ReplyOptions = {}) {
  const did = `did:plc:replier${index}`;
  return {
    $type: options.type ?? 'app.bsky.feed.defs#threadViewPost',
    post: {
      uri: `at://${did}/app.bsky.feed.post/r${index}`,
      author: {
        did,
        handle: options.handle ?? `replier${index}.bsky.social`,
        labels: options.authorLabels,
      },
      record: {
        text: `reply ${index}`,
        reply: { root: { uri: PARENT }, parent: { uri: options.parent ?? PARENT } },
      },
      labels: options.postLabels,
    },
  };
}

function thread(replies: unknown[]) {
  return {
    thread: {
      $type: 'app.bsky.feed.defs#threadViewPost',
      post: { uri: PARENT, author: { did: 'did:plc:author', handle: 'author.bsky.social' } },
      replies,
    },
  };
}

const uriOf = (index: number) => `at://did:plc:replier${index}/app.bsky.feed.post/r${index}`;

/** The URIs `importPostViews` was asked to import, call by call. */
const importedBatches = () =>
  state.importViews.mock.calls.map(([views]) =>
    (views as Array<{ uri: string }>).map((v) => v.uri),
  );

async function settled(postId = POST.id): Promise<void> {
  await originRepliesInFlight(postId);
}

beforeEach(() => {
  resetOriginReplies();
  state.stored.clear();
  state.progress.clear();
  state.originRows.clear();
  for (const mock of [
    state.claim,
    state.release,
    state.backOff,
    state.xrpc,
    state.importViews,
    state.emit,
  ]) {
    mock.mockReset();
  }
  state.claim.mockResolvedValue({ status: 'ok', claimed: [0], claimedAt: 11 });
  // What the import stores becomes "held" for the next read.
  state.importViews.mockImplementation(async (views: Array<{ uri: string }>) => {
    for (const view of views) state.stored.add(view.uri);
    return views.map((view) => view.uri);
  });
});

describe('the first view', () => {
  it('answers at once that the replies are on their way, then imports the first page in the background', async () => {
    state.xrpc.mockResolvedValue(thread([reply(1), reply(2), reply(3)]));

    const notice = await originRepliesForFirstPage(POST, 'viewer-1');

    expect(notice).toEqual({ origin: { status: 'importing', network: 'bluesky' }, more: false });
    expect(state.claim).toHaveBeenCalledWith({
      budget: 'list',
      source: 'atproto',
      host: 'bluesky',
      person: 'viewer-1',
      posts: [{ postId: originRepliesKeys.firstPage(POST.id), intervalMs: FIRST_PAGE_COOLDOWN_MS }],
    });
    await settled();

    expect(state.xrpc).toHaveBeenCalledWith(
      expect.any(String),
      'app.bsky.feed.getPostThread',
      { uri: PARENT, depth: 1, parentHeight: 0 },
      { attempts: 1 },
    );
    expect(state.importViews).toHaveBeenCalledWith(expect.any(Array), 'thread_replies');
    expect(importedBatches()).toEqual([[uriOf(1), uriOf(2), uriOf(3)]]);
    // The post's room hears it, with the post's reply count: the app reads the replies again.
    expect(state.emit).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'post:replied',
        postId: POST.id,
        counts: { replies: 7 },
      }),
    );
    // Done, and nothing past what was imported (the claim lives: nothing is read again).
    state.claim.mockResolvedValue({ status: 'ok', claimed: [], claimedAt: 12 });
    await expect(originRepliesForFirstPage(POST, 'viewer-1')).resolves.toEqual({ more: false });
  });

  it('is the same for a signed-out reader: the first page is imported, counted against nobody', async () => {
    state.xrpc.mockResolvedValue(thread([reply(1)]));

    await expect(originRepliesForFirstPage(POST, undefined)).resolves.toMatchObject({
      origin: { status: 'importing' },
    });
    await settled();

    expect(state.claim).toHaveBeenCalledWith(expect.objectContaining({ person: undefined }));
    expect(importedBatches()).toEqual([[uriOf(1)]]);
  });

  it('imports at most one page, in the origin order, of replies not held yet', async () => {
    state.stored.add(uriOf(2));
    const listed = Array.from({ length: 40 }, (_, index) => reply(index + 1));
    state.xrpc.mockResolvedValue(thread(listed));

    await originRepliesForFirstPage(POST, 'viewer-1');
    await settled();

    const [batch] = importedBatches();
    expect(batch).toHaveLength(REPLIES_PER_IMPORT);
    expect(batch[0]).toBe(uriOf(1));
    expect(batch).not.toContain(uriOf(2));
    expect(batch.at(-1)).toBe(uriOf(REPLIES_PER_IMPORT + 1));
  });

  it('leaves out nested replies, hidden posts and accounts, and blocked domains', async () => {
    state.xrpc.mockResolvedValue(
      thread([
        reply(1),
        reply(2, { parent: 'at://did:plc:x/app.bsky.feed.post/other' }),
        reply(3, { postLabels: [{ src: MODERATION, val: '!hide' }] }),
        reply(4, { authorLabels: [{ src: MODERATION, val: '!takedown' }] }),
        reply(5, { handle: 'promo.spam.example' }),
        reply(6, { type: 'app.bsky.feed.defs#blockedPost' }),
        // Another labeler's verdict is not Bluesky's moderation.
        reply(7, { postLabels: [{ src: 'did:plc:someone', val: '!hide' }] }),
      ]),
    );

    await originRepliesForFirstPage(POST, 'viewer-1');
    await settled();

    expect(importedBatches()).toEqual([[uriOf(1), uriOf(7)]]);
  });

  it('reads nothing when the origin counts no reply Mention lacks', async () => {
    state.originRows.set(POST.id, { replies: 3 });
    await expect(
      originRepliesForFirstPage({ ...POST, stats: { commentsCount: 3 } }, 'viewer-1'),
    ).resolves.toBeUndefined();
    state.originRows.set(POST.id, { replies: 0 });
    await expect(originRepliesForFirstPage(POST, 'viewer-1')).resolves.toBeUndefined();
    expect(state.claim).not.toHaveBeenCalled();

    // More at the origin than here: read.
    state.originRows.set(POST.id, { replies: 4 });
    state.xrpc.mockResolvedValue(thread([reply(1)]));
    await expect(
      originRepliesForFirstPage({ ...POST, stats: { commentsCount: 3 } }, 'viewer-1'),
    ).resolves.toMatchObject({ origin: { status: 'importing' } });
    await settled();
  });

  it('reads nothing for a native post', async () => {
    const native: RepliesPost = { ...POST, federation: undefined };
    await expect(originRepliesForFirstPage(native, 'viewer-1')).resolves.toBeUndefined();
    await expect(importNextOriginReplies(native, 'viewer-1', 0)).resolves.toBeUndefined();
    expect(state.claim).not.toHaveBeenCalled();
  });
});

describe('the cooldown', () => {
  it('reads the origin once: a view while the claim lives asks it nothing', async () => {
    state.xrpc.mockResolvedValue(thread([reply(1)]));
    await originRepliesForFirstPage(POST, 'viewer-1');
    await settled();

    // The claim of the first page is alive: nothing is due.
    state.claim.mockResolvedValue({ status: 'ok', claimed: [], claimedAt: 12 });
    await expect(originRepliesForFirstPage(POST, 'viewer-2')).resolves.toEqual({ more: false });
    expect(state.xrpc).toHaveBeenCalledTimes(1);
  });

  it('says the replies are still on their way while another view imports them', async () => {
    let finish: (value: unknown) => void = () => {};
    state.xrpc.mockReturnValue(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    await originRepliesForFirstPage(POST, 'viewer-1');
    await expect(originRepliesForFirstPage(POST, 'viewer-2')).resolves.toMatchObject({
      origin: { status: 'importing' },
    });
    finish(thread([]));
    await settled();
    expect(state.claim).toHaveBeenCalledTimes(1);
  });

  it('never claims "no replies" when a budget refused the first read', async () => {
    state.claim.mockResolvedValue({ status: 'host-rate' });
    await expect(originRepliesForFirstPage(POST, 'viewer-1')).resolves.toEqual({
      origin: { status: 'failed', network: 'bluesky' },
      more: false,
    });
    expect(state.xrpc).not.toHaveBeenCalled();
  });
});

describe('pagination', () => {
  it('walks the origin list a page at a time for a signed-in reader who reached the end', async () => {
    const listed = Array.from({ length: 60 }, (_, index) => reply(index + 1));
    state.xrpc.mockResolvedValue(thread(listed));

    await originRepliesForFirstPage(POST, 'viewer-1');
    await settled();
    state.claim.mockResolvedValueOnce({ status: 'ok', claimed: [], claimedAt: 12 });
    await expect(originRepliesForFirstPage(POST, 'viewer-1')).resolves.toEqual({ more: true });

    await expect(importNextOriginReplies(POST, 'viewer-1', 5_000)).resolves.toEqual({ more: true });
    expect(state.claim).toHaveBeenLastCalledWith(
      expect.objectContaining({
        person: 'viewer-1',
        posts: [
          {
            postId: originRepliesKeys.nextPage(POST.id, REPLIES_PER_IMPORT),
            intervalMs: NEXT_PAGE_CLAIM_MS,
          },
        ],
      }),
    );

    await expect(importNextOriginReplies(POST, 'viewer-1', 5_000)).resolves.toEqual({
      more: false,
    });

    const batches = importedBatches();
    expect(batches.map((batch) => batch.length)).toEqual([25, 25, 10]);
    expect(batches[1][0]).toBe(uriOf(26));
    expect(batches[2].at(-1)).toBe(uriOf(60));
    // At the end of the list: nothing more is read.
    await expect(importNextOriginReplies(POST, 'viewer-1', 5_000)).resolves.toEqual({
      more: false,
    });
    expect(state.xrpc).toHaveBeenCalledTimes(3);
  });

  it('ends the list for a page a budget refused, so the reader is not sent straight back', async () => {
    const listed = Array.from({ length: 30 }, (_, index) => reply(index + 1));
    state.xrpc.mockResolvedValue(thread(listed));
    await originRepliesForFirstPage(POST, 'viewer-1');
    await settled();

    state.claim.mockResolvedValue({ status: 'person' });
    await expect(importNextOriginReplies(POST, 'viewer-1', 5_000)).resolves.toEqual({
      more: false,
    });
    expect(state.xrpc).toHaveBeenCalledTimes(1);
  });

  it('does not hold the pages back on replies the admission policy refused', async () => {
    const listed = Array.from({ length: 30 }, (_, index) => reply(index + 1));
    state.xrpc.mockResolvedValue(thread(listed));
    // The first page is refused whole: nothing is stored.
    state.importViews.mockResolvedValueOnce([]);

    await originRepliesForFirstPage(POST, 'viewer-1');
    await settled();
    await importNextOriginReplies(POST, 'viewer-1', 5_000);

    expect(importedBatches()[1]).toEqual(listed.slice(25).map((_, index) => uriOf(26 + index)));
  });

  it('answers a page that waited too long as still importing, and goes on in the background', async () => {
    const listed = Array.from({ length: 30 }, (_, index) => reply(index + 1));
    state.xrpc.mockResolvedValueOnce(thread(listed));
    await originRepliesForFirstPage(POST, 'viewer-1');
    await settled();

    let finish: (value: unknown) => void = () => {};
    state.xrpc.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    await expect(importNextOriginReplies(POST, 'viewer-1', 20)).resolves.toMatchObject({
      origin: { status: 'importing' },
    });
    finish(thread(listed));
    await settled();
    expect(importedBatches()).toHaveLength(2);
  });
});

describe('a failure', () => {
  it('says so, rests a throttling AppView and gives the claim back for a retry', async () => {
    state.xrpc.mockRejectedValue(new XrpcError('throttled', 429, 30_000));

    await originRepliesForFirstPage(POST, 'viewer-1');
    await settled();

    expect(state.importViews).not.toHaveBeenCalled();
    expect(state.backOff).toHaveBeenCalledWith('bluesky', expect.any(Number));
    expect(state.backOff.mock.calls[0][1]).toBeGreaterThanOrEqual(30);
    expect(state.release).toHaveBeenCalledWith([originRepliesKeys.firstPage(POST.id)], 11, 'list', {
      person: 'viewer-1',
    });
    // The room hears it too, so the app stops waiting.
    expect(state.emit).toHaveBeenCalled();
    state.claim.mockResolvedValue({ status: 'backoff' });
    await expect(originRepliesForFirstPage(POST, 'viewer-1')).resolves.toEqual({
      origin: { status: 'failed', network: 'bluesky' },
      more: false,
    });
  });

  it('retries on the next read once the claim was given back', async () => {
    state.xrpc.mockRejectedValueOnce(new XrpcError('down', undefined));
    await originRepliesForFirstPage(POST, 'viewer-1');
    await settled();
    expect(state.release).toHaveBeenCalled();

    state.xrpc.mockResolvedValue(thread([reply(1)]));
    await originRepliesForFirstPage(POST, 'viewer-1');
    await settled();
    expect(importedBatches()).toEqual([[uriOf(1)]]);
  });

  it('keeps the claim when the post itself cannot be read at its origin', async () => {
    state.xrpc.mockRejectedValue(new XrpcError('not found', 400));
    await originRepliesForFirstPage(POST, 'viewer-1');
    await settled();
    expect(state.release).not.toHaveBeenCalled();
    expect(state.backOff).not.toHaveBeenCalled();
  });

  it('is a failure, not an import, when the import itself throws', async () => {
    state.xrpc.mockResolvedValue(thread([reply(1)]));
    state.importViews.mockRejectedValueOnce(new Error('db down'));
    await originRepliesForFirstPage(POST, 'viewer-1');
    await settled();
    state.claim.mockResolvedValue({ status: 'ok', claimed: [], claimedAt: 12 });
    await expect(originRepliesForFirstPage(POST, 'viewer-1')).resolves.toMatchObject({
      origin: { status: 'failed' },
    });
  });
});
