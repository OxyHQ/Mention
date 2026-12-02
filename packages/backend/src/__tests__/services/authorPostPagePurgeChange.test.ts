/**
 * An author is swept off the edge on the CHANGE to hidden, not on every check
 * that finds them hidden (`services/webshell/authorPostPagePurge.ts`).
 *
 * An author who stays hidden keeps receiving invalidations, and each one used
 * to sweep every post of theirs again: 1,067 sweeps in the first two hours
 * after the 2026-11-28 release, flooding the purge queue and firing
 * `oxy-mention-post-page-edge-purge-failed`. Real rows; the purge, the policy
 * and the mark's cache are the seams. The suite has no Redis, so the mark's
 * cache gets a memory store here; every other cache keeps its Redis-less
 * behaviour.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  purgePostPages: vi.fn(),
  authorSeoPolicy: vi.fn(),
  store: new Map<string, unknown>(),
  failReads: false,
}));

vi.mock('../../services/webshell/postPageEdgePurge', () => ({
  purgePostPages: mocks.purgePostPages,
}));
vi.mock('../../services/webshell/postPageAuthorPolicy', () => ({
  authorSeoPolicy: mocks.authorSeoPolicy,
}));
vi.mock('../../utils/cache', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../utils/cache')>();
  const { createMemoryCache } = await import('../helpers/memoryCache');
  return {
    ...actual,
    createCache: (config: Parameters<typeof actual.createCache>[0]) => {
      if (config.name !== 'AuthorHiddenSweepCache') return actual.createCache(config);
      const memory = createMemoryCache(mocks.store);
      return {
        ...memory,
        get: async <T>(key: string) => {
          if (mocks.failReads) throw new Error('redis unreachable');
          return memory.get<T>(key);
        },
      };
    },
  };
});

import { closePostgres, connectPostgres } from '../../db/postgres';
import { runAuthorPostPagePurge } from '../../services/webshell/authorPostPagePurge';
import { clearServiceScope, seedPost, serviceScope } from '../helpers/serviceFixtures';

const scope = serviceScope('author-purge-change');
const HIDDEN = { visible: false, indexable: false };
const VISIBLE = { visible: true, indexable: true };

beforeAll(() => connectPostgres());
afterAll(() => closePostgres());
beforeEach(() => {
  vi.clearAllMocks();
  mocks.store.clear();
  mocks.failReads = false;
  mocks.purgePostPages.mockResolvedValue(undefined);
});
afterEach(() => clearServiceScope(scope));

describe('an author who stays hidden', () => {
  it('is swept once, and skipped by every later check while hidden', async () => {
    const author = scope.user('stays-hidden');
    await seedPost(scope, { oxyUserId: author });
    await seedPost(scope, { oxyUserId: author });
    mocks.authorSeoPolicy.mockResolvedValue(HIDDEN);

    expect(await runAuthorPostPagePurge(author)).toEqual({ swept: 2 });
    expect(await runAuthorPostPagePurge(author)).toEqual({ swept: 0, unchanged: true });
    expect(await runAuthorPostPagePurge(author)).toEqual({ swept: 0, unchanged: true });

    expect(mocks.purgePostPages).toHaveBeenCalledTimes(1);
  });

  it('is swept again after being seen visible, on the next change to hidden', async () => {
    const author = scope.user('flips');
    const post = await seedPost(scope, { oxyUserId: author });

    mocks.authorSeoPolicy.mockResolvedValue(HIDDEN);
    await runAuthorPostPagePurge(author);
    mocks.authorSeoPolicy.mockResolvedValue(VISIBLE);
    expect(await runAuthorPostPagePurge(author)).toEqual({ swept: 0 });
    mocks.authorSeoPolicy.mockResolvedValue(HIDDEN);
    expect(await runAuthorPostPagePurge(author)).toEqual({ swept: 1 });

    expect(mocks.purgePostPages).toHaveBeenCalledTimes(2);
    expect(mocks.purgePostPages).toHaveBeenLastCalledWith([post.id], 'author_hidden', {
      priority: 'sweep',
    });
  });

  it('is not taken for swept while the purge queue refused any of it', async () => {
    const author = scope.user('refused');
    await seedPost(scope, { oxyUserId: author });
    mocks.authorSeoPolicy.mockResolvedValue(HIDDEN);
    mocks.purgePostPages.mockResolvedValueOnce(false);

    expect(await runAuthorPostPagePurge(author)).toEqual({ swept: 1 });
    expect(await runAuthorPostPagePurge(author)).toEqual({ swept: 1 });
    expect(await runAuthorPostPagePurge(author)).toEqual({ swept: 0, unchanged: true });
  });

  it('is never skipped on another author’s mark', async () => {
    const first = scope.user('first');
    const second = scope.user('second');
    await seedPost(scope, { oxyUserId: first });
    await seedPost(scope, { oxyUserId: second });
    mocks.authorSeoPolicy.mockResolvedValue(HIDDEN);

    await runAuthorPostPagePurge(first);
    expect(await runAuthorPostPagePurge(second)).toEqual({ swept: 1 });
  });

  it('is swept as before when the mark cannot be read', async () => {
    const author = scope.user('no-cache');
    await seedPost(scope, { oxyUserId: author });
    mocks.authorSeoPolicy.mockResolvedValue(HIDDEN);

    await runAuthorPostPagePurge(author);
    mocks.failReads = true;
    expect(await runAuthorPostPagePurge(author)).toEqual({ swept: 1 });
    expect(mocks.purgePostPages).toHaveBeenCalledTimes(2);
  });
});
