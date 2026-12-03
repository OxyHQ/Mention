import { describe, expect, it } from 'bun:test';
import { createSnapshotReader } from '../casualtySnapshotReader';
import { exampleSnapshot } from '../../../__tests__/helpers/topicContextFixtures';

describe('the snapshot reader', () => {
  it('reads the store once for a minute of requests, then again', async () => {
    let reads = 0;
    let time = 0;
    const reader = createSnapshotReader({
      read: async () => (reads++, exampleSnapshot),
      now: () => time,
    });
    await Promise.all([reader.latest('example-series'), reader.latest('example-series')]);
    time = 59_000;
    await reader.latest('example-series');
    expect(reads).toBe(1);
    time = 61_000;
    await reader.latest('example-series');
    expect(reads).toBe(2);
  });

  it('does not cache a failed read', async () => {
    let reads = 0;
    const reader = createSnapshotReader({
      read: async () => {
        reads++;
        if (reads === 1) throw new Error('database is down');
        return exampleSnapshot;
      },
    });
    await expect(reader.latest('example-series')).rejects.toThrow('database is down');
    expect(await reader.latest('example-series')).toEqual(exampleSnapshot);
  });

  it('keeps series apart', async () => {
    const reader = createSnapshotReader({
      read: async (series) => ({ ...exampleSnapshot, source: series }),
    });
    expect((await reader.latest('a'))?.source).toBe('a');
    expect((await reader.latest('b'))?.source).toBe('b');
  });
});
