/**
 * The edge purge of a profile's page: an erased account's page and a renamed account's old address must leave the edge.
 *
 * The queue, the origin caches and the HTTP call are the seams, as in `postPageEdgePurge.test.ts`. Production's incident
 * (2026-12-31): Oxy answered 404 for an erased account at once, Mention's origin too, and the edge's copy of `/@handle` went on being
 * served as a 200 for over an hour because only post pages were ever purged.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  enqueue: vi.fn(),
  invalidateProfileOgCards: vi.fn(),
  invalidateProfilesByHandle: vi.fn(),
  knownHandlesOf: vi.fn(),
  incrementCounter: vi.fn(),
  error: vi.fn(),
  warn: vi.fn(),
  token: 'test-purge-token' as string | undefined,
}));

vi.mock('../../queue/producers', () => ({ enqueuePostPageEdgePurge: mocks.enqueue }));
vi.mock('../../services/webshell/webShellOgCache', () => ({
  invalidateProfileOgCards: mocks.invalidateProfileOgCards,
  invalidatePostOgCards: vi.fn(),
}));
vi.mock('../../services/posts/postDetailCache', () => ({ invalidateMany: vi.fn() }));
vi.mock('../../services/accounts/profileByHandle', () => ({
  knownHandlesOf: mocks.knownHandlesOf,
  invalidateProfilesByHandle: mocks.invalidateProfilesByHandle,
}));
vi.mock('../../utils/metrics', () => ({ metrics: { incrementCounter: mocks.incrementCounter } }));
vi.mock('../../utils/logger', () => ({
  logger: { error: mocks.error, warn: mocks.warn, info: vi.fn(), debug: vi.fn() },
}));
vi.mock('../../config', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../config')>();
  return {
    ...actual,
    config: {
      ...actual.config,
      web: { ...actual.config.web, origin: 'https://mention.org', aliasOrigins: [] },
      edgePurge: {
        enabled: true,
        zones: [{ host: 'mention.org', zoneId: 'ddc06f6e288850f424a6c06d24fbd605' }],
      },
    },
    getCloudflarePurgeToken: () => mocks.token,
  };
});

import {
  profilePageHandles,
  profilePagePrefix,
  purgeProfilePages,
  runProfilePagePurge,
} from '../../services/webshell/profilePageEdgePurge';
import { processPostPageEdgePurgeJob } from '../../services/webshell/postPageEdgePurgeJob';
import type { Job } from 'bullmq';
import type { PostPageEdgePurgeJobData } from '../../queue/types';

const fetchMock = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  mocks.token = 'test-purge-token';
  mocks.enqueue.mockResolvedValue(true);
  mocks.knownHandlesOf.mockResolvedValue([]);
  mocks.invalidateProfileOgCards.mockResolvedValue(undefined);
  mocks.invalidateProfilesByHandle.mockResolvedValue(undefined);
  vi.stubGlobal('fetch', fetchMock);
  fetchMock.mockImplementation(
    async () =>
      new Response(JSON.stringify({ success: true, errors: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
  );
});

describe('the handles a profile page is purged under', () => {
  it('are each as given and in lower case, once, without an @ or anything that is not one path segment', () => {
    expect(
      profilePageHandles(['@QATest', 'qatest', ' nate ', '', 'a/b', 'has space', 'x?y']),
    ).toEqual(['QATest', 'qatest', 'nate']);
  });

  it('is the prefix host/@handle, which covers the trailing slash, a sub-tab and any query', () => {
    expect(profilePagePrefix('qatest')).toBe('mention.org/@qatest');
    expect(profilePagePrefix('qatest', 'https://mention.earth')).toBe('mention.earth/@qatest');
  });
});

describe('purgeProfilePages', () => {
  it("evicts the origin cards first, then queues a purge of the erased account's handle and every handle it was read by", async () => {
    mocks.knownHandlesOf.mockResolvedValue(['qatest20261231', 'oldname']);
    await purgeProfilePages({ oxyUserId: 'u1', usernames: ['QATest20261231'] }, 'account_erased');
    expect(mocks.invalidateProfileOgCards).toHaveBeenCalledWith(
      expect.arrayContaining(['qatest20261231', 'oldname', 'QATest20261231']),
      ['u1'],
    );
    expect(mocks.invalidateProfilesByHandle).toHaveBeenCalledWith(['u1']);
    expect(mocks.enqueue).toHaveBeenCalledTimes(1);
    const [data] = mocks.enqueue.mock.calls[0];
    expect(data.kind).toBe('profiles');
    expect(data.reason).toBe('account_erased');
    expect(data.handles).toEqual(
      expect.arrayContaining(['qatest20261231', 'oldname', 'QATest20261231']),
    );
  });

  it("queues 30 handles to a job, Cloudflare's limit of a call", async () => {
    const many = Array.from({ length: 65 }, (_, i) => `h${i}`);
    await purgeProfilePages({ usernames: many }, 'profile_changed');
    expect(mocks.enqueue.mock.calls.map(([data]) => data.handles.length)).toEqual([30, 30, 5]);
  });

  it("does nothing at the edge when purging is off, but still drops the origin's cards", async () => {
    const { config } = await import('../../config');
    (config.edgePurge as { enabled: boolean }).enabled = false;
    try {
      await purgeProfilePages({ oxyUserId: 'u1', usernames: ['nate'] }, 'account_erased');
      expect(mocks.invalidateProfileOgCards).toHaveBeenCalled();
      expect(mocks.enqueue).not.toHaveBeenCalled();
    } finally {
      (config.edgePurge as { enabled: boolean }).enabled = true;
    }
  });

  it('never rejects: a queue that fails costs the page its lifetime, not the action', async () => {
    mocks.enqueue.mockRejectedValue(new Error('redis is down'));
    await expect(
      purgeProfilePages({ oxyUserId: 'u1', usernames: ['nate'] }, 'account_erased'),
    ).resolves.toBeUndefined();
    expect(mocks.error).toHaveBeenCalled();
  });

  it('never rejects when the handles cannot be read either', async () => {
    mocks.knownHandlesOf.mockRejectedValue(new Error('redis is down'));
    mocks.invalidateProfileOgCards.mockRejectedValue(new Error('redis is down'));
    await expect(
      purgeProfilePages({ oxyUserId: 'u1', usernames: ['nate'] }, 'profile_changed'),
    ).resolves.toBeUndefined();
  });
});

describe('the worker', () => {
  it("purges host/@handle in the web host's zone, with the token, and counts the pages", async () => {
    await runProfilePagePurge(['qatest20261231'], 'account_erased');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toContain('/zones/ddc06f6e288850f424a6c06d24fbd605/purge_cache');
    expect(JSON.parse(init.body as string)).toEqual({ prefixes: ['mention.org/@qatest20261231'] });
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer test-purge-token');
    expect(mocks.invalidateProfileOgCards).toHaveBeenCalledWith(['qatest20261231']);
    expect(mocks.incrementCounter).toHaveBeenCalledWith(expect.any(String), 1, {
      reason: 'account_erased',
    });
  });

  it("is the queue's `profiles` job, retried when Cloudflare fails", async () => {
    fetchMock.mockImplementation(async () => new Response('{}', { status: 503 }));
    const data: PostPageEdgePurgeJobData = {
      kind: 'profiles',
      handles: ['qatest20261231'],
      reason: 'account_erased',
    };
    await expect(
      processPostPageEdgePurgeJob({
        data,
        attemptsMade: 0,
        opts: { attempts: 8 },
      } as unknown as Job<PostPageEdgePurgeJobData>),
    ).rejects.toBeDefined();
  });
});
