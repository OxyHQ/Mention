// The shell Worker serves a retired release's hashed file from R2 only when its
// own assets miss it (packages/frontend/worker/index.js, RETIRED_STATIC).
// Run: bun .github/scripts/test-shell-worker-retired-static.mjs

// Cloudflare's runtime has crypto.subtle.timingSafeEqual; Bun does not.
if (!crypto.subtle.timingSafeEqual) {
  crypto.subtle.timingSafeEqual = (a, b) =>
    a.byteLength === b.byteLength && a.every((byte, i) => byte === b[i]);
}

const { default: worker } = await import('../../packages/frontend/worker/index.js');

const KEY = 'k'.repeat(32);
let failures = 0;
const check = (ok, message) => {
  if (!ok) {
    failures += 1;
    console.error(`FAIL: ${message}`);
  }
};

const html = () =>
  new Response('<html>shell</html>', { headers: { 'content-type': 'text/html; charset=utf-8' } });
const assetsServing = (files) => ({
  async fetch(request) {
    const path = new URL(request.url).pathname;
    if (path in files)
      return new Response(files[path], { headers: { 'content-type': 'application/javascript' } });
    return html(); // not_found_handling = "single-page-application"
  },
});
const bucketHolding = (objects, reads) => ({
  async get(key) {
    reads.push(['get', key]);
    if (!(key in objects)) return null;
    return {
      body: objects[key],
      httpEtag: '"etag-1"',
      writeHttpMetadata: (headers) =>
        headers.set('content-type', 'application/javascript; charset=utf-8'),
    };
  },
  async head(key) {
    reads.push(['head', key]);
    return key in objects
      ? {
          httpEtag: '"etag-1"',
          writeHttpMetadata: (headers) =>
            headers.set('content-type', 'application/javascript; charset=utf-8'),
        }
      : null;
  },
});
const get = (path, method = 'GET', key = KEY) =>
  new Request(`https://shell.mention.earth${path}`, {
    method,
    headers: key ? { 'x-mention-shell-key': key } : {},
  });

const reads = [];
const env = {
  SHELL_ACCESS_KEY: KEY,
  ASSETS: assetsServing({ '/_expo/static/js/web/entry-new.js': 'new' }),
  RETIRED_STATIC: bucketHolding(
    {
      '_expo/static/js/web/entry-old.js': 'old',
      '_expo/static/js/web/[name]-old.js': 'route',
      'assets/fonts/Inter.eeee.woff2': 'font',
    },
    reads,
  ),
};

// A file this version has: served from the assets, the bucket never read.
let response = await worker.fetch(get('/_expo/static/js/web/entry-new.js'), env);
check(
  response.status === 200 && (await response.text()) === 'new',
  'a current file comes from the assets',
);
check(reads.length === 0, 'a current file must not read the bucket');

// A retired release's chunk: the assets miss (SPA fallback), the bucket has it.
response = await worker.fetch(get('/_expo/static/js/web/entry-old.js'), env);
check(response.status === 200, 'a retired chunk is served');
check((await response.text()) === 'old', 'a retired chunk has its own bytes');
check(
  response.headers.get('content-type')?.startsWith('application/javascript'),
  'a retired chunk keeps its type',
);
check(
  response.headers.get('cache-control') === 'public, max-age=31536000, immutable',
  'a retired chunk is immutable',
);
check(response.headers.get('etag') === '"etag-1"', 'a retired chunk carries its ETag');
check(
  reads.at(-1)?.[1] === '_expo/static/js/web/entry-old.js',
  'the key is the path without its leading slash',
);

response = await worker.fetch(get('/assets/fonts/Inter.eeee.woff2', 'HEAD'), env);
check(response.status === 200 && reads.at(-1)?.[0] === 'head', 'HEAD reads only the metadata');

// The asset server redirects `[name]` to `%5Bname%5D`; the object keeps the file's name.
response = await worker.fetch(get('/_expo/static/js/web/%5Bname%5D-old.js'), env);
check(
  response.status === 200 && (await response.text()) === 'route',
  'an encoded path finds the file by its name',
);
response = await worker.fetch(get('/_expo/static/js/web/%E0%A4%A.js'), env);
check(
  response.headers.get('content-type')?.startsWith('text/html'),
  'a path that does not decode is a plain miss',
);

// Not in the bucket either: the miss passes through unchanged (the backend turns it into a 404).
response = await worker.fetch(get('/_expo/static/js/web/gone.js'), env);
check(
  response.headers.get('content-type')?.startsWith('text/html'),
  'a file nobody has stays the plain miss',
);

// A route is not a hashed file: the SPA fallback is the answer, the bucket is never read.
const before = reads.length;
response = await worker.fetch(get('/feeds/new'), env);
check(
  response.headers.get('content-type')?.startsWith('text/html') && reads.length === before,
  'routes never read the bucket',
);

// The gate still comes first.
response = await worker.fetch(get('/_expo/static/js/web/entry-old.js', 'GET', null), env);
check(response.status === 403, 'no key, no file, retired or not');

// A bucket that fails is a plain miss, never a 500.
const broken = {
  ...env,
  RETIRED_STATIC: {
    get: async () => {
      throw new Error('r2 down');
    },
    head: async () => {
      throw new Error('r2 down');
    },
  },
};
response = await worker.fetch(get('/_expo/static/js/web/entry-old.js'), broken);
check(
  response.headers.get('content-type')?.startsWith('text/html'),
  'an R2 failure falls back to the miss',
);

// Without the binding (an older deploy, a preview): exactly as before.
const { RETIRED_STATIC: _unused, ...unbound } = env;
response = await worker.fetch(get('/_expo/static/js/web/entry-old.js'), unbound);
check(response.headers.get('content-type')?.startsWith('text/html'), 'no binding, no lookup');

if (failures > 0) process.exit(1);
console.log('shell worker retired static: all cases passed');
