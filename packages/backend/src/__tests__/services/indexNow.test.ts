import { describe, expect, it } from 'bun:test';
import {
  INDEXNOW_BATCH_LIMIT,
  INDEXNOW_ENDPOINT,
  INDEXNOW_MAX_ATTEMPTS,
  changedUrls,
  indexNowBatches,
  parseUrlSet,
  submitToIndexNow,
} from '../../services/webshell/indexNow';

/**
 * IndexNow submissions from the sitemap build: only what changed, in batches the
 * protocol accepts, with bounded retries that never throw.
 */

const KEY = '0123456789abcdef0123456789abcdef';
const ORIGIN = 'https://mention.org';

function answering(statuses: number[], headers: Record<string, string> = {}) {
  const calls: { url: string; body: Record<string, unknown> }[] = [];
  let next = 0;
  const fetchImpl = (async (url: string, init: RequestInit) => {
    calls.push({ url, body: JSON.parse(String(init.body)) });
    const status = statuses[Math.min(next++, statuses.length - 1)];
    if (status === 0) throw new Error('connection refused');
    return new Response(null, { status, headers });
  }) as unknown as typeof fetch;
  const waits: number[] = [];
  const sleep = async (ms: number) => {
    waits.push(ms);
  };
  return { calls, fetchImpl, sleep, waits };
}

describe('changedUrls', () => {
  it('names what is new and what moved, never what stayed or left', () => {
    const previous = new Map([
      [`${ORIGIN}/@kept`, '2026-11-01T00:00:00.000Z'],
      [`${ORIGIN}/@moved`, '2026-11-01T00:00:00.000Z'],
      [`${ORIGIN}/@left`, '2026-11-01T00:00:00.000Z'],
      [`${ORIGIN}/p/undated`, undefined],
    ]);
    const current = new Map([
      [`${ORIGIN}/@kept`, '2026-11-01T00:00:00.000Z'],
      [`${ORIGIN}/@moved`, '2026-11-29T00:00:00.000Z'],
      [`${ORIGIN}/@new`, '2026-11-30T00:00:00.000Z'],
      [`${ORIGIN}/p/undated`, undefined],
    ]);
    expect(changedUrls(previous, current)).toEqual([`${ORIGIN}/@moved`, `${ORIGIN}/@new`]);
  });
});

describe('indexNowBatches', () => {
  it('cuts at the protocol limit of 10,000 URLs a POST', () => {
    const urls = Array.from({ length: INDEXNOW_BATCH_LIMIT * 2 + 1 }, (_, i) => `${ORIGIN}/p/${i}`);
    const batches = indexNowBatches(urls);
    expect(batches.map((batch) => batch.length)).toEqual([10_000, 10_000, 1]);
    expect(batches.flat()).toEqual(urls);
    expect(indexNowBatches([])).toEqual([]);
  });
});

describe('parseUrlSet', () => {
  it('reads every loc and lastmod a sitemap states, unescaped', () => {
    const xml =
      '<?xml version="1.0"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">' +
      `<url><loc>${ORIGIN}/@a</loc><lastmod>2026-11-01T00:00:00.000Z</lastmod></url>` +
      `<url><loc>${ORIGIN}/p/1?x=1&amp;y=2</loc><image:image><image:loc>i</image:loc></image:image></url>` +
      '</urlset>';
    expect([...parseUrlSet(xml)]).toEqual([
      [`${ORIGIN}/@a`, '2026-11-01T00:00:00.000Z'],
      [`${ORIGIN}/p/1?x=1&y=2`, undefined],
    ]);
  });
});

describe('submitToIndexNow', () => {
  it('posts each batch with the host, the key and where the key file is', async () => {
    const remote = answering([200]);
    const report = await submitToIndexNow([`${ORIGIN}/@a`, `${ORIGIN}/@b`], {
      key: KEY,
      origin: ORIGIN,
      fetchImpl: remote.fetchImpl,
      sleep: remote.sleep,
    });
    expect(report).toEqual({ submitted: 2, failed: 0, batches: 1, statuses: [200] });
    expect(remote.calls).toEqual([
      {
        url: INDEXNOW_ENDPOINT,
        body: {
          host: 'mention.org',
          key: KEY,
          keyLocation: `${ORIGIN}/${KEY}.txt`,
          urlList: [`${ORIGIN}/@a`, `${ORIGIN}/@b`],
        },
      },
    ]);
  });

  it('retries a throttled or failed batch a bounded number of times, honouring Retry-After', async () => {
    const remote = answering([429, 0, 202], { 'retry-after': '7' });
    const report = await submitToIndexNow([`${ORIGIN}/@a`], {
      key: KEY,
      origin: ORIGIN,
      fetchImpl: remote.fetchImpl,
      sleep: remote.sleep,
    });
    expect(report.submitted).toBe(1);
    expect(remote.calls).toHaveLength(3);
    expect(remote.waits[0]).toBe(7_000);

    const down = answering([503]);
    const failed = await submitToIndexNow([`${ORIGIN}/@a`], {
      key: KEY,
      origin: ORIGIN,
      fetchImpl: down.fetchImpl,
      sleep: down.sleep,
    });
    expect(down.calls).toHaveLength(INDEXNOW_MAX_ATTEMPTS);
    expect(failed).toEqual({ submitted: 0, failed: 1, batches: 1, statuses: [503] });
  });

  it('never retries an answer no retry changes (a key IndexNow cannot verify)', async () => {
    const remote = answering([403]);
    const report = await submitToIndexNow([`${ORIGIN}/@a`], {
      key: KEY,
      origin: ORIGIN,
      fetchImpl: remote.fetchImpl,
      sleep: remote.sleep,
    });
    expect(remote.calls).toHaveLength(1);
    expect(report.failed).toBe(1);
  });

  it('stops at its deadline and counts what it did not send as failed', async () => {
    const remote = answering([200]);
    let clock = 0;
    const urls = Array.from({ length: INDEXNOW_BATCH_LIMIT + 1 }, (_, i) => `${ORIGIN}/p/${i}`);
    const report = await submitToIndexNow(urls, {
      key: KEY,
      origin: ORIGIN,
      fetchImpl: (async (...args: Parameters<typeof fetch>) => {
        clock += 10 * 60_000;
        return remote.fetchImpl(...args);
      }) as typeof fetch,
      sleep: remote.sleep,
      now: () => clock,
    });
    expect(report).toEqual({ submitted: 10_000, failed: 1, batches: 2, statuses: [200, 0] });
  });
});
