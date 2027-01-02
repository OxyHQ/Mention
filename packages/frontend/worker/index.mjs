import { legacyFeedLocation } from '../lib/legacyFeedLocation.ts';
import { documentFor, forward, unavailable } from './origin.mjs';

// Keep installed PWAs and share links working across the switch of renderers.
const ALIASES = new Map([
  ['/manifest.webmanifest', '/manifest.json'],
  ['/apple-touch-icon.png', '/icons/mention-192.png'],
  ['/icons/icon-32.png', '/icons/mention-192.png'],
  ['/icons/icon-192.png', '/icons/mention-192.png'],
  ['/icons/icon-512.png', '/icons/mention-512.png'],
]);

function securityPolicy(hashes) {
  // Only scripts in the exported HTML get hashes. Never grant script
  // execution to data a profile or a post contributes to the document.
  return [
    "default-src 'self'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    "object-src 'none'",
    `script-src 'self' 'wasm-unsafe-eval' ${hashes.join(' ')}`,
    "script-src-attr 'none'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: https: blob:",
    "font-src 'self' data:",
    "media-src 'self' https: data: blob:",
    "connect-src 'self' https: wss: blob:",
    "frame-src 'self' https:",
    "worker-src 'self' blob:",
    "require-trusted-types-for 'script'",
    'trusted-types default',
    'upgrade-insecure-requests',
  ].join('; ');
}

function merge(shell, parts) {
  let html = shell;
  if (parts.lang && /^[\w-]{1,35}$/.test(parts.lang)) {
    html = html.replace(/(<html\b[^>]*\blang=)"[^"]*"/i, (_, prefix) => `${prefix}"${parts.lang}"`);
  }
  if (parts.interfaceLang && /^[\w-]{1,35}$/.test(parts.interfaceLang)) {
    html = html.replace(/<html\b/i, () => `<html data-bloom-ui-lang="${parts.interfaceLang}"`);
  }
  // The API already marks server-owned tags data-mention-seo and provides
  // the CSS that hides #mention-prerender in browsers running JavaScript.
  if (parts.body || parts.noscript) {
    const fallback = parts.noscript ? `<noscript>${parts.noscript}</noscript>` : '';
    html = html.replace(/<noscript>[\s\S]*?<\/noscript>/i, () => fallback);
  }
  if (parts.body) {
    html = html.replace(/<body\b[^>]*>/i, (tag) => tag + parts.body);
  }
  if (parts.head) {
    if (/<title\b/i.test(parts.head)) html = html.replace(/<title\b[^>]*>[\s\S]*?<\/title>/i, '');
    html = html.replace(/<\/head>/i, () => `${parts.head}</head>`);
  }
  return html;
}

function page(shell, doc, routed, policy) {
  const headers = new Headers({
    'content-type': 'text/html; charset=utf-8',
    'content-security-policy': policy,
    'cache-control': 'no-store',
    vary: 'Accept-Encoding, Accept',
  });
  if (doc.failed) {
    headers.set('x-robots-tag', 'noindex');
    headers.set('retry-after', doc.retry ?? '30');
    return new Response(shell, { status: 503, headers });
  }
  const status = doc.parts.document === 'page' ? doc.status : routed ? 200 : 404;
  headers.set(
    'cache-control',
    /private|no-store/i.test(doc.headers['cache-control']) ? 'no-store' : 'no-cache',
  );
  headers.set('x-bloom-edge-cache', doc.cache ?? 'bypass');
  for (const name of ['retry-after', 'x-robots-tag']) {
    if (doc.headers[name]) headers.set(name, doc.headers[name]);
  }
  if (status >= 400 && !headers.has('x-robots-tag')) headers.set('x-robots-tag', 'noindex');
  for (const name of doc.vary ?? []) {
    if (!/^(accept|accept-encoding)$/i.test(name)) headers.append('vary', name);
  }
  return new Response(merge(shell, doc.parts), { status, headers });
}

function staticAsset(request, env, url) {
  const alias = ALIASES.get(url.pathname);
  return env.ASSETS.fetch(alias ? new Request(new URL(alias, url), request) : request);
}

function moved(location) {
  return new Response(null, {
    status: 301,
    headers: { location, 'cache-control': 'public, max-age=3600' },
  });
}

// Expo splits the public video section into three tabs and exposes the author
// list on a fourth. Reuse the origin's noindex profile documents for those tabs,
// preserving missing profiles, language and privacy without an HTTP redirect.
function profileDocumentUrl(request, url) {
  const match = /^\/(?:@|%40)([^/]+)\/(watch|clips|playlists|writers)\/?$/.exec(url.pathname);
  if (!match) return url;
  const accept = request.headers.get('accept')?.toLowerCase();
  if (
    accept &&
    (/(?:activity|ld)\+json/.test(accept) ||
      (!accept.includes('text/html') && !accept.includes('*/*')))
  )
    return url;
  const document = new URL(url);
  document.pathname = `/@${match[1]}/${match[2] === 'writers' ? 'about' : 'videos'}`;
  return document;
}

// The web build bundles its route table, shell and CSP hashes into the same
// Worker version as the hashed files. An ETag on an asset is never a page ETag.
export function createWorker({ shell, routes, assets, hashes }) {
  const policy = securityPolicy(hashes);
  const route = new RegExp(`^(?:${routes.join('|')})/?$`);
  const files = new Set(assets);

  async function respond(request, env, ctx, url) {
    if (!['GET', 'HEAD'].includes(request.method)) return forward(request, env, url);
    const path = url.pathname;
    if (path === '/index.html') return moved(`/${url.search}`);
    const feed = legacyFeedLocation(path);
    if (feed) return moved(feed);
    const chat = /^\/messages(?:\/([^/]+))?\/?$/.exec(path);
    if (chat) return moved(`/chat${chat[1] ? `/${chat[1]}` : ''}${url.search}`);

    const expo = /^\/(?:_expo|assets|icons)(?:\/|$)/.test(path);
    if (
      expo ||
      path === '/allo-engine.js' ||
      files.has(path) ||
      ALIASES.has(path) ||
      /^\/(?:chunk-[a-z0-9]+\.js|entry\.js|bloom\.css|route-chunks\.[a-z0-9]+\.json)$/i.test(path)
    ) {
      const file = await staticAsset(request, env, url);
      if (file.status === 404 || file.headers.get('content-type')?.startsWith('text/html')) {
        return new Response('Not found', { status: 404, headers: { 'cache-control': 'no-store' } });
      }
      return file;
    }

    const hasScreen = route.test(path);
    const target = hasScreen ? profileDocumentUrl(request, url) : url;
    const doc = await documentFor(request, env, ctx, target);
    if (doc instanceof Response) return doc;
    if (
      doc.failed &&
      /^\/(?:ap|\.well-known|media|nodeinfo|oembed|xrpc|embed)(?:\/|$)/.test(path)
    ) {
      return unavailable();
    }
    // Expo's Clips catch-all handles one post and an optional media index.
    // A public document still owns its own status and canonical URL in page().
    const clip = /^\/clips\/[^/]+\/(\d+)\/?$/.exec(path);
    const validClip =
      !path.startsWith('/clips/') ||
      /^\/clips\/(?:[^/]+\/?)?$/.test(path) ||
      (clip !== null && Number.isSafeInteger(Number(clip[1])));
    const routed =
      hasScreen && validClip && !/^\/(?:channels|notifications|c)(?:\/.*)?$/.test(path);
    return page(shell, doc, routed, policy);
  }

  return {
    async fetch(request, env, ctx) {
      const url = new URL(request.url);
      const response = await respond(request, env, ctx, url);
      const headers = new Headers(response.headers);
      headers.set('x-content-type-options', 'nosniff');
      if (url.pathname === '/allo-engine.js') {
        headers.set('cache-control', 'no-store');
        headers.set('cross-origin-resource-policy', 'same-origin');
      }
      headers.set('referrer-policy', 'strict-origin-when-cross-origin');
      headers.set('strict-transport-security', 'max-age=31536000; includeSubDomains; preload');
      // /embed is an existing standalone video player with its own stricter,
      // script-free CSP. Only that document may be framed.
      const player =
        /^\/embed\/[^/]+\/?$/.test(url.pathname) &&
        headers.get('content-security-policy')?.includes('frame-ancestors *');
      if (!player) headers.set('x-frame-options', 'DENY');
      if (request.method === 'HEAD') await response.body?.cancel();
      return new Response(request.method === 'HEAD' ? null : response.body, {
        status: response.status,
        headers,
      });
    },
  };
}
