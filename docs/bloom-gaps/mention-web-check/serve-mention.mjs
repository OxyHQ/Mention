// Static server with the single-page fallback and a same-origin forward of /__api/* to Mention's API
// (the API's CORS allows only https://mention.org): bun serve-mention.mjs <dir> <port>
import { existsSync, statSync } from 'node:fs';
import { join, extname } from 'node:path';
const [dir, port = '4320'] = process.argv.slice(2);
const types = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.ttf': 'font/ttf',
  '.woff2': 'font/woff2',
  '.webp': 'image/webp',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
};
Bun.serve({
  port: Number(port),
  async fetch(req) {
    const url = new URL(req.url);
    if (url.pathname.startsWith('/__api/')) {
      const headers = new Headers(req.headers);
      for (const h of ['host', 'origin', 'referer', 'accept-encoding']) headers.delete(h);
      const r = await fetch('https://api.mention.org' + url.pathname.slice(6) + url.search, {
        method: req.method,
        headers,
        body: ['GET', 'HEAD'].includes(req.method) ? undefined : await req.arrayBuffer(),
      });
      const out = new Headers(r.headers);
      for (const h of [
        'content-encoding',
        'content-length',
        'content-security-policy',
        'access-control-allow-origin',
        'access-control-allow-credentials',
      ])
        out.delete(h);
      return new Response(r.body, { status: r.status, headers: out });
    }
    const path = decodeURIComponent(url.pathname);
    let file = join(dir, path);
    if (!file.startsWith(dir) || !existsSync(file) || statSync(file).isDirectory())
      file = join(dir, 'index.html');
    return new Response(Bun.file(file), {
      headers: {
        'content-type': types[extname(file)] ?? 'application/octet-stream',
        'cache-control': 'no-store',
      },
    });
  },
});
console.log(`serving ${dir} on http://localhost:${port} (/__api -> https://api.mention.org)`);
