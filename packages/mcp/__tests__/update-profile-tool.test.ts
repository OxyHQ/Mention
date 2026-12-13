import { afterEach, describe, expect, test } from 'bun:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createMcpServer } from '../lib/create-server.js';
import { requestContext } from '../lib/context.js';
import { MENTION_CAPABILITY_CATALOG } from '../lib/mention-catalog.js';

const originalFetch = globalThis.fetch;

interface Sent {
  method: string;
  path: string;
  body: unknown;
  headers: Headers;
}

const ANSWER = {
  data: {
    userId: 'account-1',
    accountType: 'person',
    profile: {
      displayName: 'Ada on Mention',
      avatar: null,
      bio: 'Hello from Mention',
      links: [{ url: 'https://example.com', title: 'Site' }],
    },
    source: { displayName: 'app', avatar: 'oxy', bio: 'app', links: 'app' },
    version: 3,
  },
};

function respondWith(status: number, body: unknown): Sent[] {
  const sent: Sent[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    sent.push({
      method: init?.method ?? 'GET',
      path: url.pathname,
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
      headers: new Headers(init?.headers),
    });
    return new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json' },
    });
  }) as typeof fetch;
  return sent;
}

async function updateProfile(scopes: string[], args: Record<string, unknown>) {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'mention-update-profile-test', version: '1.0.0' });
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
      () => client.callTool({ name: 'update-profile', arguments: args }),
    );
  } finally {
    await client.close();
    await server.close();
  }
}

const text = (result: Awaited<ReturnType<typeof updateProfile>>) =>
  (result.content as Array<{ text: string }>)[0]?.text ?? '';

afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe('update-profile', () => {
  test('is a reversible write on its own capability and takes no account id', () => {
    const tool = MENTION_CAPABILITY_CATALOG.tools.find((entry) => entry.name === 'update-profile');
    expect(tool).toMatchObject({
      effect: 'write',
      rollback: 'supported',
      idempotency: 'required',
      requiredCapabilities: ['social.profile.update'],
    });
    // The account is the connection's active one; a caller cannot name another.
    expect(JSON.stringify(tool?.inputSchema)).not.toMatch(/accountId|userId/);
  });

  test('refuses a connection that only holds read capabilities, without calling Mention', async () => {
    const sent = respondWith(200, ANSWER);

    const result = await updateProfile(['social.profile.read', 'social.read'], {
      bio: 'Hijacked',
    });

    expect(result.isError).toBe(true);
    expect(text(result)).toContain('social.profile.update');
    expect(sent).toEqual([]);
  });

  test('sends a value as the app override and null as a return to the Oxy account', async () => {
    const sent = respondWith(200, ANSWER);

    const result = await updateProfile(['social.profile.update'], {
      displayName: 'Ada on Mention',
      bio: null,
      links: [{ url: 'https://example.com', title: 'Site' }, { url: 'https://example.org' }],
    });

    expect(result.isError).toBeFalsy();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ method: 'PATCH', path: '/profile/app-profile' });
    expect(sent[0]?.body).toEqual({
      displayName: { source: 'app', value: 'Ada on Mention' },
      bio: { source: 'oxy' },
      links: {
        source: 'app',
        value: [
          { url: 'https://example.com', title: 'Site' },
          { url: 'https://example.org', title: '' },
        ],
      },
    });
    // A write is bound to the JSON-RPC invocation, as every MCP write is.
    expect(sent[0]?.headers.get('idempotency-key')).toMatch(/^mcp:[a-f0-9]{64}$/);
    expect(sent[0]?.headers.get('x-oxy-mcp-tool')).toBe('update-profile');
    // What it says back names where each value comes from.
    expect(text(result)).toContain('Display name: Ada on Mention [Mention]');
    expect(text(result)).toContain('Avatar: (none) [Oxy account]');
  });

  test('leaves a field it was not given out of the edit, and refuses an empty one', async () => {
    const sent = respondWith(200, ANSWER);

    await updateProfile(['social.profile.update'], { avatar: 'file-1' });
    expect(sent[0]?.body).toEqual({ avatar: { source: 'app', value: 'file-1' } });

    const empty = await updateProfile(['social.profile.update'], {});
    expect(empty.isError).toBe(true);
    expect(sent).toHaveLength(1);
  });

  test("reports Mention's answer when Oxy refuses the edit", async () => {
    respondWith(409, {
      error: 'APP_PROFILE_VERSION_CONFLICT',
      code: 'APP_PROFILE_VERSION_CONFLICT',
      message: 'Your profile changed somewhere else. Reload it and try again.',
    });

    const result = await updateProfile(['social.profile.update'], { bio: 'Hi' });

    expect(result.isError).toBe(true);
    expect(text(result)).toContain('409');
    expect(text(result)).toContain('APP_PROFILE_VERSION_CONFLICT');
    expect(text(result)).toContain('changed somewhere else');
  });
});
