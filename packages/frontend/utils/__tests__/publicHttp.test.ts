import { AxiosError, AxiosHeaders } from 'axios';
import axios from 'axios';
import { buildRequestUrl, createPublicHttpClient, serializeParams } from '@/utils/publicHttp';
import { normalizeApiError } from '@/utils/apiError';

/**
 * The public client replaced an axios instance. These pin the request it sends
 * and the errors it throws to what that instance sent and threw, so every
 * caller (and `normalizeApiError`) reads it the same way.
 */

const BASE = 'https://api.mention.test/api';

function mockFetch(
  impl: (url: string, init: RequestInit) => Promise<Response>,
): jest.Mock<Promise<Response>, [string, RequestInit]> {
  const fetchMock = jest.fn(impl);
  global.fetch = fetchMock as unknown as typeof fetch;
  return fetchMock;
}

function jsonResponse(status: number, body: unknown): Response {
  return new Response(typeof body === 'string' ? body : JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
  jest.useRealTimers();
});

describe('the request', () => {
  it('serializes params exactly as axios does', () => {
    const params = {
      q: 'café & co: $1, 2',
      limit: 20,
      publicOnly: true,
      skipped: undefined,
      gone: null,
      ids: ['a b', 'c'],
      when: new Date('2026-01-02T03:04:05.000Z'),
      filter: { kind: 'post', depth: 2 },
    };
    // axios's own serializer, through the instance this client replaced.
    const viaAxios = axios.getUri({ url: '/x', params });
    expect(`/x?${serializeParams(params)}`).toBe(viaAxios);
  });

  it('joins baseURL and path the way axios does', () => {
    for (const path of ['/feed/item/1', 'profile/design/u1', '//cdn.example/x', '']) {
      expect(buildRequestUrl(BASE, path)).toBe(axios.getUri({ baseURL: BASE, url: path }));
    }
    expect(buildRequestUrl(`${BASE}/`, '/a')).toBe(`${BASE}/a`);
    expect(buildRequestUrl(BASE, '/a?x=1', { y: 2 })).toBe(`${BASE}/a?x=1&y=2`);
    expect(buildRequestUrl(BASE, '/a#frag', { y: 2 })).toBe(`${BASE}/a?y=2`);
  });

  it('sends a GET without a Content-Type, and the reader language last', async () => {
    const fetchMock = mockFetch(async () => jsonResponse(200, { ok: true }));
    const client = createPublicHttpClient({
      baseURL: BASE,
      timeout: 15_000,
      requestHeaders: () => ({ 'Accept-Language': 'es-ES' }),
    });
    const response = await client.get<{ ok: boolean }>('/search/overview', {
      params: { q: 'hola' },
      headers: { 'Accept-Language': 'fr-FR' },
    });
    expect(response.data).toEqual({ ok: true });
    expect(response.status).toBe(200);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(`${BASE}/search/overview?q=hola`);
    expect(init.method).toBe('GET');
    expect(init.credentials).toBe('omit');
    expect(init.body).toBeUndefined();
    expect(init.headers).toEqual({
      Accept: 'application/json, text/plain, */*',
      'Accept-Language': 'es-ES',
    });
  });

  it('keeps the original public envelope even for responses with a single data property', async () => {
    const envelope = { data: [{ id: 'a' }] };
    mockFetch(async () => jsonResponse(200, envelope));
    const client = createPublicHttpClient({ baseURL: BASE, timeout: 15000 });
    expect((await client.get('/lanes')).data).toEqual(envelope);
  });

  it('sends a POST body as JSON', async () => {
    const fetchMock = mockFetch(async () => jsonResponse(200, { items: [] }));
    const client = createPublicHttpClient({ baseURL: BASE, timeout: 15_000 });
    await client.post('/posts/documents', { ids: ['p1'] });
    const [, init] = fetchMock.mock.calls[0];
    expect(init.method).toBe('POST');
    expect(init.credentials).toBe('omit');
    expect(init.body).toBe('{"ids":["p1"]}');
    expect((init.headers as Record<string, string>)['Content-Type']).toBe('application/json');
  });

  it('returns a body that is not JSON as text, and an empty body as an empty string', async () => {
    mockFetch(async () => new Response('plain words', { status: 200 }));
    const client = createPublicHttpClient({ baseURL: BASE, timeout: 15_000 });
    expect((await client.get('/x')).data).toBe('plain words');
    mockFetch(async () => new Response(null, { status: 204 }));
    expect((await client.get('/x')).data).toBe('');
  });
});

describe('the failures', () => {
  // What normalizeApiError read off the AxiosError the old client threw.
  function axiosFailure(status: number, data: unknown): AxiosError {
    const config = { headers: new AxiosHeaders() } as never;
    return new AxiosError(
      `Request failed with status code ${status}`,
      status >= 500 ? AxiosError.ERR_BAD_RESPONSE : AxiosError.ERR_BAD_REQUEST,
      config,
      undefined,
      { status, statusText: '', headers: {}, config, data } as never,
    );
  }

  it.each([
    [404, { error: 'Not found', code: 'POST_NOT_FOUND' }],
    [401, { message: 'Sign in' }],
    [410, { error: { code: 'REMOVED', message: 'Gone' } }],
    [500, 'Internal Server Error'],
  ])('a %s answer reads as the axios error did', async (status, body) => {
    mockFetch(async () => jsonResponse(status, body));
    const client = createPublicHttpClient({ baseURL: BASE, timeout: 15_000 });
    const error = await client.get('/x').catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(Error);
    expect(error).toMatchObject({
      name: 'PublicHttpError',
      code: status >= 500 ? 'ERR_BAD_RESPONSE' : 'ERR_BAD_REQUEST',
      status,
      response: { status, data: body },
    });
    expect(normalizeApiError(error)).toEqual(normalizeApiError(axiosFailure(status, body)));
    // A service rethrows with the client error as `cause`; the status survives.
    expect(normalizeApiError(new Error('Failed', { cause: error })).status).toBe(status);
  });

  it('a request that never reaches the server is a network error', async () => {
    mockFetch(async () => {
      throw new TypeError('Failed to fetch');
    });
    const client = createPublicHttpClient({ baseURL: BASE, timeout: 15_000 });
    const error = await client.get('/x').catch((caught: unknown) => caught);
    expect(error).toMatchObject({ code: 'ERR_NETWORK', message: 'Network Error' });
    expect(normalizeApiError(error)).toEqual({ code: 'NETWORK', message: 'Network Error' });
  });

  it('can cancel after receiving headers without leaving the timeout active', async () => {
    jest.useFakeTimers();
    const caller = new AbortController();
    mockFetch(async (_url, init) => {
      const reply = new Response('pending');
      reply.text = jest.fn(async () => {
        caller.abort();
        expect(init.signal?.aborted).toBe(true);
        throw new DOMException('aborted', 'AbortError');
      });
      return reply;
    });
    const client = createPublicHttpClient({ baseURL: BASE, timeout: 15000 });
    await expect(client.get('/x', { signal: caller.signal })).rejects.toMatchObject({
      code: 'ERR_CANCELED',
    });
    expect(jest.getTimerCount()).toBe(0);
  });

  it('the timeout aborts the request as ECONNABORTED', async () => {
    jest.useFakeTimers();
    mockFetch(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          init.signal?.addEventListener('abort', () =>
            reject(new DOMException('aborted', 'AbortError')),
          );
        }),
    );
    const client = createPublicHttpClient({ baseURL: BASE, timeout: 15_000 });
    const pending = client.get('/x').catch((caught: unknown) => caught);
    jest.advanceTimersByTime(15_000);
    const error = await pending;
    expect(error).toMatchObject({
      code: 'ECONNABORTED',
      message: 'timeout of 15000ms exceeded',
    });
    expect(normalizeApiError(error).code).toBe('TIMEOUT');
  });

  it("the caller's abort is a CanceledError, before and during the request", async () => {
    mockFetch(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          init.signal?.addEventListener('abort', () =>
            reject(new DOMException('aborted', 'AbortError')),
          );
        }),
    );
    const client = createPublicHttpClient({ baseURL: BASE, timeout: 15_000 });
    const controller = new AbortController();
    const pending = client.get('/x', { signal: controller.signal }).catch((e: unknown) => e);
    controller.abort();
    const during = await pending;
    expect(during).toBeInstanceOf(Error);
    expect(during).toMatchObject({
      name: 'CanceledError',
      code: 'ERR_CANCELED',
      message: 'canceled',
    });

    const before = await client
      .get('/x', { signal: controller.signal })
      .catch((caught: unknown) => caught);
    expect(before).toMatchObject({ name: 'CanceledError', code: 'ERR_CANCELED' });
  });
});
