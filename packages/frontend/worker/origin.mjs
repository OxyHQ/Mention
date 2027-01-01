// The current backend already speaks this protocol. Only public document
// fragments can be cached. A release always renders them into its own shell.
const ORIGIN = 'https://api.mention.org';
const APEX = 'mention.org';
const DOCUMENT_TYPE = 'application/vnd.bloom.document+json';
const TIMEOUT_MS = 5000;
const MAX_DOCUMENT_BYTES = 4 * 1024 * 1024;

function originHeaders(request, env, reading) {
  const headers = new Headers(reading ? undefined : request.headers);
  // Never let a caller provide its own proof of edge identity.
  for (const name of [...headers.keys()]) {
    if (/^(?:x-bloom-|x-forwarded-|x-cloudflare-origin-key$|host$)/i.test(name))
      headers.delete(name);
  }
  if (reading) {
    headers.set('x-bloom-document', 'parts');
    for (const name of ['accept', 'accept-language', 'user-agent']) {
      const value = request.headers.get(name);
      if (value) headers.set(name, value);
    }
  }
  headers.set('x-forwarded-host', APEX);
  headers.set('x-forwarded-proto', 'https');
  const ip = request.headers.get('cf-connecting-ip');
  if (ip) headers.set('x-forwarded-for', ip);
  if (env.BLOOM_EDGE_KEY) {
    headers.set('x-bloom-edge-key', env.BLOOM_EDGE_KEY);
    if (ip) headers.set('x-bloom-client-ip', ip);
    const signal = env.BLOOM_EDGE_BOT_HEADER && request.headers.get(env.BLOOM_EDGE_BOT_HEADER);
    const verified =
      /^(1|true)$/i.test(signal ?? '') ||
      request.cf?.verifiedBotCategory ||
      request.cf?.botManagement?.verifiedBot;
    headers.set('x-bloom-verified-bot', verified ? '1' : '0');
    const country = request.cf?.country;
    if (typeof country === 'string' && /^[a-z0-9]{2}$/i.test(country)) {
      headers.set('x-bloom-client-country', country.toUpperCase());
    }
  }
  return headers;
}

function relay(response, url) {
  const headers = new Headers(response.headers);
  for (const name of [
    'connection',
    'keep-alive',
    'transfer-encoding',
    'content-length',
    'content-encoding',
  ]) {
    headers.delete(name);
  }
  const location = headers.get('location');
  if (location) {
    const to = new URL(location, url);
    if (to.host === APEX || to.origin === ORIGIN) {
      headers.set('location', url.origin + to.pathname + to.search + to.hash);
    }
  }
  return new Response(response.body, { status: response.status, headers });
}

// A signed ActivityPub inbox delivery, a preflight, etc. retain their exact
// method, query, headers and byte stream. Never follow redirects with the key.
export async function forward(request, env, url) {
  try {
    const response = await fetch(ORIGIN + url.pathname + url.search, {
      method: request.method,
      headers: originHeaders(request, env, false),
      body: request.body,
      redirect: 'manual',
      duplex: 'half',
    });
    return relay(response, url);
  } catch {
    return unavailable();
  }
}

export function unavailable() {
  return new Response('Service unavailable', {
    status: 503,
    headers: { 'cache-control': 'no-store', 'retry-after': '30' },
  });
}

// Bound only document JSON. All other representations (sitemaps, media,
// federation, etc.) stream through without buffering the body.
async function readParts(response) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let raw = '';
  let received = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    received += value.byteLength;
    if (received > MAX_DOCUMENT_BYTES) {
      await reader.cancel();
      throw new Error('Document too large');
    }
    raw += decoder.decode(value, { stream: true });
  }
  const parts = JSON.parse(raw + decoder.decode());
  if (parts?.document !== 'page' && parts?.document !== 'app') throw new Error('Invalid document');
  const headers = {};
  for (const name of ['cache-control', 'retry-after', 'x-robots-tag']) {
    const value = response.headers.get(name);
    if (value) headers[name] = value;
  }
  const vary = (response.headers.get('vary') ?? '')
    .split(',')
    .map((v) => v.trim())
    .filter((v) => v && v.toLowerCase() !== 'x-bloom-document');
  return { parts, status: response.status, headers, vary };
}

async function ask(request, env, url, page) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const response = await fetch(ORIGIN + url.pathname + url.search, {
      method: 'GET',
      headers: originHeaders(request, env, true),
      redirect: 'manual',
      signal: controller.signal,
    });
    const type = (response.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
    if (type === DOCUMENT_TYPE) return await readParts(response);
    if (!page || (response.status >= 300 && response.status < 400)) return relay(response, url);

    // Some paths overlap API resources. A browser gets the client shell for
    // those paths. A limiter, challenge or failed origin must stay an error.
    const fallback =
      type === 'text/html' ||
      (type === 'application/json' && request.headers.get('accept')?.includes('text/html'));
    if (fallback && (response.ok || [404, 410].includes(response.status))) {
      return { parts: { document: 'app' }, headers: {}, vary: [] };
    }
    if (fallback || response.status >= 500 || response.status === 429) {
      const retry = response.headers.get('retry-after');
      return {
        failed: true,
        retry: /^\d{1,4}$/.test(retry) && Number(retry) <= 3600 && Number(retry) > 0 ? retry : '30',
      };
    }
    return relay(response, url);
  } catch {
    return { failed: true };
  } finally {
    clearTimeout(timeout);
  }
}

function lifetimes(document) {
  const control = document.headers['cache-control'] ?? '';
  if (/no-store|private|no-cache/i.test(control)) return null;
  if ([404, 410].includes(document.status)) return [60, 0, 0];
  if (document.status !== 200 || !/(?:^|,)\s*public\b/i.test(control)) return null;
  const fresh = /(?:^|,)\s*s-maxage=(\d+)/i.exec(control)?.[1];
  if (!fresh) return null;
  return [
    Number(fresh),
    Number(/(?:^|,)\s*stale-while-revalidate=(\d+)/i.exec(control)?.[1] ?? 0),
    Number(/(?:^|,)\s*stale-if-error=(\d+)/i.exec(control)?.[1] ?? 0),
  ];
}

// Keep the existing keys and record format. Purges of a public URL still
// invalidate its share card, independently of the current web release.
export async function documentFor(request, env, ctx, url) {
  const accept = request.headers.get('accept')?.toLowerCase() ?? '';
  const page =
    !/(?:activity|ld)\+json/.test(accept) &&
    !/^\/(?:\.well-known|ap|media|nodeinfo|oembed|xrpc|embed)(?:\/|$)/.test(url.pathname) &&
    !/\.(?:xml|txt|vtt)$/.test(url.pathname);
  const cache = globalThis.caches?.default;
  if (
    !cache ||
    !page ||
    request.headers.has('authorization') ||
    request.headers.has('cookie') ||
    (accept && !accept.includes('text/html') && !accept.includes('*/*'))
  ) {
    return ask(request, env, url, page);
  }
  const key = new Request(url.href);
  const refresh = async () => {
    const doc = await ask(request, env, url, page);
    if (!doc.parts) return doc;
    const durations = lifetimes(doc);
    if (!durations) {
      await cache.delete(key).catch(() => {});
      return doc;
    }
    const [fresh, stale, error] = durations;
    const record = new Response(JSON.stringify(doc), {
      headers: {
        'content-type': 'application/json',
        'cache-control': `public, max-age=${Math.max(1, fresh + stale + error)}`,
        'x-bloom-stored-at': String(Date.now()),
        'x-bloom-fresh': String(fresh),
        'x-bloom-stale': String(stale),
        'x-bloom-error': String(error),
      },
    });
    await cache.put(key, record).catch(() => {});
    return { ...doc, cache: 'miss' };
  };
  const hit = await cache.match(key).catch(() => undefined);
  if (hit?.headers.has('x-bloom-stored-at')) {
    const age = (Date.now() - Number(hit.headers.get('x-bloom-stored-at'))) / 1000;
    const [fresh, stale, error] = ['fresh', 'stale', 'error'].map((name) =>
      Number(hit.headers.get(`x-bloom-${name}`)),
    );
    if (age <= fresh + stale + error) {
      const kept = await hit.json().catch(() => null);
      if (kept?.parts) {
        if (age <= fresh) return { ...kept, cache: 'hit' };
        if (age <= fresh + stale) {
          ctx.waitUntil(refresh().catch(() => {}));
          return { ...kept, cache: 'stale' };
        }
        const result = await refresh();
        if (!result.failed && !(result.status >= 500)) return result;
        return { ...kept, cache: 'error' };
      }
    }
  }
  return refresh();
}
