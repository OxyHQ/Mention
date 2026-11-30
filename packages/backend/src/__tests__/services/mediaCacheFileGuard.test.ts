/**
 * The cache file guard against REAL Postgres: no gap between "nothing holds this
 * file" and its delete (`services/media/mediaCache/cacheFileGuard.ts`).
 *
 * Two connections from the pool play the two writers. The Oxy delete and Oxy's
 * liveness answer are the transport seams, so a test can make the recorder act
 * exactly between the deleter's holders lookup and its delete, the moment the
 * lock exists for.
 *
 * Every row names a URL and file this file created, so the shared database is safe.
 */

import { randomUUID } from 'node:crypto';
import { eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { markMediaCacheEvicted } from '../../db/federation/mediaCacheRepository';
import { closePostgres, connectPostgres, getDb } from '../../db/postgres';
import { federatedMediaCache } from '../../db/schema/federation';
import {
  CachedFileGoneError,
  recordCachedMedia,
  releaseCacheFiles,
} from '../../services/media/mediaCache/cacheFileGuard';

const urls: string[] = [];
const url = (label: string) => {
  const value = `https://remote.example/guard/${label}-${randomUUID()}.png`;
  urls.push(value);
  return value;
};
const fid = (label: string) => `guard-${label}-${randomUUID().slice(0, 8)}`;
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function rowOf(remoteUrl: string) {
  const [row] = await getDb()
    .select({ state: federatedMediaCache.state, oxyFileId: federatedMediaCache.oxyFileId })
    .from(federatedMediaCache)
    .where(eq(federatedMediaCache.remoteUrl, remoteUrl));
  return row;
}

/** A cached entry idle long enough to evict, and a pending one about to record. */
async function seed(file: string) {
  const evicting = url('evicting');
  const recording = url('recording');
  await getDb()
    .insert(federatedMediaCache)
    .values([
      { remoteUrl: evicting, state: 'cached', oxyFileId: file },
      { remoteUrl: recording, state: 'pending' },
    ]);
  return { evicting, recording };
}

const facts = (file: string) => ({ oxyFileId: file, contentType: 'image/png', sizeBytes: 10 });

beforeAll(async () => {
  await connectPostgres();
});

afterAll(async () => {
  await getDb().delete(federatedMediaCache).where(inArray(federatedMediaCache.remoteUrl, urls));
  await closePostgres();
});

describe('the cache file guard', () => {
  it('makes a recorder arriving between the holders check and the delete wait, then refuse the deleted file', async () => {
    const file = fid('race');
    const { evicting, recording } = await seed(file);
    const deletedInOxy = new Set<string>();
    let recorder: Promise<unknown> | undefined;
    let recorderSettled = false;
    let recordingRowDuringDelete: string | undefined;

    const release = await releaseCacheFiles([file], {
      excludeRemoteUrls: [evicting],
      claim: (tx) => markMediaCacheEvicted(evicting, tx),
      deleteFile: async (id) => {
        // The holders check has run and found the file unheld. The worker now
        // tries to record the SAME file (Oxy's dedupe handed it back) on its
        // own connection.
        recorder = recordCachedMedia(recording, facts(file), {
          liveFiles: async (ids) =>
            new Set(ids.filter((candidate) => !deletedInOxy.has(candidate))),
        }).finally(() => {
          recorderSettled = true;
        });
        recorder.catch(() => undefined);
        await pause(400);
        // It cannot have committed: it is waiting on the file's lock.
        recordingRowDuringDelete = (await rowOf(recording))?.state;
        expect(recorderSettled).toBe(false);
        deletedInOxy.add(id);
      },
    });

    expect(release).toEqual({ outcome: 'released', deleted: [file], kept: [] });
    expect(recordingRowDuringDelete).toBe('pending');
    // Once the evictor commits, the recorder gets the lock, finds the file gone
    // in Oxy, and records nothing.
    await expect(recorder).rejects.toBeInstanceOf(CachedFileGoneError);
    expect(await rowOf(recording)).toEqual({ state: 'pending', oxyFileId: null });
    expect(await rowOf(evicting)).toEqual({ state: 'evicted', oxyFileId: null });
  });

  it('makes the evictor keep a file a recorder committed first', async () => {
    const file = fid('first');
    const { evicting, recording } = await seed(file);
    await recordCachedMedia(recording, facts(file), { liveFiles: async (ids) => new Set(ids) });
    const deleted: string[] = [];

    const release = await releaseCacheFiles([file], {
      excludeRemoteUrls: [evicting],
      claim: (tx) => markMediaCacheEvicted(evicting, tx),
      deleteFile: async (id) => {
        deleted.push(id);
      },
    });

    expect(release).toEqual({ outcome: 'released', deleted: [], kept: [file] });
    expect(deleted).toEqual([]);
    // The evicting entry still lets go; the file stays with the other entry.
    expect(await rowOf(evicting)).toEqual({ state: 'evicted', oxyFileId: null });
    expect(await rowOf(recording)).toEqual({ state: 'cached', oxyFileId: file });
  });

  it('rolls the eviction back when the delete fails, so the row still names its file', async () => {
    const file = fid('fails');
    const { evicting } = await seed(file);

    const release = await releaseCacheFiles([file], {
      excludeRemoteUrls: [evicting],
      claim: (tx) => markMediaCacheEvicted(evicting, tx),
      deleteFile: async () => {
        throw new Error('Oxy media store delete failed (HTTP 500)');
      },
    });

    expect(release.outcome).toBe('failed');
    expect(await rowOf(evicting)).toEqual({ state: 'cached', oxyFileId: file });
  });

  it('deletes nothing when the row is no longer cached', async () => {
    const file = fid('gone');
    const { evicting } = await seed(file);
    await markMediaCacheEvicted(evicting);
    const deleted: string[] = [];

    const release = await releaseCacheFiles([file], {
      excludeRemoteUrls: [evicting],
      claim: (tx) => markMediaCacheEvicted(evicting, tx),
      deleteFile: async (id) => {
        deleted.push(id);
      },
    });

    expect(release).toEqual({ outcome: 'skipped' });
    expect(deleted).toEqual([]);
  });

  it('records nothing when Oxy cannot say whether the file is live', async () => {
    const file = fid('unknown');
    const { recording } = await seed(file);

    await expect(
      recordCachedMedia(recording, facts(file), {
        liveFiles: async () => {
          throw new Error('Oxy metadata lookup failed (HTTP 503)');
        },
      }),
    ).rejects.toThrow('HTTP 503');
    expect(await rowOf(recording)).toEqual({ state: 'pending', oxyFileId: null });
  });
});
