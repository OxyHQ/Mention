import {
  mcpDeploymentIdentity,
  withManagedDeploymentEnvironment,
  type McpDeploymentIdentity,
} from '@mention/shared-types/deployment';
import { INLINE_MEDIA_MAX_JSON_BYTES } from '@mention/shared-types/media';
import { z } from 'zod/v4';

const DEFAULT_API_URL = 'https://api.mention.earth';
const DEFAULT_MCP_PUBLIC_URL = 'https://mcp.mention.earth';
const DEFAULT_OXY_API_URL = 'https://api.oxy.so';

const apiClientEnvSchema = z.object({
  MENTION_API_URL: z.string().url().default(DEFAULT_API_URL),
  MENTION_API_TIMEOUT_MS: z.coerce.number().int().positive().default(10_000),
});

const httpEnvSchema = z.object({
  MCP_PORT: z.coerce.number().int().min(0).max(65_535).default(3_100),
  MENTION_MCP_PUBLIC_URL: z.string().url().default(DEFAULT_MCP_PUBLIC_URL),
  OXY_API_URL: z.string().url().default(DEFAULT_OXY_API_URL),
  MENTION_SERVICE_APPLICATION_ID: z.string().trim().min(1).optional(),
  OXY_SERVICE_API_KEY: z
    .string()
    .optional()
    .refine((v) => !v, 'Use an infrastructure workload role; service keys are retired'),
  OXY_SERVICE_API_SECRET: z
    .string()
    .optional()
    .refine((v) => !v, 'Use an infrastructure workload role; service keys are retired'),
});

/** The largest JSON request body kept in memory. */
const MAX_REQUEST_BODY_BYTES = 1_048_576;
/** An authenticated call's body: an inline file (`upload-media`) as base64 in its JSON-RPC envelope. */
const MAX_MEDIA_REQUEST_BODY_BYTES = INLINE_MEDIA_MAX_JSON_BYTES;
/** How many bodies past `MAX_REQUEST_BODY_BYTES` a task reads at once (about 22 MB each, in a 1.5 GB task). */
const LARGE_BODY_SLOTS = 4;
/** Per-task cap for open legacy `/sse` sessions. */
const MAX_SESSIONS = 1_000;

const DEFAULT_CORS_ORIGINS = [
  'https://claude.ai',
  'https://www.claude.ai',
  'https://api.anthropic.com',
] as const;

export interface ApiClientConfig {
  baseUrl: string;
  requestTimeoutMs: number;
}

export interface McpHttpConfig {
  port: number;
  maxRequestBodyBytes: number;
  /** What an authenticated `/mcp` call may send: an inline file. */
  maxMediaRequestBodyBytes: number;
  largeBodySlots: number;
  maxSessions: number;
  publicUrl: string;
  oxyApiUrl: string;
  /** Mention's registered Oxy application, when the task names it. */
  applicationId?: string;
  allowedOrigins: ReadonlySet<string>;
  deploymentIdentity?: McpDeploymentIdentity;
}

export function loadApiClientConfig(env: NodeJS.ProcessEnv = process.env): ApiClientConfig {
  const parsed = parseEnvironment(
    apiClientEnvSchema,
    withManagedDeploymentEnvironment(env),
    'MCP API client',
  );
  return {
    baseUrl: stripTrailingSlashes(parsed.MENTION_API_URL),
    requestTimeoutMs: parsed.MENTION_API_TIMEOUT_MS,
  };
}

export function loadMcpHttpConfig(env: NodeJS.ProcessEnv = process.env): McpHttpConfig {
  const parsed = parseEnvironment(
    httpEnvSchema,
    withManagedDeploymentEnvironment(env),
    'MCP HTTP server',
  );
  const deploymentIdentity = mcpDeploymentIdentity(env);
  return {
    deploymentIdentity,
    port: parsed.MCP_PORT,
    maxRequestBodyBytes: MAX_REQUEST_BODY_BYTES,
    maxMediaRequestBodyBytes: MAX_MEDIA_REQUEST_BODY_BYTES,
    largeBodySlots: LARGE_BODY_SLOTS,
    maxSessions: MAX_SESSIONS,
    publicUrl: stripTrailingSlashes(parsed.MENTION_MCP_PUBLIC_URL),
    oxyApiUrl: stripTrailingSlashes(parsed.OXY_API_URL),
    ...(parsed.MENTION_SERVICE_APPLICATION_ID
      ? { applicationId: parsed.MENTION_SERVICE_APPLICATION_ID }
      : {}),
    allowedOrigins: new Set(DEFAULT_CORS_ORIGINS),
  };
}

function stripTrailingSlashes(value: string): string {
  return value.replace(/\/+$/, '');
}

function parseEnvironment<T extends z.ZodType>(
  schema: T,
  env: NodeJS.ProcessEnv,
  label: string,
): z.infer<T> {
  const result = schema.safeParse(env);
  if (result.success) return result.data;

  const details = result.error.issues
    .map((issue) => `${issue.path.join('.') || 'environment'}: ${issue.message}`)
    .join('; ');
  throw new Error(`Invalid ${label} configuration: ${details}`);
}
