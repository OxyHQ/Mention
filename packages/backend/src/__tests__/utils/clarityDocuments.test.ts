import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * `resolveClarityDocuments` is the one door to Clarity's `POST /v1/resolve`. These
 * pin the parts of Clarity's contract it exists to honour: at most 50 URLs a
 * call, and results that answer by position with the URL echoed canonicalised.
 */

const { resolve, cacheEntries, cacheWrite } = vi.hoisted(() => ({
  resolve: vi.fn(),
  cacheWrite: vi.fn(),
  cacheEntries: new Map<string, unknown>(),
}));

/** An in-memory stand-in for the Redis cache, so a hit can be observed. */
vi.mock('../../utils/cache', () => ({
  createCache: () => ({
    getMany: async (keys: string[]) => keys.map((key) => cacheEntries.get(key)),
    setMany: async (
      entries: Iterable<readonly [string, unknown]>,
      options?: { ttlSeconds: number },
    ) => {
      cacheWrite(options);
      for (const [key, value] of entries) cacheEntries.set(key, value);
    },
  }),
}));

vi.mock('../../utils/clarityClient', () => ({
  getClarityClient: async () => ({ indexing: { resolve } }),
}));

import {
  CLARITY_RESOLVE_BATCH,
  cachedClarityDocuments,
  previewableUrls,
  clarityHostedDocument,
  resolveClarityDocuments,
  quotedPostUrls,
  quotedPostUrlMatcher,
  postPreviewableUrls,
} from '../../utils/clarityDocuments';
import { OWN_POST_HOSTS } from '../../utils/ownPostLinks';

function document(url: string) {
  return {
    id: `doc:${url}`,
    title: 'An article',
    canonicalUrl: url,
    type: 'page',
    status: 'indexed',
    authors: [],
    evidence: {},
  };
}

/** Answers like Clarity: one result per requested URL, in request order. */
function answerEveryUrl() {
  resolve.mockImplementation(async ({ urls }: { urls: string[] }) => ({
    data: urls.map((url) => ({ url, status: 'indexed', document: document(url) })),
  }));
}

describe('resolveClarityDocuments', () => {
  beforeEach(() => {
    resolve.mockReset();
    cacheEntries.clear();
    cacheWrite.mockClear();
  });

  it('reads only finished cards on a feed hit without scheduling more crawls', async () => {
    const url = 'https://example.org/card';
    answerEveryUrl();
    await resolveClarityDocuments([url]);
    const hits = await cachedClarityDocuments([url, url, 'https://example.org/unknown']);
    expect([...hits.keys()]).toEqual([url]);
    expect(resolve).toHaveBeenCalledTimes(1);
  });

  it('shares overlapping reads without sharing unrelated results or waits', async () => {
    answerEveryUrl();
    const a = 'https://example.com/a';
    const b = 'https://example.com/b';
    const [first, second] = await Promise.all([
      resolveClarityDocuments([a, b]),
      resolveClarityDocuments([b]),
    ]);
    expect(resolve).toHaveBeenCalledTimes(1);
    expect(first.documents.size).toBe(2);
    expect([...second.documents.keys()]).toEqual([b]);
    expect(second.documents.get(b)?.canonicalUrl).toBe(b);
  });

  it('never lets a blank card displace remote metadata or block a later successful read', async () => {
    const url = 'https://example.com/a';
    resolve.mockResolvedValueOnce({
      data: [
        {
          status: 'indexed',
          document: { ...document(url), title: ' ', imageUrl: 'https://external.example/pixel' },
        },
      ],
    });
    expect((await resolveClarityDocuments([url])).documents.size).toBe(0);
    answerEveryUrl();
    expect((await resolveClarityDocuments([url])).documents.get(url)?.title).toBe('An article');
  });

  it('returns cached cards when a feed read stalls and lets the follow-up join the same request', async () => {
    const ready = 'https://example.com/already-ready';
    const slow = 'https://example.com/still-working';
    answerEveryUrl();
    await resolveClarityDocuments([ready]);
    const deferred = Promise.withResolvers<unknown>();
    const started = Promise.withResolvers<void>();
    resolve.mockImplementationOnce(() => {
      started.resolve();
      return deferred.promise;
    });
    vi.useFakeTimers();
    try {
      const first = resolveClarityDocuments([ready, slow], { visible: true, feedRead: true });
      await started.promise;
      await vi.advanceTimersByTimeAsync(201);
      const page = await first;
      expect([...page.documents.keys()]).toEqual([ready]);
      expect([...page.pending]).toEqual([slow]);
      const refresh = resolveClarityDocuments([slow], { visible: true });
      await vi.advanceTimersByTimeAsync(250);
      deferred.resolve({ data: [{ status: 'indexed', document: document(slow) }] });
      expect((await refresh).documents.get(slow)).toMatchObject({ title: 'An article' });
      expect((await cachedClarityDocuments([slow])).has(slow)).toBe(true);
      expect(page.documents.has(slow)).toBe(false);
      expect(resolve).toHaveBeenCalledTimes(2);
    } finally {
      deferred.resolve({ data: [] });
      vi.useRealTimers();
    }
  });

  it('lets warm-up share a visible read without starting a second request', async () => {
    const url = 'https://example.com/already-promoted';
    resolve.mockResolvedValue({ data: [{ status: 'indexed', document: document(url) }] });
    const [visible, warm] = await Promise.all([
      resolveClarityDocuments([url], { visible: true }),
      resolveClarityDocuments([url]),
    ]);
    expect(resolve).toHaveBeenCalledExactlyOnceWith({
      urls: [url],
      includeContent: false,
      visible: true,
    });
    expect(warm.documents.get(url)).toEqual(visible.documents.get(url));
    expect(warm.documents.size).toBe(1);
  });

  it('promotes only visible reads even when warming the same URL concurrently', async () => {
    const url = 'https://example.com/a';
    resolve.mockResolvedValue({ data: [{ status: 'queued' }] });
    await Promise.all([
      resolveClarityDocuments([url]),
      resolveClarityDocuments([url], { visible: true }),
      resolveClarityDocuments([url], { visible: true }),
    ]);
    expect(resolve).toHaveBeenCalledTimes(2);
    expect(resolve).toHaveBeenCalledWith({ urls: [url], includeContent: false });
    expect(resolve).toHaveBeenCalledWith({ urls: [url], includeContent: false, visible: true });
  });

  it('asks nothing for an empty set', async () => {
    const result = await resolveClarityDocuments([]);
    expect(resolve).not.toHaveBeenCalled();
    expect(result.documents.size).toBe(0);
    expect(result.pending.size).toBe(0);
  });

  it('briefly shares confirmed failures, including URL titles, and lets the composer refresh', async () => {
    const gone = 'https://example.com/42';
    const refused = 'https://example.com/article-title';
    const title = { ...document(refused), status: 'failed' };
    resolve.mockResolvedValueOnce({
      data: [
        { url: gone, status: 'removed', error: { code: 'http_gone', retryable: false } },
        {
          url: refused,
          status: 'failed',
          document: title,
          error: { code: 'fetch_failed', retryable: false },
        },
      ],
    });
    await resolveClarityDocuments([gone, refused]);
    expect(cacheWrite).toHaveBeenCalledWith({ ttlSeconds: 60 });
    const again = await resolveClarityDocuments([refused, gone], { visible: true });
    expect(resolve).toHaveBeenCalledTimes(1);
    expect([...again.documents]).toEqual([[refused, title]]);
    expect(again.pending.size).toBe(0);
    answerEveryUrl();
    const refreshed = await resolveClarityDocuments([gone, refused], { waitMs: 500 });
    expect(refreshed.documents.size).toBe(2);
    expect(refreshed.documents.get(refused)?.status).toBe('indexed');
  });

  it('keeps only a Clarity URL title through a retry, then replaces it or drops a removal', async () => {
    const [ready, gone] = ['https://site.example/an-article', 'https://site.example/another-story'];
    const urls = [ready, gone];
    resolve.mockResolvedValueOnce({
      data: urls.map((url) => ({
        url,
        status: 'failed',
        error: { retryable: true },
        document: { ...document(url), id: 'url:' + url, status: 'failed', title: 'From URL' },
      })),
    });
    await resolveClarityDocuments(urls);
    resolve.mockResolvedValueOnce({ data: urls.map((url) => ({ url, status: 'queued' })) });
    const waiting = await resolveClarityDocuments(urls, { visible: true });
    expect([...waiting.pending]).toEqual(urls);
    expect(waiting.documents.get(ready)).toMatchObject({ title: 'From URL', status: 'discovered' });
    resolve.mockResolvedValueOnce({
      data: [
        { status: 'indexed', document: document(ready) },
        { status: 'removed', error: { retryable: false } },
      ],
    });
    const final = await resolveClarityDocuments(urls, { visible: true });
    expect(final.documents.get(ready)?.title).toEqual('An article');
    expect(final.documents.has(gone)).toBe(false);
    expect(final.pending.size).toBe(0);
    expect((await cachedClarityDocuments(urls)).get(gone)).toBe('absent');
    expect(resolve).toHaveBeenCalledTimes(3);
  });

  it('honours the remaining crawl cooldown, with a one-minute bound and composer bypass', async () => {
    const urls = [
      'https://site.example/first-story',
      'https://site.example/later-story',
      'https://site.example/456',
    ];
    vi.useFakeTimers();
    try {
      resolve.mockResolvedValueOnce({
        data: urls.map((url, i) => ({
          status: 'failed',
          error: {
            code: 'fetch_unavailable',
            retryable: true,
            retryAfterSeconds: i === 0 ? 5 : 1800,
          },
          document: i < 2 ? { ...document(url), id: 'url:' + url, status: 'failed' } : undefined,
        })),
      });
      await resolveClarityDocuments(urls);
      const again = await resolveClarityDocuments(urls, { visible: true });
      expect(again.documents.size).toBe(2);
      expect(again.pending.size).toBe(0);
      expect(resolve).toHaveBeenCalledTimes(1);
      expect(cacheWrite).toHaveBeenCalledWith({ ttlSeconds: 60 });
      answerEveryUrl();
      await vi.advanceTimersByTimeAsync(5100);
      await resolveClarityDocuments(urls);
      expect(resolve).toHaveBeenLastCalledWith({ includeContent: false, urls: [urls[0]] });
      await vi.advanceTimersByTimeAsync(55000);
      expect((await cachedClarityDocuments(urls)).get(urls[1])).toMatchObject({
        status: 'discovered',
      });
      await resolveClarityDocuments(urls, { waitMs: 200 });
      expect(resolve).toHaveBeenLastCalledWith({
        includeContent: false,
        urls: urls.slice(1),
        waitMs: 200,
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('rechecks retryable and unconfirmed failures on the next read', async () => {
    const urls = ['https://example.com/timeout', 'https://example.com/uncertain'];
    resolve.mockResolvedValueOnce({
      data: [
        { url: urls[0], status: 'failed', error: { code: 'fetch_unavailable', retryable: true } },
        { url: urls[1], status: 'failed' },
      ],
    });
    await resolveClarityDocuments(urls);
    expect(cacheWrite).not.toHaveBeenCalled();
    answerEveryUrl();
    expect((await resolveClarityDocuments(urls)).documents.size).toBe(2);
  });

  it('never sends Clarity more than its per-call cap', async () => {
    answerEveryUrl();
    const urls = Array.from({ length: 120 }, (_, index) => `https://example.com/a/${index}`);

    const result = await resolveClarityDocuments(urls);

    expect(resolve).toHaveBeenCalledTimes(3);
    for (const [request] of resolve.mock.calls) {
      expect(request.urls.length).toBeLessThanOrEqual(CLARITY_RESOLVE_BATCH);
    }
    expect(result.documents.size).toBe(120);
  });

  it('keeps the other batches when one call fails, and reports the failed one pending', async () => {
    let call = 0;
    resolve.mockImplementation(async ({ urls }: { urls: string[] }) => {
      call += 1;
      if (call === 1) throw new Error('active_crawl_quota_exceeded');
      return { data: urls.map((url) => ({ url, status: 'indexed', document: document(url) })) };
    });
    const urls = Array.from({ length: 60 }, (_, index) => `https://example.com/b/${index}`);

    const result = await resolveClarityDocuments(urls);

    expect(result.pending.size).toBe(CLARITY_RESOLVE_BATCH);
    expect(result.documents.size).toBe(10);
  });

  it('keeps quota-throttled URLs pending while retaining ready previews from the same response', async () => {
    const ready = 'https://example.com/ready';
    const busy = 'https://example.com/busy';
    resolve.mockResolvedValue({
      data: [
        { url: ready, status: 'indexed', document: document(ready) },
        {
          url: busy,
          status: 'throttled',
          error: { code: 'active_crawl_quota_exceeded', retryable: true },
        },
      ],
    });
    const result = await resolveClarityDocuments([ready, busy]);
    expect([...result.documents.keys()]).toEqual([ready]);
    expect([...result.pending]).toEqual([busy]);
  });

  it('serves a resolved document from the cache and asks again for a pending one', async () => {
    const ready = 'https://example.com/cached-ready';
    const busy = 'https://example.com/cached-busy';
    resolve.mockResolvedValue({
      data: [
        { url: ready, status: 'indexed', document: document(ready) },
        { url: busy, status: 'queued' },
      ],
    });
    await resolveClarityDocuments([ready, busy]);

    resolve.mockResolvedValue({ data: [{ url: busy, status: 'queued' }] });
    const again = await resolveClarityDocuments([ready, busy]);

    expect(resolve).toHaveBeenLastCalledWith({ includeContent: false, urls: [busy] });
    expect([...again.documents.keys()]).toEqual([ready]);
    expect([...again.pending]).toEqual([busy]);
  });

  it('never sends Clarity a URL it rejects, so one bad link cannot cost the rest their cards', async () => {
    answerEveryUrl();
    const good = 'https://example.com/good';
    const bad = [
      `https://example.com/${'a'.repeat(2_100)}`,
      'https://user:secret@example.com/private',
      'ftp://example.com/file',
      'not a url',
    ];

    const result = await resolveClarityDocuments([good, ...bad]);

    expect(resolve).toHaveBeenCalledTimes(1);
    expect(resolve).toHaveBeenCalledWith({ includeContent: false, urls: [good] });
    expect([...result.documents.keys()]).toEqual([good]);
    expect(result.pending.size).toBe(0);
  });

  it('dedupes before asking', async () => {
    answerEveryUrl();
    await resolveClarityDocuments(['https://example.com/x', 'https://example.com/x']);
    expect(resolve).toHaveBeenCalledWith({
      includeContent: false,
      urls: ['https://example.com/x'],
    });
  });

  it('only sends a wait when the caller asks for one', async () => {
    answerEveryUrl();
    await resolveClarityDocuments(['https://example.com/x']);
    await resolveClarityDocuments(['https://example.com/y'], { waitMs: 3_000 });
    expect(resolve.mock.calls[0][0]).not.toHaveProperty('waitMs');
    expect(resolve.mock.calls[1][0]).toEqual({
      includeContent: false,
      urls: ['https://example.com/y'],
      waitMs: 3_000,
    });
  });
});

describe('clarityHostedDocument', () => {
  const base = {
    id: 'd',
    canonicalUrl: 'https://site.example/a',
    type: 'page',
    status: 'indexed',
    authors: [],
    evidence: {},
  };

  it("keeps images on Clarity's own origin", () => {
    const doc = {
      ...base,
      imageUrl: 'https://api.clarity.surf/images/documents/d/abc',
      faviconUrl: 'https://api.clarity.surf/favicons/site.example',
    };
    expect(clarityHostedDocument(doc as never)).toEqual(doc);
  });

  it.each([
    ['the linked site', 'https://site.example/og.jpg'],
    ['a look-alike host', 'https://api.clarity.surf.evil.example/x.png'],
    ['plain http to Clarity', 'http://api.clarity.surf/images/documents/d/abc'],
    ['a data URI', 'data:image/png;base64,AAAA'],
    ['garbage', 'not a url'],
  ])('drops an image on %s', (_label, imageUrl) => {
    const result = clarityHostedDocument({ ...base, imageUrl, faviconUrl: imageUrl } as never);
    expect(result).not.toHaveProperty('imageUrl');
    expect(result).not.toHaveProperty('faviconUrl');
    expect(result.canonicalUrl).toBe(base.canonicalUrl);
  });

  it('drops the extracted article body and keeps what a card shows', () => {
    const result = clarityHostedDocument({
      ...base,
      title: 'The people holding up the internet',
      description: 'Four billion phones ask one text file what time it is.',
      publisher: 'sheets.works',
      content: 'x'.repeat(17_000),
    } as never);
    expect(result).not.toHaveProperty('content');
    expect(result).toMatchObject({
      canonicalUrl: base.canonicalUrl,
      title: 'The people holding up the internet',
      description: 'Four billion phones ask one text file what time it is.',
      publisher: 'sheets.works',
    });
  });

  it('drops the body from every resolved document', async () => {
    resolve.mockResolvedValue({
      data: [
        {
          url: 'https://site.example/a',
          status: 'indexed',
          document: { ...base, title: 'The article', content: 'article body' },
        },
      ],
    });
    const result = await resolveClarityDocuments(['https://site.example/a']);
    expect(result.documents.get('https://site.example/a')).not.toHaveProperty('content');
  });
});

it('never asks Clarity for a Homiio case or uses a snapshot fallback', async () => {
  resolve.mockReset();
  const url = 'https://homiio.com/evictions/case-1';
  expect(previewableUrls(url)).toEqual([]);
  const result = await resolveClarityDocuments([url]);
  expect(resolve).not.toHaveBeenCalled();
  expect(result.documents.size).toBe(0);
  expect(result.pending.size).toBe(0);
});

describe('quoted post links', () => {
  it('give no card and no slot of the cap, in any spelling of the quoted url', () => {
    const quoted = quotedPostUrls({
      id: 'q1',
      federation: { url: 'https://x.com/chatgpt/status/1' },
    });
    const body =
      'https://x.com/chatgpt/status/1/ https://a.example https://b.example https://c.example https://d.example';
    expect(postPreviewableUrls(undefined, body, quotedPostUrlMatcher(quoted))).toEqual([
      'https://a.example',
      'https://b.example',
      'https://c.example',
      'https://d.example',
    ]);
  });

  it('name the link the quoting post carries, as its author wrote it', () => {
    const pasted = `https://${OWN_POST_HOSTS[0]}/p/q1?utm_source=x`;
    const other = `https://${OWN_POST_HOSTS[0]}/p/q2`;
    const quoted = quotedPostUrls({ id: 'q1' }, `see ${pasted} and ${other}`);
    expect(quoted).toContain(pasted);
    expect(quoted).not.toContain(other);
  });
});
