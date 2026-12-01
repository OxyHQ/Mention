// The parts of a DOM page's build that are pure functions of their input, so the unit tests
// (`__tests__/dom-pages.test.mjs`) hold them without a compiler or a browser.

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

/** A page name: what `MENTION_WEB_DOM_ROUTES` names and `/_dom/<name>/` holds. */
const NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
/** `Module/View`, as `bloom build web --renderer dom --view` takes it. */
const VIEW = /^[A-Z][A-Za-z0-9]*\/[A-Z][A-Za-z0-9]*$/;

/**
 * `pages.json`, checked: `pages` are served in production when switched on; `fixtures` are
 * built only by the gate and never routed. A page's `layout` (`Module/Shell`) is the app shell
 * it draws inside (`bloom build … --layout`), as the React route draws inside `AppShell`; a
 * page without one fills the document. A page's `knownDifferences` are the behaviours
 * it accepts as different from its React route, each said in a sentence and printed with
 * every gate run (the account buttons, for one: on React they open the Oxy dialog in
 * place; a DOM page links to `/signin` and `/signup`, Mention #2291).
 */
export function readPages(file) {
  const manifest = JSON.parse(readFileSync(file, 'utf8'));
  const failures = [];
  const seen = new Set();
  const check = (entry, where) => {
    if (!NAME.test(entry?.name ?? ''))
      failures.push(`${where}: name ${JSON.stringify(entry?.name)}`);
    if (!VIEW.test(entry?.view ?? ''))
      failures.push(`${where}: view ${JSON.stringify(entry?.view)}`);
    if (
      typeof entry?.path !== 'string' ||
      !entry.path.startsWith('/') ||
      (entry.path.length > 1 && entry.path.endsWith('/'))
    )
      failures.push(`${where}: path ${JSON.stringify(entry?.path)}`);
    if (seen.has(entry?.name)) failures.push(`${where}: ${entry.name} is named twice`);
    if (entry?.layout !== undefined && !VIEW.test(entry.layout))
      failures.push(`${where}: layout ${JSON.stringify(entry.layout)}`);
    const differences = entry?.knownDifferences ?? [];
    if (
      !Array.isArray(differences) ||
      differences.some((d) => typeof d !== 'string' || d.length === 0)
    )
      failures.push(`${where}: knownDifferences must be sentences`);
    seen.add(entry?.name);
  };
  const pages = Array.isArray(manifest.pages) ? manifest.pages : [];
  const fixtures = Array.isArray(manifest.fixtures) ? manifest.fixtures : [];
  for (const [index, entry] of pages.entries()) check(entry, `pages[${index}]`);
  for (const [index, entry] of fixtures.entries()) check(entry, `fixtures[${index}]`);
  if (failures.length) throw new Error(`pages.json: ${failures.join('; ')}`);
  return { pages, fixtures };
}

/** `<name>-<first 10 hex of sha256>.<ext>`: a name the apex proxy caches as immutable. */
export function hashedName(name, bytes) {
  const dot = name.lastIndexOf('.');
  const hash = createHash('sha256').update(bytes).digest('hex').slice(0, 10);
  return `${name.slice(0, dot)}-${hash}${name.slice(dot)}`;
}

/** Whether a tag's attribute text names `attribute="value"` (any quote, any case of the name). */
function hasAttribute(tag, attribute, value) {
  const pattern = new RegExp(`\\b${attribute}\\s*=\\s*["']?${value}["'\\s>/]`, 'i');
  return pattern.test(tag);
}

/**
 * The app shell's `index.html` with React's boot taken out: every external script, every
 * preload of a script (`web-layout-preload.mjs`, a `modulepreload`), and react-native-web's
 * reset (`#expo-reset`). The rest stays as the shell has it, inline scripts included, so the
 * head is the shell's and the CSP hashes the backend authorizes (`shellInlineScriptHashes`)
 * still cover every inline script.
 */
export function withoutReactBoot(shell) {
  // Each tag to leave out is found once in the shell as written and cut by its offsets, so
  // nothing is rewritten in place: the result holds only text that was in the shell around
  // the cuts, and every cut is a whole tag the shell had.
  const cuts = [];
  for (const match of shell.matchAll(/[ \t]*<script\b[^>]*\bsrc\s*=[^>]*>\s*<\/script>\n?/gi)) {
    cuts.push([match.index, match.index + match[0].length]);
  }
  for (const match of shell.matchAll(/[ \t]*<link\b[^>]*>\n?/gi)) {
    const tag = match[0];
    if (
      hasAttribute(tag, 'rel', 'modulepreload') ||
      (hasAttribute(tag, 'rel', 'preload') && hasAttribute(tag, 'as', 'script'))
    ) {
      cuts.push([match.index, match.index + tag.length]);
    }
  }
  const reset =
    /[ \t]*<style\b[^>]*\bid\s*=\s*["']?expo-reset["']?[^>]*>[\s\S]*?<\/style>\n?/i.exec(shell);
  if (reset) cuts.push([reset.index, reset.index + reset[0].length]);
  cuts.sort((a, b) => a[0] - b[0]);
  let html = '';
  let at = 0;
  for (const [start, end] of cuts) {
    if (start < at) continue;
    html += shell.slice(at, start);
    at = end;
  }
  return html + shell.slice(at);
}

/**
 * The DOM page's document: the shell without React's boot, with the page's stylesheet and
 * module at the end of the head, and the root the runtime mounts into filling the page.
 */
export function domDocument(shell, { stylesheet, script }) {
  const base = withoutReactBoot(shell);
  if (!/<\/head>/i.test(base)) throw new Error('the shell has no </head>');
  if (!/<div id="root"><\/div>/.test(base))
    throw new Error('the shell has no empty <div id="root">');
  const head =
    `<link rel="stylesheet" href="${stylesheet}">` +
    `<script type="module" src="${script}"></script>`;
  return base
    .replace(/<\/head>/i, `${head}</head>`)
    .replace('<div id="root"></div>', '<div id="root" style="height:100%"></div>');
}

/**
 * What a reader, a crawler or an unfurler takes from a document's head: its language, title,
 * `<meta>` tags and `<link>`s other than stylesheets and script preloads. The DOM page's must
 * equal the shell's.
 */
export function headSignature(html) {
  const head = html.match(/<head\b[^>]*>([\s\S]*?)<\/head>/i)?.[1] ?? '';
  const lang = html.match(/<html\b[^>]*\blang\s*=\s*["']([^"']*)["']/i)?.[1] ?? '';
  const title = head.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i)?.[1]?.trim() ?? '';
  const normalize = (tag) =>
    tag
      .replace(/\s+/g, ' ')
      .replace(/\s*\/?>$/, '>')
      .trim();
  const metas = [...head.matchAll(/<meta\b[^>]*>/gi)].map((m) => normalize(m[0]));
  const links = [...head.matchAll(/<link\b[^>]*>/gi)]
    .map((m) => m[0])
    .filter(
      (tag) =>
        !hasAttribute(tag, 'rel', 'stylesheet') &&
        !hasAttribute(tag, 'rel', 'modulepreload') &&
        !(hasAttribute(tag, 'rel', 'preload') && hasAttribute(tag, 'as', 'script')),
    )
    .map(normalize);
  return { lang, title, metas: metas.sort(), links: links.sort() };
}

/** The modules a development bundle holds, read from the `// path` line bun writes above each. */
export function bundledModules(developmentBundle) {
  return [
    ...new Set(
      [...developmentBundle.matchAll(/^\/\/ (\S+\.(?:[cm]?[jt]sx?))$/gm)].map((m) => m[1]),
    ),
  ].sort();
}

/** React, React DOM, React Native (web) and their scheduler: none may be in a DOM page. */
const REACT = /(?:^|\/)node_modules\/(?:react|react-dom|react-native|react-native-web|scheduler)\//;

export function reactModules(modules) {
  return modules.filter((path) => REACT.test(path));
}
