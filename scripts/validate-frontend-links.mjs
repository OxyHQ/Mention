#!/usr/bin/env bun

/**
 * Every in-app link of the Bloom app (`packages/frontend`) leads to a screen.
 *
 * A link that names an address no file of `app/` routes to opens the not-found
 * page: the Bloom app once linked to `/memberships`, `/lists/<id>` and the like
 * before those screens existed. This reads the file routes (`app/`, Expo's
 * layout: `(group)` folders add no segment, `index` is the folder itself, `[x]`
 * is one segment, `[[x]]` an optional one, `@[username]` a handle) and checks
 * every address literal in a navigation call against them: `push(href:`,
 * `replace(href:`, `Redirect(to:`, `href:`, `onPlace(`, `onLink(`, `open(`,
 * `.place(path:`, `seeMorePath:`, `WireSource(…path:`, and a `return "/…"` of a
 * function that answers an address. An interpolation `\(…)` stands for one or
 * more segments; a query or fragment is dropped.
 *
 * Request builders (`path:` of an API request, `client.get("/…")`) are not
 * links and are not read. Comments are stripped first.
 * `test-validate-frontend-links.mjs` mutation-tests it.
 */

import { readdir, readFile } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stripComments } from './lib/bloom-source.mjs';

const repositoryRoot = process.env.FRONTEND_LINKS_ROOT
  ? resolve(process.env.FRONTEND_LINKS_ROOT)
  : resolve(dirname(fileURLToPath(import.meta.url)), '..');
const FRONTEND = 'packages/frontend';
const SKIP_DIRS = new Set(['node_modules', 'build', 'dist', 'public', 'assets', 'locales']);
const MINIMUM_ROUTES = 40;
const MINIMUM_LINKS = 30;

/** Navigation calls whose string argument is an address of the app. */
const LINK_CONTEXT =
  /(?:\bpush\(href:|\breplace\(href:|\bRedirect\(to:|(?<![A-Za-z])href:|\bonPlace\(|\bonLink\(|(?<![A-Za-z.])open\(|\.place\(path:|\bseeMorePath:|\bWireSource\([^)]*path:|^\s*return)\s*$/;

async function walk(dir) {
  const found = [];
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return found;
  }
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name) && !entry.name.startsWith('.'))
        found.push(...(await walk(full)));
    } else if (entry.name.endsWith('.bloom') && !entry.name.endsWith('.test.bloom')) {
      found.push(full);
    }
  }
  return found;
}

/**
 * A file of `app/` as the segments of the addresses it routes, or none for a layout: each a `{ kind, text }` of
 * `static` (the text itself), `param` (any one segment), `optional` (any one segment, or none) or `handle` (`@…`).
 */
export function routePattern(appRelative) {
  const parts = appRelative.replace(/(?:\.web|\.native)?\.bloom$/, '').split('/');
  const last = parts[parts.length - 1];
  if (last.startsWith('_') || last.startsWith('+')) return null;
  const segments = [];
  for (const part of parts) {
    if (/^\(.*\)$/.test(part) || part === 'index') continue;
    if (/^\[\[.+\]\]$/.test(part)) segments.push({ kind: 'optional' });
    else if (/^\[.+\]$/.test(part)) segments.push({ kind: 'param' });
    else if (/^@\[.+\]$/.test(part)) segments.push({ kind: 'handle' });
    else segments.push({ kind: 'static', text: part });
  }
  return segments;
}

/** Every string literal of `source` that starts with `/`, with the text before it on its line. */
function addressLiterals(source) {
  const found = [];
  const lines = source.split('\n');
  lines.forEach((line, index) => {
    for (const match of line.matchAll(/"(\/(?:[^"\\]|\\\((?:[^()]|\([^()]*\))*\)|\\.)*)"/g)) {
      found.push({ line: index + 1, before: line.slice(0, match.index), text: match[1] });
    }
  });
  return found;
}

const INTERPOLATION = /\\\((?:[^()]|\([^()]*\))*\)/g;

/** One segment of a link against one of a route: an interpolation stands for whatever the segment is. */
function segmentMatches(segment, route) {
  if (route.kind === 'param' || route.kind === 'optional') return segment.length > 0;
  const wild = segment.split(INTERPOLATION);
  if (wild.length === 1) {
    return route.kind === 'handle'
      ? segment.startsWith('@') && segment.length > 1
      : segment === route.text;
  }
  const pattern = new RegExp(
    `^${wild.map((piece) => piece.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`,
  );
  return route.kind === 'handle'
    ? pattern.test('@x') || segment.startsWith('@')
    : pattern.test(route.text);
}

/** Whether the link's segments reach the route's; a segment that is one whole interpolation may also stand for several. */
function matchSegments(link, li, route, ri) {
  if (li === link.length) return route.slice(ri).every((segment) => segment.kind === 'optional');
  if (ri === route.length) return false;
  const here = route[ri];
  if (here.kind === 'optional' && matchSegments(link, li, route, ri + 1)) return true;
  if (!segmentMatches(link[li], here)) return false;
  if (matchSegments(link, li + 1, route, ri + 1)) return true;
  const whole = link[li].replace(INTERPOLATION, '') === '';
  return whole && matchSegments(link, li, route, ri + 1);
}

/** Whether an address literal reaches one of the routes (a query or fragment dropped). */
export function resolves(text, routes) {
  const bare = text.replace(/[?#].*$/, '');
  const link = bare.split('/').filter((segment) => segment.length > 0);
  return routes.some((route) => matchSegments(link, 0, route, 0));
}

const appDir = join(repositoryRoot, FRONTEND, 'app');
const routes = [];
for (const file of await walk(appDir)) {
  const pattern = routePattern(relative(appDir, file).split('\\').join('/'));
  if (pattern) routes.push(pattern);
}

const problems = [];
let links = 0;
for (const file of await walk(join(repositoryRoot, FRONTEND))) {
  const path = relative(repositoryRoot, file).split('\\').join('/');
  const source = stripComments(await readFile(file, 'utf8'));
  for (const literal of addressLiterals(source)) {
    if (!LINK_CONTEXT.test(literal.before)) continue;
    links += 1;
    if (!resolves(literal.text, routes)) {
      problems.push(
        `${path}:${literal.line}: "${literal.text}" leads to no file route of ${FRONTEND}/app`,
      );
    }
  }
}

if (routes.length < MINIMUM_ROUTES) {
  problems.push(
    `[vacuity] only ${routes.length} file routes (expected at least ${MINIMUM_ROUTES})`,
  );
}
if (links < MINIMUM_LINKS) {
  problems.push(`[vacuity] only ${links} links read (expected at least ${MINIMUM_LINKS})`);
}
if (problems.length > 0) {
  console.error(`validate-frontend-links: ${problems.length} problem(s)`);
  for (const problem of problems) console.error(`  ${problem}`);
  process.exit(1);
}
console.log(
  `validate-frontend-links: ${links} links, every one reaches one of ${routes.length} file routes`,
);
