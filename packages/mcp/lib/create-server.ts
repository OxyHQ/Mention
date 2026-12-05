/**
 * Shared MCP server factory used by the HTTP transport.
 */
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { toolSurfaceVersion } from '@oxy.so/mcp';
import { MENTION_TOOL_REGISTRY } from './mention-catalog.js';
import { SERVER_INSTRUCTIONS } from './instructions.js';

/**
 * A client may keep the tool list until `initialize` answers differently, so the
 * version names the tools served.
 */
const SERVER_VERSION = toolSurfaceVersion('1.0.0', MENTION_TOOL_REGISTRY.listedTools());

export function createMcpServer(): McpServer {
  const server = new McpServer(
    { name: 'mention', version: SERVER_VERSION },
    {
      capabilities: { tools: {} },
      instructions: SERVER_INSTRUCTIONS,
    },
  );

  MENTION_TOOL_REGISTRY.registerWithMcp(server);
  // Stateless: there is no stream to send `tools/list_changed` on, so do not promise it.
  server.server.registerCapabilities({ tools: { listChanged: false } });

  return server;
}
