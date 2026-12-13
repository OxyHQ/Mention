/**
 * HTTP client wrapper for the Mention REST API.
 *
 * Token resolution:
 *   Per-request user token from AsyncLocalStorage context (set by HTTP transport).
 *   Returns an empty string when no token is present (unauthenticated read operations).
 *
 * Reads MENTION_API_URL from the environment for the base URL.
 * MENTION_API_TIMEOUT_MS controls the per-attempt timeout (default: 10 seconds).
 */
import { requestContext } from './context.js';
import { loadApiClientConfig } from './config.js';

export interface ApiError {
  status: number;
  message: string;
  code?: string;
  body: unknown;
}

const apiClientConfig = loadApiClientConfig();
const BASE_URL = apiClientConfig.baseUrl;
export const API_REQUEST_TIMEOUT_MS = apiClientConfig.requestTimeoutMs;
/**
 * A call that stores a file (`POST /posts/intent-media`): the API gives Oxy 75 s to fetch and store it, so
 * the tool waits that long and a little more.
 */
export const MEDIA_REQUEST_TIMEOUT_MS = 90_000;
const RETRYABLE_GET_STATUSES = new Set([408, 500, 502, 503, 504]);
const RETRY_BASE_DELAY_MS = 100;

function resolveToken(): string {
  const ctx = requestContext.getStore();
  return ctx?.userToken || '';
}

function headers(method: string): Record<string, string> {
  const h: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'application/json',
  };
  const token = resolveToken();
  if (token) {
    h.Authorization = `${requestContext.getStore()?.authorizationScheme ?? 'Bearer'} ${token}`;
  }
  const context = requestContext.getStore();
  if (context?.authMode === 'capability' && context.userToken) {
    if (!context.toolName) {
      throw {
        status: 500,
        message: 'Mention refused a capability request without an exact tool binding.',
        body: null,
      } satisfies ApiError;
    }
    h['X-Oxy-Capability-Tool'] = context.toolName;
  }
  if (method !== 'GET' && context?.userToken) {
    if (!context.idempotencyKey || !context.toolName) {
      throw {
        status: 500,
        message: 'Mention refused an MCP write without a bound idempotency key.',
        body: null,
      } satisfies ApiError;
    }
    h['Idempotency-Key'] = context.idempotencyKey;
    if (context.authMode !== 'capability') {
      h['X-Oxy-MCP-Tool'] = context.toolName;
    }
  }
  return h;
}

function buildUrl(
  path: string,
  query?: Record<string, string | number | boolean | undefined>,
): string {
  const url = new URL(`${BASE_URL}${path}`);
  if (query) {
    for (const [key, value] of Object.entries(query)) {
      if (value !== undefined && value !== null && value !== '') {
        url.searchParams.set(key, String(value));
      }
    }
  }
  return url.toString();
}

async function request<T = unknown>(
  method: string,
  path: string,
  options?: {
    query?: Record<string, string | number | boolean | undefined>;
    body?: unknown;
    /** This call's deadline, for one that stores a file (`MEDIA_REQUEST_TIMEOUT_MS`); else the client's. */
    timeoutMs?: number;
  },
): Promise<T> {
  const timeoutMs = options?.timeoutMs ?? API_REQUEST_TIMEOUT_MS;
  const url = buildUrl(path, options?.query);
  const attempts = method === 'GET' ? 2 : 1;

  const requestHeaders = headers(method);
  const body = options?.body === undefined ? undefined : JSON.stringify(options.body);

  for (let attempt = 0; attempt < attempts; attempt++) {
    if (attempt > 0) await waitBeforeRetry();
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);
    timer.unref?.();

    try {
      const response = await fetch(url, {
        method,
        headers: requestHeaders,
        body,
        signal: controller.signal,
      });

      if (
        !response.ok &&
        method === 'GET' &&
        attempt === 0 &&
        RETRYABLE_GET_STATUSES.has(response.status)
      ) {
        await response.body?.cancel();
        continue;
      }

      if (!response.ok) {
        throw await responseToApiError(response);
      }

      // Some endpoints return 204 No Content.
      if (response.status === 204) {
        return {} as T;
      }

      // Keep the deadline active until the body is consumed, not just until
      // headers arrive. A stalled body otherwise holds a tool call forever.
      return (await response.json()) as T;
    } catch (error) {
      if (method === 'GET' && attempt === 0 && (timedOut || !isApiError(error))) {
        continue;
      }
      if (timedOut) {
        throw {
          status: 504,
          message: `Mention API timed out after ${timeoutMs}ms.`,
          body: null,
        } satisfies ApiError;
      }
      throw normalizeNetworkError(error);
    } finally {
      clearTimeout(timer);
    }
  }

  throw {
    status: 503,
    message: 'Mention API request failed after retry.',
    body: null,
  } satisfies ApiError;
}

async function responseToApiError(response: Response): Promise<ApiError> {
  const rawBody = await response.text();
  let body: unknown = rawBody;
  if (rawBody) {
    try {
      body = JSON.parse(rawBody);
    } catch {
      // Preserve non-JSON upstream responses for diagnostics.
    }
  }

  const envelope =
    typeof body === 'object' && body !== null ? (body as Record<string, unknown>) : undefined;
  const nested =
    typeof envelope?.error === 'object' && envelope.error !== null
      ? (envelope.error as Record<string, unknown>)
      : undefined;
  let message: string;
  if (response.status === 401) {
    message =
      'Authentication required. Reconnect your Mention account in the MCP client and try again.';
  } else if (typeof envelope?.message === 'string') {
    message = envelope.message;
  } else if (typeof nested?.message === 'string') {
    message = nested.message;
  } else if (typeof envelope?.error === 'string') {
    message = envelope.error;
  } else {
    message = `HTTP ${response.status} ${response.statusText}`;
  }
  const code =
    response.status === 401
      ? undefined
      : typeof nested?.code === 'string'
        ? nested.code
        : typeof envelope?.code === 'string'
          ? envelope.code
          : undefined;
  return { status: response.status, message, ...(code ? { code } : {}), body };
}

function normalizeNetworkError(error: unknown): ApiError {
  if (isApiError(error)) {
    return error;
  }
  const detail = error instanceof Error ? error.message : String(error);
  return {
    status: 503,
    message: `Mention API is unavailable: ${detail}`,
    body: null,
  };
}

function isApiError(error: unknown): error is ApiError {
  return typeof error === 'object' && error !== null && 'status' in error && 'message' in error;
}

async function waitBeforeRetry(): Promise<void> {
  const jitteredDelay = Math.round(RETRY_BASE_DELAY_MS * (0.5 + Math.random()));
  await new Promise<void>((resolve) => setTimeout(resolve, jitteredDelay));
}

export const api = {
  get<T = unknown>(
    path: string,
    query?: Record<string, string | number | boolean | undefined>,
  ): Promise<T> {
    return request<T>('GET', path, { query });
  },

  post<T = unknown>(
    path: string,
    body?: unknown,
    query?: Record<string, string | number | boolean | undefined>,
    options?: { timeoutMs?: number },
  ): Promise<T> {
    return request<T>('POST', path, { body, query, ...options });
  },

  put<T = unknown>(path: string, body?: unknown): Promise<T> {
    return request<T>('PUT', path, { body });
  },

  patch<T = unknown>(path: string, body?: unknown): Promise<T> {
    return request<T>('PATCH', path, { body });
  },

  delete<T = unknown>(path: string, body?: unknown): Promise<T> {
    return request<T>('DELETE', path, { body });
  },
};

/**
 * Format an API error into a user-friendly string for MCP tool responses.
 */
export function formatApiError(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'status' in error && 'message' in error) {
    const apiErr = error as ApiError;
    return `API error (${apiErr.status})${apiErr.code ? ` [${apiErr.code}]` : ''}: ${apiErr.message}`;
  }
  if (error instanceof Error) {
    return `Error: ${error.message}`;
  }
  return `Unknown error: ${String(error)}`;
}
