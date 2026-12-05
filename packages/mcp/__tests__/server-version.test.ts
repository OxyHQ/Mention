import { describe, expect, test } from 'bun:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createMcpServer } from '../lib/create-server.js';

describe('Mention MCP initialize', () => {
  test('names the listed tools in its version and promises no list notification', async () => {
    const server = createMcpServer();
    const client = new Client({ name: 'version-test', version: '1.0.0' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    try {
      expect(client.getServerVersion()?.version).toMatch(/^1\.0\.0\+[0-9a-f]{12}$/);
      expect(client.getServerCapabilities()?.tools?.listChanged).toBe(false);
      expect((await client.listTools()).tools.length).toBeGreaterThan(0);
    } finally {
      await client.close();
      await server.close();
    }
  });
});
