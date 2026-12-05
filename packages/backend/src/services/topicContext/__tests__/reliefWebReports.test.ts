import { describe, expect, it } from 'bun:test';
import { createReportsReader, parseReportsFeed } from '../reliefWebReports';

const item = (title: string, link: string, pubDate: string, extra = '') =>
  `<item><title>${title}</title><link>${link}</link><pubDate>${pubDate}</pubDate>${extra}</item>`;

const feedXml = (...items: string[]) =>
  `<?xml version="1.0"?><rss version="2.0"><channel><title>Example</title>${items.join('')}</channel></rss>`;

describe('parseReportsFeed', () => {
  it('reads title, link and date, and nothing else', () => {
    const xml = feedXml(
      item(
        'Example &amp; report',
        'https://example.org/report/1',
        'Wed, 26 Nov 2026 09:00:00 +0000',
        '<description><![CDATA[<p>Secret body text</p>]]></description><enclosure url="https://example.org/i.png"/>',
      ),
    );
    const reports = parseReportsFeed(xml, 'Example Org');
    expect(reports).toEqual([
      {
        title: 'Example & report',
        url: 'https://example.org/report/1',
        publishedAt: '2026-11-26T09:00:00.000Z',
        sourceName: 'Example Org',
      },
    ]);
    expect(JSON.stringify(reports)).not.toContain('Secret');
  });

  it('unwraps CDATA titles and tolerates a missing date', () => {
    const xml = feedXml(
      '<item><title><![CDATA[Example <title>]]></title><link>https://example.org/2</link></item>',
    );
    expect(parseReportsFeed(xml, 's')[0]).toMatchObject({
      title: 'Example <title>',
      publishedAt: null,
    });
  });

  it('drops items without an https link or a title', () => {
    const xml = feedXml(
      item('Plain http', 'http://example.org/1', 'Wed, 26 Nov 2026 09:00:00 +0000'),
      item('Script', 'javascript:alert(1)', 'Wed, 26 Nov 2026 09:00:00 +0000'),
      '<item><link>https://example.org/untitled</link></item>',
      item('Kept', 'https://example.org/kept', 'Wed, 26 Nov 2026 09:00:00 +0000'),
    );
    expect(parseReportsFeed(xml, 's').map((report) => report.title)).toEqual(['Kept']);
  });

  it('returns nothing for a document that is not a feed', () => {
    expect(parseReportsFeed('<html>nope</html>', 's')).toEqual([]);
  });
});

const response = (body: string, status = 200) => new Response(body, { status });

describe('createReportsReader', () => {
  const feed = { sourceName: 'Example Org', rssUrl: 'https://example.org/rss.xml' };
  const xml = feedXml(item('One', 'https://example.org/1', 'Wed, 26 Nov 2026 09:00:00 +0000'));

  it('serves a feed from its cache until it is stale', async () => {
    let calls = 0;
    let time = 0;
    const reader = createReportsReader({
      fetchImpl: (async () => (calls++, response(xml))) as unknown as typeof fetch,
      now: () => time,
    });
    await reader.read([feed]);
    time = 29 * 60 * 1000;
    await reader.read([feed]);
    expect(calls).toBe(1);
    time = 31 * 60 * 1000;
    await reader.read([feed]);
    expect(calls).toBe(2);
  });

  it('serves the last good copy when a refresh fails, and backs off', async () => {
    let calls = 0;
    let time = 0;
    let fail = false;
    const reader = createReportsReader({
      fetchImpl: (async () => {
        calls++;
        return fail ? response('down', 503) : response(xml);
      }) as unknown as typeof fetch,
      now: () => time,
    });
    expect(await reader.read([feed])).toHaveLength(1);
    fail = true;
    time = 31 * 60 * 1000;
    expect(await reader.read([feed])).toHaveLength(1);
    expect(calls).toBe(2);
    time += 60 * 1000;
    await reader.read([feed]);
    expect(calls).toBe(2);
  });

  it('answers empty rather than failing when a feed has never loaded', async () => {
    const reader = createReportsReader({
      fetchImpl: (async () => {
        throw new Error('network');
      }) as unknown as typeof fetch,
    });
    expect(await reader.read([feed])).toEqual([]);
  });

  it('merges feeds newest first without duplicates', async () => {
    const feeds = {
      'https://example.org/a.xml': feedXml(
        item('Old', 'https://example.org/old', 'Mon, 01 Jan 2026 00:00:00 +0000'),
        item('Shared', 'https://example.org/shared', 'Tue, 02 Jan 2026 00:00:00 +0000'),
      ),
      'https://example.org/b.xml': feedXml(
        item('New', 'https://example.org/new', 'Fri, 05 Jan 2026 00:00:00 +0000'),
        item('Shared', 'https://example.org/shared', 'Tue, 02 Jan 2026 00:00:00 +0000'),
      ),
    } as Record<string, string>;
    const reader = createReportsReader({
      fetchImpl: (async (url: string) => response(feeds[url] ?? '')) as unknown as typeof fetch,
    });
    const reports = await reader.read([
      { sourceName: 'A', rssUrl: 'https://example.org/a.xml' },
      { sourceName: 'B', rssUrl: 'https://example.org/b.xml' },
    ]);
    expect(reports.map((report) => report.title)).toEqual(['New', 'Shared', 'Old']);
  });
});
