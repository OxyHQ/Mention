import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { carryAssets } from '../deploy/web/carry-assets.mjs';
import {
  checkExport,
  inlineHashes,
  inlineScripts,
  routePatterns,
} from '../deploy/web/check-first-load.mjs';
import { createWorker } from '../packages/frontend/worker/index.mjs';

const shell = readFileSync(
  new URL('../packages/frontend/public/index.html', import.meta.url),
  'utf8',
);
const routes = routePatterns([
  '(app)/(tabs)/index.tsx',
  '(app)/(tabs)/activity.tsx',
  '(app)/(tabs)/notifications.tsx',
  '(app)/chat/index.tsx',
  '(app)/chat/[id].tsx',
  '(app)/chat/ch/[handle].tsx',
  '(app)/explore/index.tsx',
  '(app)/feeds/view.tsx',
  '(app)/topic-context/[topicId]/[statId].tsx',
  '(app)/t/[name]/stats/[statId].tsx',
  '(app)/settings/index.tsx',
  '(app)/[username]/index.tsx',
  '(app)/[username]/about.tsx',
  '(app)/[username]/clips.tsx',
  '(app)/[username]/playlists.tsx',
  '(app)/[username]/watch.tsx',
  '(app)/[username]/writers.tsx',
  '(app)/channels.tsx',
  '(app)/c/[username].tsx',
  '(app)/(tabs)/clips.tsx',
  '(app)/clips/[...target].tsx',
  '(app)/watch/index.tsx',
  '(app)/watch/films.tsx',
  '(app)/watch/documentaries.tsx',
  '(app)/watch/series.tsx',
  '(app)/watch/videos.tsx',
  '(app)/watch/clips.tsx',
  '(app)/watch/peliculas.tsx',
  '(app)/watch/documentales.tsx',
  '(app)/watch/[id].tsx',
  '(app)/watch/[id]/[mediaIndex].tsx',
  '(app)/+not-found.tsx',
  '(app)/__tests__/example.test.tsx',
  '(app)/hidden.native.tsx',
  '(app)/_layout.tsx',
  '(app)/deck.web.tsx',
]);
const contentType = 'application/vnd.bloom.document+json; charset=utf-8';
const chunk = `/_expo/static/js/web/entry-${'1'.repeat(32)}.js`;
const origin = 'https://mention.org';

function parts(data = {}, status = 200, headers = {}) {
  return Response.json(
    { document: 'page', ...data },
    {
      status,
      headers: {
        'content-type': contentType,
        vary: 'Accept, X-Bloom-Document, Accept-Language',
        ...headers,
      },
    },
  );
}

function fixture(
  t,
  originFetch = () => parts(),
  assetFetch = () => new Response(null, { status: 404 }),
) {
  const requests = [];
  const background = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    requests.push({ url, ...init });
    return originFetch(requests.at(-1));
  });
  const worker = createWorker({
    shell,
    routes,
    hashes: inlineHashes(shell),
    assets: ['/manifest.json'],
  });
  const env = {
    ASSETS: { fetch: assetFetch },
    BLOOM_EDGE_KEY: randomUUID(),
    BLOOM_EDGE_BOT_HEADER: 'x-verified-bot',
  };
  function request(path, init, cf) {
    const req = new Request(origin + path, init);
    req.cf = cf;
    return worker.fetch(req, env, {
      waitUntil(promise) {
        background.push(promise);
      },
    });
  }
  return { request, env, requests, background };
}

function cacheFixture(t) {
  const original = globalThis.caches;
  const records = new Map();
  globalThis.caches = {
    default: {
      async match(key) {
        return records.get(key.url)?.clone();
      },
      async put(key, value) {
        records.set(key.url, value);
      },
      async delete(key) {
        return records.delete(key.url);
      },
    },
  };
  t.after(() => {
    if (original) globalThis.caches = original;
    else delete globalThis.caches;
  });
  return records;
}

test('uses the current document origin, retaining SEO, language, first frame and public profile bootstrap', async (t) => {
  const head =
    '<title data-mention-seo="true">A $&amp; B</title>' +
    '<link rel="canonical" href="https://mention.org/@reader">' +
    '<script id="mention-bootstrap" type="application/json">{}</script>' +
    '<script type="application/ld+json">{}</script>';
  const body = '<div id="mention-prerender"><h1>A $1</h1></div>';
  const { request, requests, env } = fixture(t, () =>
    parts({ head, body, lang: 'es', interfaceLang: 'ca' }),
  );
  const response = await request(
    '/@reader?hl=ca',
    {
      headers: {
        accept: 'text/html',
        'cf-connecting-ip': '192.0.2.7',
        'x-verified-bot': '1',
        'x-bloom-edge-key': 'fake',
        'x-bloom-client-ip': '192.0.2.1',
        'x-forwarded-host': 'wrong.example',
        cookie: 'private',
        authorization: 'private',
      },
    },
    { country: 'es' },
  );
  const [sent] = requests;
  assert.equal(sent.url, 'https://api.mention.org/@reader?hl=ca');
  assert.equal(sent.redirect, 'manual');
  assert.equal(sent.headers.get('x-bloom-document'), 'parts');
  assert.equal(sent.headers.get('x-forwarded-host'), 'mention.org');
  assert.equal(sent.headers.get('x-bloom-edge-key'), env.BLOOM_EDGE_KEY);
  assert.equal(sent.headers.get('x-bloom-client-ip'), '192.0.2.7');
  assert.equal(sent.headers.get('x-bloom-client-country'), 'ES');
  assert.equal(sent.headers.get('x-bloom-verified-bot'), '1');
  assert.equal(sent.headers.has('cookie'), false);
  assert.equal(sent.headers.has('authorization'), false);
  const html = await response.text();
  assert.ok(html.includes(head));
  assert.equal(html.match(/<title\b/g).length, 1);
  assert.ok(html.includes(body) && html.indexOf(body) < html.indexOf('id="root"'));
  assert.ok(html.includes('lang="es"') && html.includes('data-bloom-ui-lang="ca"'));
  assert.ok(!html.includes('You need to enable JavaScript'));
  assert.equal(response.headers.get('cache-control'), 'no-cache');
  assert.equal(response.headers.get('vary'), 'Accept-Encoding, Accept, Accept-Language');
  assert.equal(response.headers.get('x-frame-options'), 'DENY');
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
  assert.match(response.headers.get('strict-transport-security'), /includeSubDomains/);
});

test('only build scripts have CSP hashes, never inline content from the API', async (t) => {
  const injected = '<script>window.untrusted=true</script>';
  const { request } = fixture(t, () => parts({ head: injected }));
  const csp = (await request('/')).headers.get('content-security-policy');
  assert.match(csp, /connect-src 'self' https: wss: blob:/);
  assert.match(csp, /worker-src 'self' blob:;/);
  assert.match(csp, /script-src 'self' 'wasm-unsafe-eval'/);
  assert.match(csp, /require-trusted-types-for 'script'; trusted-types default/);
  assert.doesNotMatch(
    csp.split('; ').find((entry) => entry.startsWith('script-src ')),
    /'unsafe-(?:inline|eval)'/,
  );
  assert.ok(inlineHashes(shell).length);
  for (const hash of inlineHashes(shell)) assert.ok(csp.includes(hash));
  assert.ok(!csp.includes(inlineHashes(injected)[0]));
});

test('new profile tabs load one existing profile document without redirecting the browser', async (t) => {
  const { request, requests } = fixture(t, ({ url }) => {
    if (!/^\/@x(?:@elsewhere\.org)?\/(?:about|videos)$/.test(new URL(url).pathname)) {
      return parts({}, 404);
    }
    return parts({ head: '<title>Public profile</title>' }, 200, { 'x-robots-tag': 'noindex' });
  });
  const headers = { accept: 'text/html' };
  for (const [path, target] of [
    ['/@x/watch?hl=es', '/@x/videos?hl=es'],
    ['/@x/clips/', '/@x/videos'],
    ['/@x@elsewhere.org/playlists', '/@x@elsewhere.org/videos'],
    ['/%40x/writers', '/@x/about'],
  ]) {
    const before = requests.length;
    const res = await request(path, { headers });
    assert.equal(res.status, 200, path);
    assert.equal(res.headers.get('x-robots-tag'), 'noindex');
    assert.match(await res.text(), /<title>Public profile<\/title>/);
    assert.equal(res.headers.get('location'), null);
    assert.equal(requests.length, before + 1);
    const dest = new URL(requests.at(-1).url);
    assert.equal(dest.pathname + dest.search, target);
  }
  assert.equal((await request('/@x/clips', { method: 'HEAD' })).status, 200);
  assert.equal((await request('/@missing/watch', { headers })).status, 404);
  for (const path of ['/@x/watch/extra', '/@x/made-up', '/x/clip', '/clips/x', '/watch/x']) {
    await request(path, { headers });
    assert.equal(new URL(requests.at(-1).url).pathname, path);
  }
  for (const accept of [
    'application/activity+json',
    'application/ld+json, */*',
    'application/json',
  ]) {
    await request('/@x/watch', { headers: { accept } });
    assert.equal(new URL(requests.at(-1).url).pathname, '/@x/watch');
  }
});

test('Clips and valid media positions are app screens while public clip documents keep their status', async (t) => {
  const { request } = fixture(t, ({ url }) =>
    new URL(url).pathname === '/clips/gone'
      ? parts({}, 404)
      : parts({ document: 'app' }, 404, { 'x-robots-tag': 'noindex' }),
  );
  for (const path of [
    '/clips',
    '/clips/',
    '/clips?postId=a&mediaIndex=1',
    '/clips/a/0',
    '/clips/a/2/',
  ]) {
    const reply = await request(path);
    assert.equal(reply.status, 200, path);
    assert.equal(reply.headers.get('x-robots-tag'), 'noindex', path);
    assert.ok((await reply.text()).includes('root'));
  }
  assert.equal((await request('/clips/gone')).status, 404);
});

test('Expo app routes require a real screen, including @ profiles, tabs and web-specific files', async (t) => {
  const { request } = fixture(t, () => parts({ document: 'app' }));
  for (const path of [
    '/',
    '/activity',
    '/chat',
    '/chat/42',
    '/chat/ch/test',
    '/@a@example.org',
    '/%40tester/about',
    '/deck',
    '/clips/42',
    '/clips/42/',
    '/watch',
    '/watch/films',
    '/watch/documentaries',
    '/watch/peliculas',
    '/watch/documentales',
    '/watch/series',
    '/watch/videos',
    '/watch/clips',
    '/watch/singularity?mode=details',
    '/watch/01a26ed0-7a94-7156-87de-bf5746534894/2?t=30',
    '/settings/',
    '/topic-context/example-topic/example-stat',
    '/t/example-trend/stats/example-stat',
    '/feeds/view?descriptor=trending',
  ]) {
    assert.equal((await request(path)).status, 200, path);
  }
  for (const path of [
    '/garbage',
    '/topic-context/example-topic',
    '/topic-context/example-topic/example-stat/extra',
    '/t/example-trend/stats',
    '/t/example-trend/stats/example-stat/extra',
    '/feeds/view/trend%7Cliteral/unencoded',
    '/feeds/view/trend%7C%ZZ',
    '/feeds/view/trend%7Cbad%0D%0Aheader',
    '/notifications',
    '/_layout',
    '/hidden',
    '/example',
    '/foo/about',
    '/channels',
    '/c/abc',
    '/clips/a/2/unknown',
    '/clips/a/-1',
    '/clips/a/1.5',
    '/clips/a/not-an-index',
    '/clips/a/9007199254740992',
    '/watch/id/2/unknown',
    '/unknown/page',
  ]) {
    const res = await request(path);
    assert.equal(res.status, 404, path);
    assert.equal(res.headers.get('x-robots-tag'), 'noindex');
    assert.ok((await res.text()).includes('id="root"'));
  }
});

test('real error pages preserve the origin status and headers, HEAD has no body', async (t) => {
  let status = 410;
  const { request } = fixture(t, () =>
    parts({ noscript: 'Gone' }, status, {
      'cache-control': 'no-store',
      'retry-after': '60',
      'x-robots-tag': 'noindex, nofollow',
    }),
  );
  const gone = await request('/p/removed');
  assert.equal(gone.status, 410);
  assert.equal(gone.headers.get('cache-control'), 'no-store');
  assert.equal(gone.headers.get('x-robots-tag'), 'noindex, nofollow');
  assert.match(await gone.text(), /<noscript>Gone<\/noscript>/);
  status = 503;
  const head = await request('/p/failed', { method: 'HEAD' });
  assert.equal(head.status, 503);
  assert.equal(head.headers.get('retry-after'), '60');
  assert.equal(head.body, null);
});

test('legacy descriptor paths use a single encoded query on the Expo feed screen', async (t) => {
  const { request, requests } = fixture(t, () => parts({ document: 'app' }));
  const descriptors = [
    'following',
    'trend|#C++ & 東京?sort=top|latest',
    'feedgen|at://did:plc:example/app.bsky.feed.generator/alpha',
  ];
  for (const descriptor of descriptors) {
    const encoded = encodeURIComponent(descriptor);
    const path = `/feeds/view/${encoded}/?descriptor=following&title=spoof`;
    const response = await request(path);
    assert.equal(response.status, 301);
    assert.equal(response.headers.get('location'), `/feeds/view?descriptor=${encoded}`);
  }
  const head = await request('/feeds/view/trend%7CC++', { method: 'HEAD' });
  assert.equal(head.headers.get('location'), '/feeds/view?descriptor=trend%7CC%2B%2B');
  assert.equal(head.body, null);
  assert.equal(requests.length, 0);
  const current = await request('/feeds/view?descriptor=trending&title=Trending');
  assert.equal(current.status, 200);
  assert.equal(current.headers.get('location'), null);
});

test('canonical and chat redirects keep the reader on the apex', async (t) => {
  const { request, requests } = fixture(t, () =>
    Response.redirect('https://api.mention.org/@reader?ref=1', 301),
  );
  assert.equal((await request('/messages/27?ref=1')).headers.get('location'), '/chat/27?ref=1');
  assert.equal((await request('/messages')).headers.get('location'), '/chat');
  assert.equal(requests.length, 0);
  const redirect = await request('/%40Reader?ref=1');
  assert.equal(redirect.status, 301);
  assert.equal(redirect.headers.get('location'), 'https://mention.org/@reader?ref=1');
});

test('stale Expo and prior Bloom chunks return a non-cacheable 404 with no HTML', async (t) => {
  const { request, requests } = fixture(
    t,
    undefined,
    () => new Response(shell, { headers: { 'content-type': 'text/html' } }),
  );
  for (const path of [
    chunk,
    '/assets/old.woff2',
    '/entry.js',
    '/chunk-abc.js',
    '/bloom.css',
    '/allo-engine.js',
  ]) {
    const res = await request(path);
    assert.equal(res.status, 404);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.doesNotMatch(await res.text(), /<html/);
  }
  assert.equal(requests.length, 0);
});

test('the chat engine is a same-origin asset, excluded from the PWA cache', async (t) => {
  const { request, requests } = fixture(
    t,
    undefined,
    () =>
      new Response('worker', {
        headers: { 'content-type': 'text/javascript', 'cache-control': 'public, immutable' },
      }),
  );
  for (const method of ['GET', 'HEAD']) {
    const response = await request('/allo-engine.js', { method });
    assert.equal(response.status, 200);
    assert.equal(await response.text(), method === 'GET' ? 'worker' : '');
    assert.equal(response.headers.get('content-type'), 'text/javascript');
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.equal(response.headers.get('cross-origin-resource-policy'), 'same-origin');
    assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
  }
  assert.equal(requests.length, 0);
});

test('immutable Expo assets and existing manifest URLs go to the current asset binding', async (t) => {
  const { request, requests } = fixture(t, undefined, (req) => {
    if (new URL(req.url).pathname === '/manifest.json') return Response.json({ name: 'Mention' });
    if (new URL(req.url).pathname !== chunk) return new Response(null, { status: 404 });
    return new Response('script', {
      headers: {
        'content-type': 'application/javascript',
        'cache-control': 'public, max-age=31536000, immutable',
      },
    });
  });
  const asset = await request(chunk);
  assert.equal(await asset.text(), 'script');
  assert.match(asset.headers.get('cache-control'), /immutable/);
  assert.equal((await request('/_expo/missing.js')).status, 404);
  assert.deepEqual(await (await request('/manifest.webmanifest')).json(), { name: 'Mention' });
  assert.equal(requests.length, 0);
});

test('sitemaps, discovery, webfinger, oEmbed and the existing video player pass through', async (t) => {
  const { request } = fixture(t, ({ url }) => {
    if (url.includes('/embed/'))
      return new Response('<video></video>', {
        headers: {
          'content-type': 'text/html',
          'content-security-policy': "default-src 'none'; frame-ancestors *",
        },
      });
    return Response.json({ url });
  });
  for (const path of [
    '/.well-known/assetlinks.json',
    '/.well-known/webfinger?resource=acct%3Auser%40mention.org',
    '/robots.txt',
    '/sitemap.xml',
    '/oembed?url=x',
    '/nodeinfo/2.0',
    '/ap/users/reader',
  ]) {
    const res = await request(path, { headers: { accept: 'text/html' } });
    assert.equal((await res.json()).url, `https://api.mention.org${path}`);
  }
  const player = await request('/embed/42');
  assert.equal(await player.text(), '<video></video>');
  assert.equal(player.headers.has('x-frame-options'), false);
  assert.equal(
    player.headers.get('content-security-policy'),
    "default-src 'none'; frame-ancestors *",
  );
});

test('ActivityPub transport remains signed, streamed and free of spoofed edge headers', async (t) => {
  const { request, requests, env } = fixture(t, () => new Response(null, { status: 202 }));
  delete env.BLOOM_EDGE_KEY;
  const body = '{"type":"Like"}';
  const response = await request('/ap/users/test/inbox?v=1', {
    method: 'POST',
    body,
    headers: {
      signature: 'placeholder',
      'content-type': 'application/activity+json',
      'x-bloom-document': 'parts',
      'x-bloom-edge-key': 'fake',
      'x-bloom-client-country': 'fake',
      'x-cloudflare-origin-key': 'fake',
    },
  });
  const [sent] = requests;
  assert.equal(response.status, 202);
  assert.equal(sent.url, 'https://api.mention.org/ap/users/test/inbox?v=1');
  assert.equal(sent.method, 'POST');
  assert.equal(sent.redirect, 'manual');
  assert.equal(sent.headers.get('signature'), 'placeholder');
  assert.ok(
    ![...sent.headers.keys()].some((name) => /^x-(bloom-|cloudflare-origin-key)/.test(name)),
  );
  assert.equal(await new Response(sent.body).text(), body);
});

test('edge cache stores only anonymous document fragments and keeps federation separate', async (t) => {
  const cache = cacheFixture(t);
  const { request, requests } = fixture(t, ({ headers }) => {
    if (/activity\+json|ld\+json/.test(headers.get('accept'))) {
      return Response.json(
        { type: 'Person' },
        { headers: { 'content-type': 'application/activity+json' } },
      );
    }
    return parts({ head: '<title>Reader</title>' }, 200, {
      'cache-control': 'public, s-maxage=300',
    });
  });
  const page = await request('/@reader');
  assert.equal(page.headers.get('x-bloom-edge-cache'), 'miss');
  assert.equal(page.headers.get('cache-control'), 'no-cache');
  const saved = cache.get('https://mention.org/@reader');
  assert.equal((await saved.clone().json()).parts.head, '<title>Reader</title>');
  assert.doesNotMatch(await saved.clone().text(), /id="root"/);
  assert.equal((await request('/@reader')).headers.get('x-bloom-edge-cache'), 'hit');
  assert.equal(requests.length, 1);
  for (const accept of ['application/ld+json', 'application/activity+json, */*']) {
    const person = await request('/@reader', { headers: { accept } });
    assert.deepEqual(await person.json(), { type: 'Person' });
  }
  for (const headers of [{ authorization: 'private' }, { cookie: 'private' }]) {
    const bypass = await request('/@reader', { headers });
    assert.equal(bypass.headers.get('x-bloom-edge-cache'), 'bypass');
  }
  assert.equal(requests.length, 5);
  assert.equal(cache.size, 1);
});

test('stale documents refresh in the background and survive a limited origin outage', async (t) => {
  const cache = cacheFixture(t);
  let version = 1;
  const { request, background } = fixture(t, () => {
    if (version === 3) throw new Error('origin offline');
    return parts({ head: `<title>Version ${version}</title>` }, 200, {
      'cache-control': 'public, s-maxage=10, stale-while-revalidate=30, stale-if-error=60',
    });
  });
  const age = (seconds) =>
    cache.get(`${origin}/`).headers.set('x-bloom-stored-at', String(Date.now() - seconds * 1000));
  await request('/');
  version = 2;
  age(15);
  const stale = await request('/');
  assert.equal(stale.headers.get('x-bloom-edge-cache'), 'stale');
  assert.match(await stale.text(), /Version 1/);
  await Promise.all(background);
  assert.match(await (await request('/')).text(), /Version 2/);
  version = 3;
  age(50);
  const fallback = await request('/');
  assert.equal(fallback.headers.get('x-bloom-edge-cache'), 'error');
  assert.match(await fallback.text(), /Version 2/);
  age(101);
  assert.equal((await request('/')).status, 503);
});

test('malformed, blocked or offline origins cannot turn failures into indexable pages', async (t) => {
  const cache = cacheFixture(t);
  const { request } = fixture(t, ({ url }) => {
    if (url.endsWith('/bad'))
      return new Response('bad json', { headers: { 'content-type': contentType } });
    if (url.endsWith('/private')) return parts({}, 404, { 'cache-control': 'no-store' });
    if (url.endsWith('/limit'))
      return new Response('blocked', {
        status: 429,
        headers: { 'content-type': 'text/html', 'retry-after': '45' },
      });
    throw new Error('offline');
  });
  for (const path of ['/bad', '/limit', '/offline']) {
    const res = await request(path);
    assert.equal(res.status, 503);
    assert.equal(res.headers.get('x-robots-tag'), 'noindex');
    assert.equal(res.headers.get('retry-after'), path === '/limit' ? '45' : '30');
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.match(await res.text(), /id="root"/);
  }
  assert.equal((await request('/private')).status, 404);
  assert.equal(cache.size, 0);
});

test('inline script hashes follow HTML parsing, including attributes and line endings', () => {
  const markup = [
    '<!-- <script>comment()</script> -->',
    '<script src=external.js>external()</script>',
    '<script type="application/ld+json">{}</script>',
    '<script type=application/json>{}</script>',
    '<SCRIPT data-src="a > b">first()\r\nsecond()</SCRIPT >',
    '<script>first()\nsecond()</script>',
  ].join('');
  assert.deepEqual(inlineHashes(markup), inlineHashes('<script>first()\nsecond()</script>'));
});

test('Trusted Types admits Metro chunks and inert structured data, and the boot guard reloads once', () => {
  const [source] = inlineScripts(shell);
  assert.ok(source);
  let policy;
  let onError;
  let reloads = 0;
  const data = new Map();
  const root = {
    appendChild(node) {
      this.firstChild = node;
    },
  };
  const window = {
    trustedTypes: {
      createPolicy(name, rules) {
        assert.equal(name, 'default');
        policy = rules;
      },
    },
    addEventListener(name, handler) {
      if (name === 'error') onError = handler;
    },
  };
  runInNewContext(source, {
    window,
    URL,
    location: {
      origin,
      protocol: 'https:',
      href: `${origin}/explore`,
      reload() {
        reloads++;
      },
    },
    sessionStorage: {
      getItem: (key) => data.get(key) ?? null,
      setItem: (key, value) => data.set(key, value),
    },
    document: { getElementById: () => root, createElement: () => ({ setAttribute() {} }) },
  });
  assert.equal(policy.createScriptURL(chunk), origin + chunk);
  assert.equal(policy.createScriptURL('/sw.js'), `${origin}/sw.js`);
  const worker = (path) => policy.createScriptURL(path, 'TrustedScriptURL', 'Worker constructor');
  assert.equal(worker('/allo-engine.js'), `${origin}/allo-engine.js`);
  for (const path of [
    '/allo-engine.js?version=1',
    '/allo-engine.js#id',
    '/allo-engine.js/other',
    'https://allo.you/allo-engine.js',
  ]) {
    assert.throws(() => worker(path));
  }
  assert.throws(() =>
    policy.createScriptURL('/allo-engine.js', 'TrustedScriptURL', 'HTMLScriptElement src'),
  );
  for (const url of [
    `https://other.invalid${chunk}`,
    'javascript:alert(0)',
    '/unexpected.js',
    '/sw.js?q=1',
  ]) {
    assert.throws(() => policy.createScriptURL(url));
  }
  assert.equal(policy.createHTML('{"@type":"Person"}'), '{"@type":"Person"}');
  assert.equal(policy.createHTML('<script></script>'), '<script></script>');
  assert.throws(() => policy.createHTML('<img src=x>'));
  const jsonLd = JSON.stringify({ '@context': 'https://schema.org', '@type': 'ProfilePage' });
  const textSink = 'HTMLScriptElement text';
  assert.equal(policy.createHTML(jsonLd), jsonLd);
  assert.equal(policy.createScript(jsonLd, 'TrustedScript', textSink), '');
  for (const input of [
    'alert(1)',
    '{}',
    '{"@context":"other"}',
    '{"@context":"https://schema.org","name":"<script>"}',
    `${jsonLd};alert(1)`,
  ]) {
    assert.throws(() => policy.createScript(input, 'TrustedScript', textSink));
  }
  assert.throws(() => policy.createScript(jsonLd, 'TrustedScript', 'eval'));
  assert.throws(() => policy.createScript(jsonLd, 'TrustedHTML', textSink));
  const error = { target: { tagName: 'SCRIPT', src: origin + chunk } };
  onError(error);
  onError(error);
  assert.equal(reloads, 1);
  assert.match(root.firstChild.textContent, /Reload the page/);
});

test('the previous artifact can add hashed assets only and cannot overwrite this release', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'mention-web-carry-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const previous = join(root, 'previous');
  const current = join(root, 'current');
  const font = `/assets/font.${'a'.repeat(32)}.woff2`;
  for (const dir of [previous, current]) {
    mkdirSync(dirname(dir + chunk), { recursive: true });
    mkdirSync(dirname(dir + font), { recursive: true });
    writeFileSync(dir + chunk, dir);
    writeFileSync(join(dir, 'index.html'), dir);
  }
  writeFileSync(previous + font, 'font');
  // The sounds a dependency's UI brings: refused, they fail the release after.
  const sounds = ['m4a', 'ogg'].map((type) => `/assets/paid.${'b'.repeat(32)}.${type}`);
  for (const sound of sounds) writeFileSync(previous + sound, 'sound');
  assert.equal(carryAssets(previous, current), 3);
  for (const sound of sounds) assert.equal(readFileSync(current + sound, 'utf8'), 'sound');
  assert.equal(readFileSync(current + chunk, 'utf8'), current);
  assert.equal(readFileSync(current + font, 'utf8'), 'font');
  assert.equal(readFileSync(join(current, 'index.html'), 'utf8'), current);
  writeFileSync(join(previous, '_expo/static/unsigned.js'), 'unexpected');
  assert.throws(() => carryAssets(previous, current), /Unexpected asset/);
});

test('static gate detects a broken entry, wrong API host, budget regression and Pages fallback', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'mention-web-export-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const put = (file, body) => {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), body);
  };
  const script = 'fetch("https://api.mention.org")';
  put(
    'index.html',
    shell.replace(
      '</head>',
      `<script src="${chunk}" defer></script><link data-bloom-theme-bootstrap data-first-paint-font data-route-layout></head>`,
    ),
  );
  put('_headers', readFileSync(new URL('../packages/frontend/public/_headers', import.meta.url)));
  put('manifest.json', '{"icons":[]}');
  for (const name of [
    'sw.js',
    'oxy-sw-register.js',
    'oxy-sw-base.js',
    'favicon.ico',
    'og-image.jpg',
    'watch-og.png',
  ])
    put(name, 'fixture');
  assert.throws(() => checkExport(root, {}), /Missing allo-engine/);
  const worker = '__wbg_alloengine_free';
  put('allo-engine.js', worker);
  assert.throws(() => checkExport(root, {}), /Missing script/);
  put(chunk, 'fetch("http://localhost:4110")');
  assert.throws(() => checkExport(root, {}), /Unexpected API host/);
  for (const wrong of [
    'https://api.mention.org.example',
    'https://other.test/?u=https://api.mention.org',
  ]) {
    put(chunk, `fetch("${wrong}")`);
    assert.throws(() => checkExport(root, {}), /Missing production Mention API/);
  }
  put(chunk, script + worker);
  assert.throws(() => checkExport(root, {}), /dedicated worker/);
  put(chunk, script);
  const html = readFileSync(join(root, 'index.html'), 'utf8');
  put('index.html', html.replace('</head>', '<script src="/allo-engine.js"></script></head>'));
  assert.throws(() => checkExport(root, {}), /startup script/);
  put('index.html', html);
  const release = checkExport(root, { initialJavascriptBytes: script.length });
  assert.equal(release.hashes.length, 1);
  assert.ok(release.assets.includes('/allo-engine.js'));
  assert.throws(() => checkExport(root, { initialJavascriptBytes: 1 }), /release budget/);
  put('_redirects', '/* /index.html 200');
  assert.throws(() => checkExport(root, {}), /Pages rewrites/);
});

test('the app QR delegates each device to the existing smart link without caching a redirect', async (t) => {
  cacheFixture(t);
  const play = 'https://play.google.com/store/apps/details?id=org.mention.app';
  const { request, requests } = fixture(
    t,
    ({ headers }) =>
      new Response(null, {
        status: 302,
        headers: {
          location: headers.get('user-agent')?.includes('Android') ? play : 'https://mention.org/',
          'cache-control': 'no-store',
          vary: 'User-Agent',
        },
      }),
  );
  for (const [agent, expected] of [
    ['Android', play],
    ['iOS', 'https://mention.org/'],
  ]) {
    const response = await request('/app', { headers: { 'user-agent': agent } });
    assert.equal(response.status, 302);
    assert.equal(response.headers.get('location'), expected);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.match(response.headers.get('vary'), /user-agent/i);
  }
  assert.equal(requests.length, 2);
});
