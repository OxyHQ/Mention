// A CORS front for Mention's API for pages on localhost (the API allows only https://mention.org): bun cors-proxy-mention.mjs [port]
const port = Number(process.argv[2] ?? 4322);
const cors = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': '*',
  'access-control-allow-methods': 'GET,POST,PUT,PATCH,DELETE,OPTIONS',
  'access-control-max-age': '600',
};
Bun.serve({
  port,
  async fetch(req) {
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    const url = new URL(req.url);
    const headers = new Headers(req.headers);
    for (const h of ['host', 'origin', 'referer', 'accept-encoding']) headers.delete(h);
    const r = await fetch('https://api.mention.org' + url.pathname + url.search, {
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
    for (const [k, v] of Object.entries(cors)) out.set(k, v);
    return new Response(r.body, { status: r.status, headers: out });
  },
});
console.log(`CORS front for https://api.mention.org on http://localhost:${port}`);
