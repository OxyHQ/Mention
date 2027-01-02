import {
  mcpDeploymentIdentity,
  type McpDeploymentIdentity,
} from '@mention/shared-types/deployment';
import {
  appCapabilityCatalogSchema,
  type AppCapabilityCatalog,
  type CatalogTool,
} from '@oxy.so/contracts';
import { createHash } from 'node:crypto';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod/v4';
import { toJSONSchema } from 'zod/v4-mini';
import { requestContext } from './context.js';

export type MentionToolPolicy = Pick<
  CatalogTool,
  | 'capabilityPackage'
  | 'requiredCapabilities'
  | 'resourceTypes'
  | 'effect'
  | 'idempotency'
  | 'rollback'
  | 'exposure'
  | 'limitKeys'
  | 'invocation'
>;

// The MCP SDK models raw shapes as mutable records. Zod 4.5 made its public
// ZodRawShape alias readonly, while every concrete tool shape here is a normal
// mutable object literal.
export type MentionToolShape = Record<string, z.ZodType>;

export type MentionToolHandler<Shape extends MentionToolShape> = (
  args: z.infer<z.ZodObject<Shape>>,
) => CallToolResult | Promise<CallToolResult>;

export interface MentionToolDefinition {
  readonly name: string;
  readonly description: string;
  readonly inputShape: MentionToolShape;
  readonly handler: MentionToolHandler<MentionToolShape>;
  readonly policy: MentionToolPolicy;
}

/**
 * The deliberately small registration surface consumed by Mention's tool
 * modules. A tool is declared once; this registry compiles that declaration to
 * both MCP registration and the Oxy capability catalog.
 */
export interface MentionToolRegistrar {
  tool<Shape extends MentionToolShape>(
    name: string,
    description: string,
    inputShape: Shape,
    handler: MentionToolHandler<Shape>,
  ): void;
}

function inputJsonSchema(definition: MentionToolDefinition) {
  const { '~standard': _standard, ...schema } = toJSONSchema(z.object(definition.inputShape), {
    target: 'draft-7',
    io: 'input',
  });
  return schema;
}

export class MentionToolRegistry implements MentionToolRegistrar {
  readonly #definitions: MentionToolDefinition[] = [];
  readonly #names = new Set<string>();

  constructor(
    private readonly policies: Readonly<Record<string, MentionToolPolicy>>,
    private readonly deployment: McpDeploymentIdentity = mcpDeploymentIdentity({}),
  ) {}

  tool<Shape extends MentionToolShape>(
    name: string,
    description: string,
    inputShape: Shape,
    handler: MentionToolHandler<Shape>,
  ): void {
    if (this.#names.has(name)) {
      throw new Error(`Duplicate Mention tool definition: ${name}`);
    }
    const policy = this.policies[name];
    if (!policy) {
      throw new Error(`Missing Mention capability policy for tool: ${name}`);
    }

    this.#names.add(name);
    this.#definitions.push(
      Object.freeze({
        name,
        description,
        inputShape,
        handler: handler as MentionToolHandler<MentionToolShape>,
        policy,
      }),
    );
  }

  definitions(): readonly MentionToolDefinition[] {
    return this.#definitions;
  }

  assertComplete(): void {
    const unusedPolicies = Object.keys(this.policies).filter((name) => !this.#names.has(name));
    if (unusedPolicies.length > 0) {
      throw new Error(`Capability policies without Mention tools: ${unusedPolicies.join(', ')}`);
    }
  }

  /** How `tools/list` describes a tool, beside its name and input schema. */
  #listing(definition: MentionToolDefinition) {
    return {
      description: definition.description,
      annotations: {
        readOnlyHint: definition.policy.effect === 'read',
        destructiveHint:
          definition.policy.effect !== 'read' && definition.policy.rollback === 'none',
        idempotentHint: definition.policy.idempotency !== 'none',
      },
      _meta: {
        'oxy/appId': this.deployment.appId,
        'oxy/toolVersion': '1.0.0',
        'oxy/requiredCapabilities': definition.policy.requiredCapabilities,
        'oxy/resourceTypes': definition.policy.resourceTypes,
      },
    };
  }

  /** Every tool this registry lists over MCP, as data. */
  listedTools() {
    return this.#definitions.map((definition) => ({
      name: definition.name,
      inputSchema: inputJsonSchema(definition),
      ...this.#listing(definition),
    }));
  }

  registerWithMcp(server: McpServer): void {
    for (const definition of this.#definitions) {
      server.registerTool(
        definition.name,
        { ...this.#listing(definition), inputSchema: definition.inputShape },
        async (args, extra) => {
          const context = requestContext.getStore();
          if (
            context?.authMode === 'central' &&
            !definition.policy.requiredCapabilities.every((capability: string) =>
              context.scopes.has(capability),
            )
          ) {
            return {
              content: [
                {
                  type: 'text' as const,
                  text: `This tool requires: ${definition.policy.requiredCapabilities.join(', ')}.`,
                },
              ],
              isError: true,
            };
          }
          if (definition.policy.effect === 'read' || !context) {
            return definition.handler(args);
          }

          if (
            !context.accountId ||
            !context.clientId ||
            !context.tokenId ||
            extra.requestId === undefined
          ) {
            return {
              content: [
                {
                  type: 'text' as const,
                  text: 'This write could not be bound to an authenticated MCP request. Start a new connection and try again.',
                },
              ],
              isError: true,
            };
          }

          const idempotencyKey = effectIdempotencyKey({
            accountId: context.accountId,
            clientId: context.clientId,
            // The stateless /mcp transport has no `extra.sessionId`; the
            // session id the client echoes arrives through the request context
            // instead, so the key is the same whichever task serves the call.
            transportId: context.sessionId ?? extra.sessionId ?? `token:${context.tokenId}`,
            requestId: extra.requestId,
            toolName: definition.name,
          });
          return requestContext.run({ ...context, idempotencyKey, toolName: definition.name }, () =>
            definition.handler(args),
          );
        },
      );
    }
  }

  async invoke(name: string, input: Readonly<Record<string, unknown>>): Promise<CallToolResult> {
    const definition = this.#definitions.find((candidate) => candidate.name === name);
    if (!definition) throw new Error(`Unknown Mention tool: ${name}`);
    const parsed = z.object(definition.inputShape).parse(input);
    return definition.handler(parsed);
  }

  capabilityCatalog(): AppCapabilityCatalog {
    const tools: CatalogTool[] = this.#definitions.map((definition) => ({
      name: definition.name,
      version: '1.0.0',
      description: definition.description,
      inputSchema: inputJsonSchema(definition),
      ...definition.policy,
      // The catalogue contract requires an invocation on every tool. Mention's
      // transport is `internalTransport: 'mcp'`, so nothing serves this path:
      // it is a template, not an address. Changing it changes the digest.
      invocation: {
        method: 'POST',
        path: `/_oxy/capabilities/${definition.name}`,
      },
    }));

    return appCapabilityCatalogSchema.parse({
      schemaVersion: '1',
      appId: this.deployment.appId,
      version: '1.4.0',
      audience: this.deployment.audience,
      internalBaseUrl: this.deployment.resource,
      // Gemies reaches Mention's internal tools over `/_oxy/mcp`, bound to this
      // catalogue's own registration (internal-capability-mcp.ts); the catalogue
      // is the one place that says so (Alia ADR 0020).
      internalTransport: 'mcp',
      externalMcp: { resource: this.deployment.resource },
      accountResourceType: 'mention_account',
      tools,
      events: [],
    });
  }
}

export function effectIdempotencyKey(input: {
  accountId: string;
  clientId: string;
  transportId: string;
  requestId: string | number;
  toolName: string;
}): string {
  const digest = createHash('sha256')
    .update(input.accountId)
    .update('\0')
    .update(input.clientId)
    .update('\0')
    .update(input.transportId)
    .update('\0')
    .update(typeof input.requestId)
    .update(':')
    .update(String(input.requestId))
    .update('\0')
    .update(input.toolName)
    .digest('hex');
  return `mcp:${digest}`;
}
