#!/usr/bin/env node

/**
 * Reloads a page whose own boot chunks failed, from the document itself.
 *
 *   node scripts/web-chunk-guard.mjs dist          # write it into dist/index.html
 *   node scripts/web-chunk-guard.mjs dist --check  # verify it, change nothing
 *
 * WHY: `lib/chunkReload.web.ts` reloads onto the fresh bundle when a lazy chunk
 * fails, but it is registered by `app/_layout.tsx`, which is itself a lazy chunk.
 * When the chunks the document names are the ones that fail (the shared
 * `__common` chunk, the root `_layout`), that recovery never loads and the page
 * stays blank. Measured on 2026-12-02 at 14:05:37Z, 11 s after #2325's Worker
 * version went live: `/feeds/new` got the new document while its chunk requests
 * still reached the previous version, and `__common-71b678…` and
 * `_layout-1fb18a…` came back 404 (`AsyncRequireError`, blank page).
 *
 * WHAT: a ~1 KB synchronous `<script data-mention-chunk-guard>` at the top of
 * `<head>`, before any chunk. On a failed `/_expo/static/` script, or an
 * uncaught chunk failure (the same signatures `isChunkLoadError` reads), it
 * reloads once after a short pause, sharing `chunkReload.web.ts`'s
 * sessionStorage stamp and cooldown, so the two can never reload in a loop
 * between them. Once the app registers its own recovery it sets
 * `window.__mentionChunkRecovery` and this guard stands down: from then on a
 * failed lazy chunk is the app's to handle (a caller may retry it, #1693).
 *
 * CSP: the page's `script-src` has no `'unsafe-inline'`. The backend authorizes
 * this script by its SHA-256, read from the document (`webShellDocument.ts`,
 * `inlineScriptHashes`), as it does the theme prepaint.
 */

import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const MARKER = 'data-mention-chunk-guard';

/** Mirrors `lib/chunkReload.web.ts` (`RELOAD_STAMP_KEY`, `RELOAD_COOLDOWN_MS`; checked by its self-test). */
export const RELOAD_STAMP_KEY = 'mention:chunkReloadAt';
export const RELOAD_COOLDOWN_MS = 10000;
/** A pause before reloading, so a Worker version still rolling out has settled. */
export const RELOAD_DELAY_MS = 1500;

export const CHUNK_GUARD_SCRIPT = `(function(w){var K=${JSON.stringify(RELOAD_STAMP_KEY)},C=${RELOAD_COOLDOWN_MS},D=${RELOAD_DELAY_MS},p=false;\
function chunk(e){if(!e)return false;var n=typeof e.name==="string"?e.name:"",m=typeof e.message==="string"?e.message:typeof e==="string"?e:"";\
return n==="AsyncRequireError"||n==="ChunkLoadError"||/Loading module .* failed|Loading chunk \\S+ failed|error loading dynamically imported module|Failed to fetch dynamically imported module|Requiring unknown module/i.test(m)}\
function go(){if(p||w.__mentionChunkRecovery)return;var t=Date.now();try{var s=w.sessionStorage,l=Number(s.getItem(K))||0;if(l&&t-l<C)return;s.setItem(K,String(t))}catch(_){return}\
p=true;w.setTimeout(function(){w.location.reload()},D)}\
w.addEventListener("error",function(e){var x=e&&e.target;if(x&&x.tagName==="SCRIPT"&&/\\/_expo\\/static\\//.test(x.src||""))go();else if(e&&chunk(e.error))go()},true);\
w.addEventListener("unhandledrejection",function(e){if(e&&chunk(e.reason))go()})})(window);`;

/**
 * Insert (or replace) the guard before every chunk: right after the theme
 * prepaint (`web-theme-prepaint.mjs`, which owns the spot after `<meta charset>`)
 * when the document has one, else right after `<meta charset>`. Either step may
 * run first and both `--check`s still hold.
 */
export function withChunkGuard(html) {
  if (CHUNK_GUARD_SCRIPT.includes('</script')) {
    throw new Error('chunk guard: the script would close its own element');
  }
  const cleaned = html.replace(new RegExp(`<script ${MARKER}>[\\s\\S]*?</script>`), '');
  const guard = `<script ${MARKER}>${CHUNK_GUARD_SCRIPT}</script>`;
  const prepaint =
    /<style data-bloom-theme-bootstrap>[\s\S]*?<\/style><script data-bloom-theme-bootstrap>[\s\S]*?<\/script>/;
  if (prepaint.test(cleaned)) return cleaned.replace(prepaint, (block) => `${block}${guard}`);
  const charset = /<meta charset="utf-8"\s*\/?>/i;
  if (!charset.test(cleaned)) throw new Error('chunk guard: no <meta charset> in index.html');
  return cleaned.replace(charset, (tag) => `${tag}${guard}`);
}

async function main() {
  const [dir, flag] = process.argv.slice(2);
  if (!dir) throw new Error('usage: web-chunk-guard.mjs <dist> [--check]');
  const file = resolve(dir, 'index.html');
  const html = await readFile(file, 'utf8');
  const next = withChunkGuard(html);
  if (flag === '--check') {
    if (next !== html) {
      console.error(`${file}: chunk guard is missing or stale`);
      process.exit(1);
    }
    console.log(`${file}: chunk guard present`);
    return;
  }
  await writeFile(file, next);
  console.log(`${file}: chunk guard written (${next.length - html.length} bytes added)`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
