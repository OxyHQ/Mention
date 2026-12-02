/**
 * The anonymous Mention API client: the few public reads (and the one public
 * documents lookup) that go out without a session.
 *
 * It replaces the axios instance this used to be, on `fetch`, so axios (~78 KB
 * of startup JavaScript on web, ~58 KB of the Android bundle) leaves the app.
 * Callers and `normalizeApiError` see what they saw from axios:
 *
 * - the same request: `baseURL` joined the way axios joins it, `params`
 *   serialized with axios's encoder (`key[]=a` for arrays, `key[sub]=v` for
 *   objects, null/undefined dropped), `Accept: application/json, text/plain,
 *   * / *`, and `Content-Type: application/json` only when a body is sent, so a
 *   GET stays a simple CORS request;
 * - the same response: `{ data, status, statusText, headers }`, the body parsed
 *   as JSON when it is JSON and returned as text when it is not;
 * - the same failures, as errors that carry `isAxiosError: true` and axios's
 *   `code` and `message`: `ERR_BAD_REQUEST`/`ERR_BAD_RESPONSE` with the
 *   `response` for a non-2xx status, `ECONNABORTED` for the timeout,
 *   `ERR_NETWORK` when nothing came back, and a `CanceledError`
 *   (`ERR_CANCELED`) when the caller's signal aborts.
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

export interface PublicHttpErrorResponse {
  data: unknown;
  status: number;
  statusText: string;
  headers: Record<string, string>;
}

/** A failed public request, shaped like the `AxiosError` it replaces. */
export class PublicHttpError extends Error {
  readonly isAxiosError = true;
  readonly code: string | undefined;
  readonly response?: PublicHttpErrorResponse;
  readonly status?: number;

  constructor(message: string, code: string | undefined, response?: PublicHttpErrorResponse) {
    super(message);
    this.name = code === 'ERR_CANCELED' ? 'CanceledError' : 'AxiosError';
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

/** axios's default params serialization (`AxiosURLSearchParams` through `toFormData`). */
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

/** axios's `buildFullPath` + `buildURL`. */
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

// axios's default `transformResponse`: JSON when it parses, the text otherwise.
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

// axios's `stringifySafely`: a string that is already JSON goes as it is (trimmed).
function stringifyBody(body: unknown): string {
  if (typeof body === 'string') {
    try {
      JSON.parse(body);
      return body.trim();
    } catch {
      // Not JSON: serialized below, as axios does.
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

    // The reader's headers are applied last, as the axios request interceptor applied them.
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

    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, options.timeout);
    const onCallerAbort = () => controller.abort();
    callerSignal?.addEventListener('abort', onCallerAbort);

    try {
      let response: Response;
      try {
        response = await fetch(buildRequestUrl(options.baseURL, url, config.params), {
          method,
          headers,
          body: payload,
          signal: controller.signal,
        });
      } catch {
        if (timedOut) {
          throw new PublicHttpError(`timeout of ${options.timeout}ms exceeded`, 'ECONNABORTED');
        }
        if (callerSignal?.aborted) throw new PublicHttpError('canceled', 'ERR_CANCELED');
        throw new PublicHttpError('Network Error', 'ERR_NETWORK');
      }

      let text: string;
      try {
        text = await response.text();
      } catch {
        if (timedOut) {
          throw new PublicHttpError(`timeout of ${options.timeout}ms exceeded`, 'ECONNABORTED');
        }
        if (callerSignal?.aborted) throw new PublicHttpError('canceled', 'ERR_CANCELED');
        throw new PublicHttpError('Network Error', 'ERR_NETWORK');
      }

      const result: PublicResponse<T> = {
        data: parseBody(text) as T,
        status: response.status,
        statusText: response.statusText,
        headers: readHeaders(response.headers),
      };
      if (response.status >= 200 && response.status < 300) return result;
      throw new PublicHttpError(
        `Request failed with status code ${response.status}`,
        STATUS_CODES[Math.floor(response.status / 100) - 4],
        result,
      );
    } finally {
      clearTimeout(timer);
      callerSignal?.removeEventListener('abort', onCallerAbort);
    }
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
