import ASSET_LINKS from './assetlinks.json';

/**
 * What the Worker adds to the static files of the Bloom web app (`bloom build web --renderer dom`):
 * cache headers, `noindex` while the app is on a `beta.` host, an address that stays as typed, and the App Links document.
 * Everything else, including the single-page fallback, is the asset binding's (`wrangler.toml`).
 */

/**
 * Bloom writes the chunks of a build under a hash of their content (`/chunk-<hash>.js`) and the
 * entry files (`index.html`, `entry.js`, `bloom.css`) under fixed names. A hashed name never holds
 * other bytes, so a browser keeps it; the fixed ones keep the asset server's revalidate default.
 */
const HASHED = /^\/chunk-[a-z0-9]+\.js$/;
const IMMUTABLE = 'public, max-age=31536000, immutable';

/**
 * A route written `/@pepe` (a person's profile) is a route of the app, not a file. The asset server
 * canonicalises that path and answers a 307 to `/%40pepe`, which would leave `%40` in the address
 * bar and in every link copied from it. The app's shell is answered under the request's own URL
 * instead; the router reads the path as it was typed (Gemies' own Worker does the same for its `/@pepe`).
 */
const APP_ROUTE_WITH_RESERVED_CHARACTER = /^\/@/;

/**
 * Android App Links: the app (`org.mention.app`, `bloom.json`'s `links`) opens this host's https links only once Android
 * reads this document here, at exactly this path, as JSON and with no redirect. It names the Oxy ecosystem release key, the
 * same fingerprint the backend's `/.well-known/assetlinks.json` names for mention.org (`appAssociation.routes.ts` on main).
 * Answered before the assets, whose single-page fallback would answer the shell (200, HTML), which Android refuses.
 */
const ASSET_LINKS_PATH = '/.well-known/assetlinks.json';

function assetLinks(request) {
  return new Response(request.method === 'HEAD' ? null : JSON.stringify(ASSET_LINKS), {
    headers: { 'content-type': 'application/json', 'cache-control': 'public, max-age=3600' },
  });
}

async function appShell(request, env, url) {
  const shell = await env.ASSETS.fetch(new Request(new URL('/', url), request));
  return new Response(shell.body, shell);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const isDocumentRequest = request.method === 'GET' || request.method === 'HEAD';
    if (isDocumentRequest && url.pathname === ASSET_LINKS_PATH) return assetLinks(request);
    const response =
      isDocumentRequest && APP_ROUTE_WITH_RESERVED_CHARACTER.test(url.pathname)
        ? await appShell(request, env, url)
        : await env.ASSETS.fetch(request);
    const served = new Response(response.body, response);
    // The single-page fallback answers a miss with the shell (200, HTML); under a hashed name that
    // is a chunk this release does not have (an old tab asking for the last release's), and a year
    // of cache must never pin HTML to that name.
    const isHtml = (response.headers.get('content-type') ?? '').startsWith('text/html');
    if (HASHED.test(url.pathname)) {
      if (isHtml) {
        return new Response('Not found', {
          status: 404,
          headers: { 'cache-control': 'no-store', 'content-type': 'text/plain' },
        });
      }
      if (response.status === 200 || response.status === 304) {
        served.headers.set('Cache-Control', IMMUTABLE);
      }
    }
    // The beta is for people who were given the address: not for search results. Derived from the
    // host so that moving the app to the apex needs no second edit.
    if (url.hostname.startsWith('beta.')) {
      served.headers.set('X-Robots-Tag', 'noindex, nofollow');
    }
    return served;
  },
};
