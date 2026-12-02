/**
 * The eviction job's pace, its run budget, its off switch, and the rule that an
 * evicted entry always releases its file: deleted, or left with ANOTHER Mention
 * record that still holds it — never deleted under a live holder.
 *
 * The constants are pinned here (not read from the environment) so the pace
 * arithmetic below is exact.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { mocks, switches } = vi.hoisted(() => ({
  mocks: {
    deleteCachedMedia: vi.fn(),
    findEvictableMediaCacheEntries: vi.fn(),
    markMediaCacheEvicted: vi.fn(),
    findHeldCacheFileIds: vi.fn(),
  },
  switches: { evictionEnabled: true },
}));

vi.mock('../../services/media/mediaCache/constants', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../services/media/mediaCache/constants')>()),
  MEDIA_CACHE_EVICTION_BATCH_SIZE: 500,
  MEDIA_CACHE_EVICTION_CONCURRENCY: 3,
  MEDIA_CACHE_EVICTION_DELETES_PER_MINUTE: 120,
  MEDIA_CACHE_EVICTION_RUN_BUDGET_MS: 480_000,
  get MEDIA_CACHE_EVICTION_ENABLED() {
    return switches.evictionEnabled;
  },
}));

vi.mock('../../services/media/mediaCache/oxyMediaStore', () => ({
  isMediaStoreThrottled: () => false,
  isAbsentFromCacheNamespace: () => false,
  isMediaCacheEnabled: () => true,
  deleteCachedMedia: mocks.deleteCachedMedia,
}));

vi.mock('../../db/federation/mediaCacheRepository', () => ({
  findEvictableMediaCacheEntries: mocks.findEvictableMediaCacheEntries,
  markMediaCacheEvicted: mocks.markMediaCacheEvicted,
}));

/**
 * The guard (`cacheFileGuard.ts`, exercised against real Postgres in
 * `mediaCacheFileGuard.test.ts`) reduced to its decisions, so this file pins
 * the job's pace and outcomes: files another record holds are kept, the rest
 * deleted, a failure rolls back (no claim), a success commits the claim.
 */
vi.mock('../../services/media/mediaCache/cacheFileGuard', () => ({
  isCacheFileLockBusy: (error: unknown) => (error as { code?: string })?.code === '55P03',
  releaseCacheFiles: async (
    fileIds: string[],
    options: { excludeRemoteUrls?: string[]; claim?: (tx: unknown) => Promise<boolean> } = {},
  ) => {
    const held: Set<string> = await mocks.findHeldCacheFileIds({}, fileIds, {
      excludeRemoteUrls: options.excludeRemoteUrls,
    });
    const toDelete = fileIds.filter((id) => !held.has(id));
    const results = await Promise.allSettled(toDelete.map((id) => mocks.deleteCachedMedia(id)));
    const failed = results.find((r): r is PromiseRejectedResult => r.status === 'rejected');
    if (failed) return { outcome: 'failed', reason: failed.reason };
    await options.claim?.({});
    return { outcome: 'released', deleted: toDelete, kept: fileIds.filter((id) => held.has(id)) };
  },
}));

import { runEvictionOnce } from '../../services/media/mediaCache/evictionJob';

function candidate(index: number, poster = false) {
  return {
    remoteUrl: `https://remote.example/old-${index}.mp4`,
    oxyFileId: `file_${index}`,
    posterFileId: poster ? `poster_${index}` : undefined,
  };
}

/** A clock the pauses advance, so the run budget is measured on it. */
function fakeClock() {
  let now = 1_800_000_000_000;
  const pauses: number[] = [];
  return {
    pauses,
    now: () => now,
    pause: async (ms: number) => {
      pauses.push(ms);
      now += ms;
    },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  switches.evictionEnabled = true;
  mocks.deleteCachedMedia.mockResolvedValue(undefined);
  mocks.findHeldCacheFileIds.mockResolvedValue(new Set());
});

describe('the eviction job', () => {
  it('paces its deletes at the configured rate, and does not wait after the last group', async () => {
    // 7 entries in groups of 3: 3 + 3 + 1, one with a poster (a second delete).
    mocks.findEvictableMediaCacheEntries.mockResolvedValue([
      candidate(0, true),
      ...Array.from({ length: 6 }, (_, i) => candidate(i + 1)),
    ]);
    const clock = fakeClock();

    await runEvictionOnce(clock);

    // 120 a minute is 500 ms a delete: 4 deletes, then 3, then none after the last.
    expect(clock.pauses).toEqual([2000, 1500]);
    expect(mocks.deleteCachedMedia).toHaveBeenCalledTimes(8);
    expect(mocks.markMediaCacheEvicted).toHaveBeenCalledTimes(7);
  });

  it('selects at most the configured batch, through the idle index', async () => {
    mocks.findEvictableMediaCacheEntries.mockResolvedValue([]);
    await runEvictionOnce(fakeClock());
    expect(mocks.findEvictableMediaCacheEntries).toHaveBeenCalledWith(expect.any(Date), 500);
  });

  it('stops starting deletes at its run budget', async () => {
    // Each group of 3 deletes waits 1.5 s; a 480 s budget fits 320 groups.
    mocks.findEvictableMediaCacheEntries.mockResolvedValue(
      Array.from({ length: 1200 }, (_, i) => candidate(i)),
    );
    const clock = fakeClock();

    await runEvictionOnce(clock);

    expect(mocks.markMediaCacheEvicted).toHaveBeenCalledTimes(320 * 3);
  });

  it('does nothing when switched off', async () => {
    switches.evictionEnabled = false;
    mocks.findEvictableMediaCacheEntries.mockResolvedValue([candidate(0)]);

    await runEvictionOnce(fakeClock());

    expect(mocks.findEvictableMediaCacheEntries).not.toHaveBeenCalled();
    expect(mocks.deleteCachedMedia).not.toHaveBeenCalled();
  });

  it('keeps a file another record holds, and still evicts the entry', async () => {
    const entry = candidate(0, true);
    mocks.findEvictableMediaCacheEntries.mockResolvedValue([entry]);
    // Oxy keeps one cache row per content hash: another entry shows the same video.
    mocks.findHeldCacheFileIds.mockResolvedValue(new Set([entry.oxyFileId]));

    await runEvictionOnce(fakeClock());

    // Only the entry's own row is excluded from the holder check.
    expect(mocks.findHeldCacheFileIds).toHaveBeenCalledWith(
      expect.anything(),
      [entry.oxyFileId, entry.posterFileId],
      { excludeRemoteUrls: [entry.remoteUrl] },
    );
    expect(mocks.deleteCachedMedia).toHaveBeenCalledTimes(1);
    expect(mocks.deleteCachedMedia).toHaveBeenCalledWith(entry.posterFileId);
    expect(mocks.markMediaCacheEvicted).toHaveBeenCalledWith(entry.remoteUrl, {});
  });

  it('defers an entry whose file is locked by another writer, and carries on', async () => {
    mocks.findEvictableMediaCacheEntries.mockResolvedValue([candidate(0), candidate(1)]);
    mocks.findHeldCacheFileIds.mockRejectedValueOnce(
      Object.assign(new Error('canceling statement due to lock timeout'), { code: '55P03' }),
    );

    await runEvictionOnce(fakeClock());

    expect(mocks.markMediaCacheEvicted).toHaveBeenCalledTimes(1);
    expect(mocks.markMediaCacheEvicted).toHaveBeenCalledWith(candidate(1).remoteUrl, {});
  });

  it('deletes nothing, and evicts nothing, when the holder check cannot answer', async () => {
    mocks.findEvictableMediaCacheEntries.mockResolvedValue([candidate(0)]);
    mocks.findHeldCacheFileIds.mockRejectedValue(new Error('connection reset'));

    await expect(runEvictionOnce(fakeClock())).rejects.toThrow('connection reset');

    expect(mocks.deleteCachedMedia).not.toHaveBeenCalled();
    expect(mocks.markMediaCacheEvicted).not.toHaveBeenCalled();
  });
});
