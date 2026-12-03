import { afterEach, describe, expect, test } from 'bun:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createMcpServer } from '../lib/create-server.js';
import { requestContext } from '../lib/context.js';

const originalFetch = globalThis.fetch;

const TRAFFIC = {
  period: { startDay: '2026-11-26', endDay: '2026-12-02', days: 7 },
  totals: { profileVisits: 12, linkClicks: 5, profileVisitsFromPosts: 3 },
  dailyProfileVisits: [
    { day: '2026-12-01', visits: 0 },
    { day: '2026-12-02', visits: 12 },
  ],
  topPosts: [{ postId: 'post-a', linkClicks: 5, profileVisits: 3 }],
};

function captureFetch(): Array<{ path: string; query: Record<string, string> }> {
  const captured: Array<{ path: string; query: Record<string, string> }> = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = new URL(String(input));
    captured.push({ path: url.pathname, query: Object.fromEntries(url.searchParams) });
    return new Response(JSON.stringify(TRAFFIC), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }) as typeof fetch;
  return captured;
}

async function withClient<T>(run: (client: Client) => Promise<T>): Promise<T> {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'mention-traffic-test', version: '1.0.0' });
  const server = createMcpServer();
  await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);
  try {
    return await run(client);
  } finally {
    await client.close();
    await server.close();
  }
}

function callAs(scopes: string[], args: Record<string, unknown> = {}) {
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
      () => client.callTool({ name: 'get-traffic-insights', arguments: args }),
    ),
  );
}

function text(result: Awaited<ReturnType<typeof callAs>>): string {
  return (result.content as Array<{ text: string }>).map((part) => part.text).join('\n');
}

afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe('get-traffic-insights', () => {
  test('is read-only on social.insights.read, takes no account id, and says the counts are opt-in', async () => {
    const listed = await withClient((client) => client.listTools());
    const tool = listed.tools.find((candidate) => candidate.name === 'get-traffic-insights');
    expect(tool?.annotations).toMatchObject({ readOnlyHint: true });
    expect(tool?._meta).toMatchObject({ 'oxy/requiredCapabilities': ['social.insights.read'] });
    expect(Object.keys(tool?.inputSchema.properties ?? {})).toEqual(['days']);
    expect(tool?.description).toContain('anonymous');
    expect(tool?.description).toContain('opted in');
    expect(tool?.description).toContain('undercount');
    expect(tool?.description).toContain('start at the deploy');
  });

  test('reads /statistics/traffic for the active account and reports counts only', async () => {
    const captured = captureFetch();
    const result = await callAs(['social.insights.read'], { days: 7 });
    expect(captured).toEqual([{ path: '/statistics/traffic', query: { days: '7' } }]);
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject(TRAFFIC);
    expect(text(result)).toContain('Profile visits: 12');
    expect(text(result)).toContain('1. id: post-a · 5 link clicks · 3 profile visits');
    expect(text(result)).not.toContain('2026-12-01: 0');
  });

  test('refuses a token without social.insights.read and a window past 400 days', async () => {
    const captured = captureFetch();
    const refused = await callAs(['social.read']);
    expect(text(refused)).toBe('This tool requires: social.insights.read.');
    const tooLong = await callAs(['social.insights.read'], { days: 401 });
    expect(tooLong.isError).toBe(true);
    expect(captured).toEqual([]);
  });
});
