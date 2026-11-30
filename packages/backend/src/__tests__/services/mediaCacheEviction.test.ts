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

vi.mock('../../db/federation/mediaCacheHolders', () => ({
  findHeldCacheFileIds: mocks.findHeldCacheFileIds,
}));

vi.mock('../../db/postgres', () => ({ getDb: () => ({}) }));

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

    // The group's own rows are excluded from the holder check.
    expect(mocks.findHeldCacheFileIds).toHaveBeenCalledWith(
      expect.anything(),
      [entry.oxyFileId, entry.posterFileId],
      { excludeRemoteUrls: [entry.remoteUrl] },
    );
    expect(mocks.deleteCachedMedia).toHaveBeenCalledTimes(1);
    expect(mocks.deleteCachedMedia).toHaveBeenCalledWith(entry.posterFileId);
    expect(mocks.markMediaCacheEvicted).toHaveBeenCalledWith(entry.remoteUrl);
  });

  it('deletes nothing, and evicts nothing, when the holder check cannot answer', async () => {
    mocks.findEvictableMediaCacheEntries.mockResolvedValue([candidate(0)]);
    mocks.findHeldCacheFileIds.mockRejectedValue(new Error('connection reset'));

    await expect(runEvictionOnce(fakeClock())).rejects.toThrow('connection reset');

    expect(mocks.deleteCachedMedia).not.toHaveBeenCalled();
    expect(mocks.markMediaCacheEvicted).not.toHaveBeenCalled();
  });
});
