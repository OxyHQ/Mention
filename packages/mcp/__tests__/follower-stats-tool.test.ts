import { afterEach, describe, expect, test } from 'bun:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createMcpServer } from '../lib/create-server.js';
import { requestContext } from '../lib/context.js';
import { MENTION_CAPABILITY_CATALOG } from '../lib/mention-catalog.js';

const originalFetch = globalThis.fetch;

const RESPONSE = {
  period: { startDate: '2026-11-26', endDate: '2026-12-02', days: 7 },
  currentFollowers: 42,
  currentFollowing: 7,
  history: { available: true, since: '2026-11-27' },
  series: [
    { date: '2026-11-27', followers: 38, change: null, source: 'snapshot' },
    { date: '2026-12-01', followers: 40, change: null, source: 'sample' },
    { date: '2026-12-02', followers: 42, change: 2, source: 'sample' },
  ],
  netChange: 4,
  remoteFollowersGained: 1,
};

function call(scopes: string[], args: Record<string, unknown>) {
  const requests: URL[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    requests.push(new URL(String(input)));
    return new Response(JSON.stringify(RESPONSE), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }) as typeof fetch;

  const run = async () => {
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'mention-follower-stats-test', version: '1.0.0' });
    const server = createMcpServer();
    await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);
    try {
      return await requestContext.run(
        {
          userToken: 'central-token',
          authMode: 'central',
          accountId: 'account-1',
          clientId: 'client-1',
          tokenId: 'token-1',
          scopes: new Set(scopes),
        },
        () => client.callTool({ name: 'get-follower-stats', arguments: args }),
      );
    } finally {
      await client.close();
      await server.close();
    }
  };
  return run().then((result) => ({ result, requests }));
}

afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe('get-follower-stats', () => {
  test('is a read-only catalog tool gated on social.insights.read', () => {
    const tool = MENTION_CAPABILITY_CATALOG.tools.find(
      (entry) => entry.name === 'get-follower-stats',
    );
    expect(tool).toMatchObject({
      effect: 'read',
      requiredCapabilities: ['social.insights.read'],
    });
    expect(JSON.stringify(tool?.inputSchema)).not.toContain('accountId');
  });

  test('reads /statistics/followers for the active account and states the semantics', async () => {
    const { result, requests } = await call(['social.insights.read'], { days: 7 });

    expect(result.isError).toBeFalsy();
    expect(requests.map((url) => `${url.pathname}?${url.searchParams}`)).toEqual([
      '/statistics/followers?days=7',
    ]);
    expect(result.structuredContent).toEqual(RESPONSE);
    const text = (result.content as Array<{ text: string }>)[0].text;
    expect(text).toContain('Current followers: 42');
    expect(text).toContain('2026-12-02: 42 (+2)');
    expect(text).toContain('[from earlier snapshot]');
    expect(text).toContain('NET change');
    expect(text).toContain('local follows are not available');
  });

  test('refuses a grant without social.insights.read', async () => {
    const { result, requests } = await call(['social.posts.read'], {});
    expect(result.isError).toBe(true);
    expect(requests).toEqual([]);
  });
});
