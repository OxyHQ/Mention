import { afterEach, describe, expect, test } from 'bun:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createMcpServer } from '../lib/create-server.js';
import { requestContext } from '../lib/context.js';

const originalFetch = globalThis.fetch;

interface CapturedRequest {
  method: string;
  path: string;
  body: unknown;
}

function captureFetch(response: unknown): CapturedRequest[] {
  const captured: CapturedRequest[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    captured.push({
      method: init?.method ?? 'GET',
      path: url.pathname,
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
    });
    return new Response(JSON.stringify(response), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }) as typeof fetch;
  return captured;
}

async function callAs(
  scopes: string[],
  name: string,
  args: Record<string, unknown>,
): Promise<Awaited<ReturnType<Client['callTool']>>> {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'mention-audience-test', version: '1.0.0' });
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
      () => client.callTool({ name, arguments: args }),
    );
  } finally {
    await client.close();
    await server.close();
  }
}

afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe('audience languages', () => {
  test('create-post sends audienceLanguages and filmSlug as given', async () => {
    const captured = captureFetch({ id: 'post-1' });
    const result = await callAs(['social.posts.publish'], 'create-post', {
      text: 'Hola',
      audienceLanguages: ['es-ES', 'zxx'],
    });
    expect(result.isError).toBeFalsy();
    expect((captured[0]?.body as Record<string, unknown>).audienceLanguages).toEqual([
      'es-ES',
      'zxx',
    ]);

    const film = captureFetch({ id: 'post-2' });
    await callAs(['social.posts.publish'], 'create-post', { text: 'Watch', filmSlug: 'big-buck' });
    expect((film[0]?.body as Record<string, unknown>).filmSlug).toBe('big-buck');
  });

  test('refuses audienceLanguages together with filmSlug without calling the API', async () => {
    const captured = captureFetch({ id: 'post-1' });
    const result = await callAs(['social.posts.publish'], 'create-post', {
      text: 'Hola',
      audienceLanguages: ['es'],
      filmSlug: 'big-buck',
    });
    expect(result.isError).toBe(true);
    expect(captured).toEqual([]);
  });

  test('create-thread forwards each entry and update-post sends an empty list to clear', async () => {
    const thread = captureFetch({ posts: [] });
    await callAs(['social.posts.publish'], 'create-thread', {
      posts: [
        { content: { text: 'one' }, audienceLanguages: ['fr'] },
        { content: { text: 'two' }, filmSlug: 'big-buck' },
      ],
    });
    const entries = (thread[0]?.body as { posts: Record<string, unknown>[] }).posts;
    expect(entries[0]?.audienceLanguages).toEqual(['fr']);
    expect(entries[1]?.filmSlug).toBe('big-buck');

    const update = captureFetch({ id: 'post-1' });
    await callAs(['social.posts.update'], 'update-post', { id: 'post-1', audienceLanguages: [] });
    expect(update[0]).toMatchObject({ method: 'PUT', body: { audienceLanguages: [] } });
  });
});
