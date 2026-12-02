import { afterEach, describe, expect, test } from 'bun:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createMcpServer } from '../lib/create-server.js';
import { requestContext } from '../lib/context.js';

const originalFetch = globalThis.fetch;
const INSIGHTS_TOOLS = [
  'get-account-insights',
  'get-top-posts',
  'get-post-insights',
  'get-platform-stats',
  'get-account-activity',
];

interface CapturedRequest {
  method: string;
  path: string;
  query: Record<string, string>;
}

/** One body for every request, or one per API path. */
function captureFetch(response: unknown, byPath: Record<string, unknown> = {}): CapturedRequest[] {
  const captured: CapturedRequest[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    captured.push({
      method: init?.method ?? 'GET',
      path: url.pathname,
      query: Object.fromEntries(url.searchParams),
    });
    return new Response(JSON.stringify(byPath[url.pathname] ?? response), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }) as typeof fetch;
  return captured;
}

async function withClient<T>(run: (client: Client) => Promise<T>): Promise<T> {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'mention-insights-test', version: '1.0.0' });
  const server = createMcpServer();
  await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);
  try {
    return await run(client);
  } finally {
    await client.close();
    await server.close();
  }
}

function callAs(scopes: string[], name: string, args: Record<string, unknown> = {}) {
  return withClient((client) =>
    requestContext.run(
      {
        userToken: 'central-token',
        authMode: 'central',
        accountId: 'account-1',
        clientId: 'client-1',
        tokenId: 'token-1',
        scopes: new Set(scopes),
      },
      () => client.callTool({ name, arguments: args }),
    ),
  );
}

function text(result: Awaited<ReturnType<typeof callAs>>): string {
  return (result.content as Array<{ text: string }>).map((part) => part.text).join('\n');
}

const USER_STATISTICS = {
  period: { startDate: '2026-11-25T00:00:00.000Z', endDate: '2026-12-02T00:00:00.000Z', days: 7 },
  overview: {
    totalPosts: 3,
    totalViews: 120,
    totalInteractions: 12,
    engagementRate: 10,
    averageEngagementPerPost: 4,
  },
  interactions: { likes: 8, replies: 2, boosts: 1, shares: 1 },
  dailyBreakdown: [
    { date: '2026-11-30', views: 120, likes: 8, replies: 2, boosts: 1, interactions: 12 },
  ],
  topPosts: [
    {
      postId: 'post-a',
      views: 80,
      likes: 6,
      replies: 1,
      boosts: 1,
      engagement: 9,
      createdAt: '2026-11-30T10:00:00.000Z',
      snippet: 'Search got faster.',
    },
    {
      postId: 'post-b',
      views: 40,
      likes: 2,
      replies: 1,
      boosts: 0,
      engagement: 3,
      createdAt: '2026-11-29T10:00:00.000Z',
      snippet: null,
    },
  ],
  postsByType: { text: 2, image: 1 },
};

const ACCOUNT_ACTIVITY = {
  period: {
    startDate: '2026-11-26T00:00:00.000Z',
    endDate: '2026-12-02T10:00:00.000Z',
    days: 7,
    timezone: 'UTC',
  },
  totals: {
    impressions: 50,
    views: 40,
    reach: 25,
    uniqueViewers: 25,
    postOpens: 6,
    likes: 9,
    reposts: 2,
    replies: 3,
    quotes: 1,
    interactions: 15,
  },
  previous: {
    startDate: '2026-11-19T00:00:00.000Z',
    endDate: '2026-11-26T00:00:00.000Z',
    impressions: 30,
    views: 28,
    reach: 20,
    postOpens: 4,
    likes: 5,
    reposts: 1,
    replies: 1,
    quotes: 0,
    interactions: 7,
  },
  daily: [
    {
      date: '2026-12-01',
      impressions: 50,
      views: 40,
      reach: 25,
      postOpens: 6,
      likes: 9,
      reposts: 2,
      replies: 3,
      quotes: 1,
    },
    {
      date: '2026-12-02',
      impressions: 0,
      views: 0,
      reach: 0,
      postOpens: 0,
      likes: 0,
      reposts: 0,
      replies: 0,
      quotes: 0,
    },
  ],
};

afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe('insights tools in the catalog', () => {
  test('are read-only, gated on social.insights.read, and take no account id', async () => {
    const listed = await withClient((client) => client.listTools());
    for (const name of INSIGHTS_TOOLS) {
      const tool = listed.tools.find((candidate) => candidate.name === name);
      expect(tool).toBeDefined();
      expect(tool?.annotations).toMatchObject({ readOnlyHint: true, idempotentHint: false });
      expect(tool?._meta).toMatchObject({ 'oxy/requiredCapabilities': ['social.insights.read'] });
      expect(Object.keys(tool?.inputSchema.properties ?? {})).not.toContain('accountId');
    }
  });

  test('refuse a token without the capability before calling the API', async () => {
    const captured = captureFetch(USER_STATISTICS);
    for (const name of INSIGHTS_TOOLS) {
      const result = await callAs(
        ['social.read', 'social.posts.read'],
        name,
        name === 'get-post-insights' ? { postId: 'post-a' } : {},
      );
      expect(result.isError).toBe(true);
      expect(text(result)).toBe('This tool requires: social.insights.read.');
    }
    expect(captured).toEqual([]);
  });
});

describe('insights handlers', () => {
  test('get-account-insights relabels views as impressions and takes reach from the activity window', async () => {
    const captured = captureFetch(USER_STATISTICS, {
      '/statistics/user/activity': ACCOUNT_ACTIVITY,
    });
    const result = await callAs(['social.insights.read'], 'get-account-insights', { days: 7 });

    expect(result.isError).toBeFalsy();
    expect(captured).toHaveLength(2);
    expect(captured).toEqual(
      expect.arrayContaining([
        { method: 'GET', path: '/statistics/user', query: { days: '7' } },
        { method: 'GET', path: '/statistics/user/activity', query: { days: '7' } },
      ]),
    );
    expect(result.structuredContent).toMatchObject({
      period: USER_STATISTICS.period,
      overview: { posts: 3, impressions: 120, interactions: 12, engagementRate: 10, reach: 25 },
      interactions: USER_STATISTICS.interactions,
      dailyBreakdown: [{ date: '2026-11-30', impressions: 120, interactions: 12 }],
      postsByType: { text: 2, image: 1 },
    });
    expect(text(result)).toContain('Impressions: 120');
    expect(text(result)).toContain('feed viewers of any of your posts in the window): 25');
  });

  test('get-account-insights leaves reach null when the activity route fails', async () => {
    globalThis.fetch = (async (input: RequestInfo | URL) =>
      new URL(String(input)).pathname === '/statistics/user'
        ? new Response(JSON.stringify(USER_STATISTICS), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          })
        : new Response(JSON.stringify({ message: 'Not found' }), {
            status: 404,
            headers: { 'content-type': 'application/json' },
          })) as unknown as typeof fetch;
    const result = await callAs(['social.insights.read'], 'get-account-insights', { days: 7 });
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({ overview: { reach: null } });
  });

  test('get-account-insights leaves reach null for windows over 30 days', async () => {
    const captured = captureFetch(USER_STATISTICS);
    const result = await callAs(['social.insights.read'], 'get-account-insights', { days: 31 });
    expect(captured.map((request) => request.path)).toEqual(['/statistics/user']);
    expect(result.structuredContent).toMatchObject({ overview: { reach: null } });
  });

  test('get-account-insights rejects a window outside 1-366 days', async () => {
    const captured = captureFetch(USER_STATISTICS);
    const result = await callAs(['social.insights.read'], 'get-account-insights', { days: 400 });
    expect(result.isError).toBe(true);
    expect(captured).toEqual([]);
  });

  test('get-top-posts trims to the limit, keeps snippets, and passes sort=views through', async () => {
    const captured = captureFetch(USER_STATISTICS);
    const result = await callAs(['social.insights.read'], 'get-top-posts', {
      days: 30,
      limit: 1,
      sort: 'views',
    });

    expect(captured[0]).toEqual({
      method: 'GET',
      path: '/statistics/user',
      query: { days: '30', sort: 'views' },
    });
    expect(result.structuredContent).toEqual({
      period: USER_STATISTICS.period,
      sort: 'views',
      posts: [
        {
          postId: 'post-a',
          snippet: 'Search got faster.',
          views: 80,
          likes: 6,
          replies: 1,
          boosts: 1,
          engagement: 9,
          createdAt: '2026-11-30T10:00:00.000Z',
        },
      ],
    });
    expect(text(result)).toContain('"Search got faster."');
  });

  test('get-top-posts ranks by engagement by default', async () => {
    const captured = captureFetch(USER_STATISTICS);
    const result = await callAs(['social.insights.read'], 'get-top-posts', {});
    expect(captured[0]?.query).toEqual({});
    expect((result.structuredContent as { posts: unknown[] }).posts).toHaveLength(2);
    expect(text(result)).toContain('(no text)');
  });

  test('get-post-insights passes measured unique viewers through as reach', async () => {
    captureFetch({
      postId: 'post-a',
      createdAt: '2026-11-30T10:00:00.000Z',
      stats: { views: 80, likes: 6, replies: 1, boosts: 1, quotes: 0, shares: 1 },
      engagement: {
        totalInteractions: 9,
        engagementRate: 11.25,
        reach: 31,
        uniqueViewers: 31,
        reachWindowDays: 30,
      },
    });
    const result = await callAs(['social.insights.read'], 'get-post-insights', {
      postId: 'post-a',
    });
    expect(result.structuredContent).toMatchObject({
      impressions: 80,
      reach: 31,
      uniqueViewers: 31,
      reachWindowDays: 30,
    });
    expect(text(result)).toContain('Unique viewers: 31');
  });

  test('get-post-insights does not pass an older API’s view-count reach off as viewers', async () => {
    const captured = captureFetch({
      postId: 'post/a',
      createdAt: '2026-11-30T10:00:00.000Z',
      stats: { views: 80, likes: 6, replies: 1, boosts: 1, quotes: 0, shares: 1 },
      engagement: { totalInteractions: 9, engagementRate: 11.25, reach: 80, uniqueViewers: null },
    });
    const result = await callAs(['social.insights.read'], 'get-post-insights', {
      postId: 'post/a',
    });

    expect(captured[0]?.path).toBe('/statistics/post/post%2Fa');
    expect(result.structuredContent).toMatchObject({
      impressions: 80,
      reposts: 1,
      interactions: 9,
      engagementRate: 11.25,
      reach: null,
      uniqueViewers: null,
    });
  });

  test('get-account-activity returns the event-window figures with the previous period', async () => {
    const captured = captureFetch(ACCOUNT_ACTIVITY);
    const result = await callAs(['social.insights.read'], 'get-account-activity', { days: 7 });

    expect(captured).toEqual([
      { method: 'GET', path: '/statistics/user/activity', query: { days: '7' } },
    ]);
    expect(result.structuredContent).toEqual(ACCOUNT_ACTIVITY);
    const output = text(result);
    expect(output).toContain('Reach (distinct signed-in viewers): 25 (+5 vs previous 20)');
    expect(output).toContain('2026-12-01: 50 impressions');
    expect(output).not.toContain('2026-12-02:');
    expect(output).toContain('anonymous and direct-link views are not counted');
  });

  test('get-account-activity reads a long window from the daily summaries without a reach total', async () => {
    const summarised = {
      ...ACCOUNT_ACTIVITY,
      period: { ...ACCOUNT_ACTIVITY.period, days: 90 },
      source: 'daily-summaries',
      coverage: { since: '2026-11-20', daysCovered: 13, complete: false },
      totals: { ...ACCOUNT_ACTIVITY.totals, reach: null, uniqueViewers: null },
      previous: Object.fromEntries(
        Object.entries(ACCOUNT_ACTIVITY.previous).map(([key, value]) => [
          key,
          key.endsWith('Date') ? value : null,
        ]),
      ),
    };
    const captured = captureFetch(summarised);
    const result = await callAs(['social.insights.read'], 'get-account-activity', { days: 90 });

    expect(captured[0]?.query).toEqual({ days: '90' });
    const output = text(result);
    expect(output).toContain('Coverage: 13 of 90 days measured, summaries since 2026-11-20');
    expect(output).toContain('Reach: no window total past 30 days');
    expect(output).not.toContain('vs previous');
  });

  test('get-account-activity rejects a window over 400 days before calling the API', async () => {
    const captured = captureFetch(ACCOUNT_ACTIVITY);
    const result = await callAs(['social.insights.read'], 'get-account-activity', { days: 401 });
    expect(result.isError).toBe(true);
    expect(captured).toEqual([]);
  });

  test('get-platform-stats passes a stale snapshot through as stale', async () => {
    const platform = {
      localUsers: { total: 36, exact: true, computedAt: '2026-12-01T22:00:00.000Z', stale: true },
      localPosts: 900,
      localComments: 300,
      measuredAt: '2026-12-02T01:00:00.000Z',
    };
    const captured = captureFetch(platform);
    const result = await callAs(['social.insights.read'], 'get-platform-stats');

    expect(captured).toEqual([{ method: 'GET', path: '/statistics/platform', query: {} }]);
    expect(result.structuredContent).toEqual(platform);
    expect(text(result)).toContain('Local users: 36');
    expect(text(result)).toContain('STALE');
  });

  test('surface API errors as tool errors', async () => {
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ message: 'You can only view insights for your own posts' }), {
        status: 403,
        headers: { 'content-type': 'application/json' },
      })) as unknown as typeof fetch;
    const result = await callAs(['social.insights.read'], 'get-post-insights', { postId: 'x' });
    expect(result.isError).toBe(true);
    expect(text(result)).toBe('API error (403): You can only view insights for your own posts');
  });
});
