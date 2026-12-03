import { describe, expect, it } from 'bun:test';
import type { NewCasualtySnapshot } from '../../../db/topicContext/casualtySnapshotRepository';
import { CASUALTY_SYNC_INTERVAL_MS, createCasualtySync } from '../casualtySync';
import { TECH_FOR_PALESTINE_URL } from '../casualtyFigures';

const SUMMARY = JSON.stringify({
  gaza: {
    last_update: '2026-03-04',
    killed: { total: 12345, children: 2345 },
    injured: { total: 34567 },
  },
});

function harness(
  options: { wanted?: boolean; fetched?: Date | null; reply?: () => Response } = {},
) {
  const stored: NewCasualtySnapshot[] = [];
  const asked: string[] = [];
  let time = Date.parse('2026-03-04T12:00:00Z');
  let fetched = options.fetched ?? null;
  const sync = createCasualtySync({
    fetchImpl: (async (url: string) => {
      asked.push(url);
      return (options.reply ?? (() => new Response(SUMMARY)))();
    }) as unknown as typeof fetch,
    now: () => time,
    wanted: () => options.wanted ?? true,
    lastFetchedAt: async () => fetched,
    insert: async (snapshot) => {
      stored.push(snapshot);
      fetched = new Date(time);
    },
  });
  return { sync, stored, asked, advance: (ms: number) => (time += ms) };
}

describe('the casualty sync', () => {
  it('stores one snapshot of the API answer, with a hash of it', async () => {
    const { sync, stored, asked } = harness();
    expect(await sync.syncIfDue()).toBe('stored');
    expect(asked).toEqual([TECH_FOR_PALESTINE_URL]);
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({
      series: 'gaza',
      source: 'tech-for-palestine',
      killed: 12345,
      children: 2345,
      injured: 34567,
      lastUpdate: '2026-03-04',
    });
    expect(stored[0]?.payloadHash).toMatch(/^[0-9a-f]{64}$/);
  });

  it('asks at once when no API snapshot is stored yet', async () => {
    const { sync, asked } = harness({ fetched: null });
    await sync.syncIfDue();
    expect(asked).toHaveLength(1);
  });

  it('does not ask while the feature is off', async () => {
    const { sync, asked } = harness({ wanted: false });
    expect(await sync.syncIfDue()).toBe('skipped');
    expect(asked).toEqual([]);
  });

  it('does not ask again within six hours of the newest API snapshot', async () => {
    const recent = new Date(
      Date.parse('2026-03-04T12:00:00Z') - CASUALTY_SYNC_INTERVAL_MS + 60_000,
    );
    const { sync, asked, advance } = harness({ fetched: recent });
    expect(await sync.syncIfDue()).toBe('skipped');
    advance(2 * 60_000);
    expect(await sync.syncIfDue()).toBe('stored');
    expect(asked).toHaveLength(1);
  });

  it('does not ask again within six hours of its own attempt, stored or not', async () => {
    const { sync, asked, advance } = harness({
      reply: () => new Response('down', { status: 503 }),
    });
    expect(await sync.syncIfDue()).toBe('failed');
    advance(CASUALTY_SYNC_INTERVAL_MS - 1000);
    expect(await sync.syncIfDue()).toBe('skipped');
    advance(2000);
    expect(await sync.syncIfDue()).toBe('failed');
    expect(asked).toHaveLength(2);
  });

  it('stores nothing for a failure or an answer that is not what the notice states', async () => {
    for (const reply of [
      () => new Response('down', { status: 503 }),
      () => new Response('not json'),
      () => new Response(JSON.stringify({ gaza: { killed: { total: -5, children: 1 } } })),
      () => new Response(SUMMARY, { headers: { 'content-length': String(10 * 1024 * 1024) } }),
    ]) {
      const { sync, stored } = harness({ reply });
      expect(await sync.syncIfDue()).toBe('failed');
      expect(stored).toEqual([]);
    }
  });

  it('never throws, even when the store fails', async () => {
    const sync = createCasualtySync({
      fetchImpl: (async () => new Response(SUMMARY)) as unknown as typeof fetch,
      wanted: () => true,
      lastFetchedAt: async () => null,
      insert: async () => {
        throw new Error('database is down');
      },
    });
    expect(await sync.syncIfDue()).toBe('failed');
  });
});
