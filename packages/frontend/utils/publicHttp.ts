/**
 * Session-free reads use fetch on both platforms. Keep API envelopes intact
 * (notably `{ data: ... }` on public lanes) and preserve the query encoding,
 * retry signals and HTTP errors expected by existing callers.
 */
export interface PublicRequestConfig {
  params?: Record<string, unknown>;
  signal?: AbortSignal;
  headers?: Record<string, string>;
  /** Accepted for the callers that share a config with the linked client; inert here. */
  retry?: boolean;
}

export interface PublicResponse<T> {
  data: T;
  status: number;
  statusText: string;
  headers: Record<string, string>;
}

export class PublicHttpError extends Error {
  readonly code: string | undefined;
  readonly response?: PublicResponse<unknown>;
  readonly status?: number;

  constructor(message: string, code: string | undefined, response?: PublicResponse<unknown>) {
    super(message);
    this.name = code === 'ERR_CANCELED' ? 'CanceledError' : 'PublicHttpError';
    this.code = code;
    if (response) {
      this.response = response;
      this.status = response.status;
    }
  }
}

export interface PublicHttpClientOptions {
  baseURL: string;
  timeout: number;
  /** Read for every request: headers that follow the reader (e.g. `Accept-Language`). */
  requestHeaders?: () => Record<string, string>;
}

// axios's `buildURL` encoder: encodeURIComponent, then ':', '$', ',' and ' ' kept readable.
function encode(value: string): string {
  return encodeURIComponent(value)
    .replace(/%3A/gi, ':')
    .replace(/%24/g, '$')
    .replace(/%2C/gi, ',')
    .replace(/%20/g, '+');
}

function convertValue(value: unknown): string {
  if (value === null) return '';
  if (value instanceof Date) return value.toISOString();
  return String(value);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object') return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === null || prototype === Object.prototype;
}

/** The API expects repeated key[] values and bracketed names for filters. */
export function serializeParams(params: Record<string, unknown>): string {
  const pairs: [string, string][] = [];
  const visit = (key: string, value: unknown) => {
    if (value === undefined || value === null) return;
    if (Array.isArray(value)) {
      for (const element of value) {
        if (element === undefined || element === null) continue;
        pairs.push([`${key}[]`, convertValue(element)]);
      }
      return;
    }
    if (isPlainObject(value)) {
      for (const [child, childValue] of Object.entries(value))
        visit(`${key}[${child}]`, childValue);
      return;
    }
    pairs.push([key, convertValue(value)]);
  };
  for (const [key, value] of Object.entries(params)) visit(key, value);
  return pairs.map(([key, value]) => `${encode(key)}=${encode(value)}`).join('&');
}

/** Join paths without dropping the API prefix, including for slash-prefixed endpoints. */
export function buildRequestUrl(
  baseURL: string,
  url: string,
  params?: Record<string, unknown>,
): string {
  const absolute = /^([a-z][a-z\d+\-.]*:)?\/\//i.test(url);
  let full =
    absolute || !baseURL
      ? url
      : url
        ? `${baseURL.replace(/\/?\/$/, '')}/${url.replace(/^\/+/, '')}`
        : baseURL;
  if (!params) return full;
  const serialized = serializeParams(params);
  if (!serialized) return full;
  const hash = full.indexOf('#');
  if (hash !== -1) full = full.slice(0, hash);
  return `${full}${full.includes('?') ? '&' : '?'}${serialized}`;
}

function readHeaders(headers: Headers): Record<string, string> {
  const out: Record<string, string> = {};
  headers.forEach((value, key) => {
    out[key] = value;
  });
  return out;
}

// Plain text responses and empty bodies are valid.
function parseBody(text: string): unknown {
  if (!text) return text;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

// axios's `settle`: a 4xx is a bad request, a 5xx a bad response, anything else has no code.
const STATUS_CODES: (string | undefined)[] = ['ERR_BAD_REQUEST', 'ERR_BAD_RESPONSE'];

// Avoid double-encoding pre-serialized JSON.
function stringifyBody(body: unknown): string {
  if (typeof body === 'string') {
    try {
      JSON.parse(body);
      return body.trim();
    } catch {
      // Serialize plain strings below.
    }
  }
  return JSON.stringify(body);
}

export function createPublicHttpClient(options: PublicHttpClientOptions) {
  async function request<T>(
    method: 'GET' | 'POST',
    url: string,
    body: unknown,
    config: PublicRequestConfig = {},
  ): Promise<PublicResponse<T>> {
    const callerSignal = config.signal;
    if (callerSignal?.aborted) throw new PublicHttpError('canceled', 'ERR_CANCELED');

    const headers: Record<string, string> = {
      Accept: 'application/json, text/plain, */*',
      ...config.headers,
      ...options.requestHeaders?.(),
    };
    let payload: string | undefined;
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
      payload = stringifyBody(body);
    }

    const target = buildRequestUrl(options.baseURL, url, config.params);
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, options.timeout);
    const onCallerAbort = () => controller.abort();
    callerSignal?.addEventListener('abort', onCallerAbort);

    let response: Response;
    let text: string;
    try {
      response = await fetch(target, {
        method,
        headers,
        body: payload,
        signal: controller.signal,
        credentials: 'omit',
      });
      text = await response.text();
    } catch {
      if (timedOut) {
        throw new PublicHttpError(`timeout of ${options.timeout}ms exceeded`, 'ECONNABORTED');
      }
      if (callerSignal?.aborted) throw new PublicHttpError('canceled', 'ERR_CANCELED');
      throw new PublicHttpError('Network Error', 'ERR_NETWORK');
    } finally {
      clearTimeout(timer);
      callerSignal?.removeEventListener('abort', onCallerAbort);
    }

    const result: PublicResponse<T> = {
      data: parseBody(text) as T,
      status: response.status,
      statusText: response.statusText,
      headers: readHeaders(response.headers),
    };
    if (response.ok) return result;
    throw new PublicHttpError(
      `Request failed with status code ${response.status}`,
      STATUS_CODES[Math.floor(response.status / 100) - 4],
      result,
    );
  }

  return {
    get<T = unknown>(url: string, config?: PublicRequestConfig): Promise<PublicResponse<T>> {
      return request<T>('GET', url, undefined, config);
    },
    post<T = unknown>(
      url: string,
      body?: unknown,
      config?: PublicRequestConfig,
    ): Promise<PublicResponse<T>> {
      return request<T>('POST', url, body, config);
    },
  };
}
