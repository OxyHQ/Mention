// Enumerates the ORIGINAL Mention app (Expo Router: `app/**`, `components/**`, `package.json`,
// `app.config.js`, `locales/`) and the NEW one written in Bloom (a `bloom.json` package laid out by its folders,
// Bloom ADR 0012: the routes `app/`, the modules `components/`, `lib/` and `state/`, the strings `locales/`; the
// `Route` enum and `RouteScreen` bloom generates from `app/`, the stubs) from the files of `packages/frontend`. Pure functions over the file tree: no network, no
// install, no absolute path (everything is relative to the frontend directory the caller names).
// The original lives on `main` only (`originalCheckout`); the new app is this checkout's.
// Used by `scripts/bloom-parity.mjs` (the matrix) and `scripts/bloom-parity-crawl.mjs` (the live check).

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * The original app's `packages/frontend`, read from git (`MENTION_ORIGINAL_REF`, default `main`): the Bloom
 * branch deleted it, and `main` keeps it as the reference. Extracted once into a temporary directory that is
 * removed when the process exits.
 */
export function originalCheckout(root, ref = process.env.MENTION_ORIGINAL_REF || 'main') {
  const archive = spawnSync('git', ['archive', '--format=tar', ref, 'packages/frontend'], {
    cwd: root,
    maxBuffer: 1 << 30,
  });
  if (archive.status !== 0) {
    throw new Error(`git archive ${ref} packages/frontend failed: ${archive.stderr}`);
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mention-original-'));
  process.on('exit', () => fs.rmSync(dir, { recursive: true, force: true }));
  const untar = spawnSync('tar', ['-x', '-C', dir], { input: archive.stdout });
  if (untar.status !== 0) throw new Error(`tar -x failed: ${untar.stderr}`);
  return path.join(dir, 'packages/frontend');
}

export function walk(dir, filter = () => true, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, filter, out);
    else if (filter(full)) out.push(full);
  }
  return out.sort();
}

export const read = (file) => fs.readFileSync(file, 'utf8');
export const loc = (file) => read(file).split('\n').length;
const rel = (root, file) => path.relative(root, file).split(path.sep).join('/');

const isTest = (f) =>
  /(^|\/)(__tests__|__fixtures__|test-support)\//.test(f) || /\.(test|spec)\.[a-z]+$/.test(f);
const isSource = (f) => /\.(tsx|ts|bloom|js|jsx)$/.test(f) && !/\.d\.(bloom\.)?ts$/.test(f);

// ---------------------------------------------------------------------------------------------
// ORIGINAL: Expo Router's file tree to URLs.
// ---------------------------------------------------------------------------------------------

/** A file of `app/` as the URL pattern Expo Router serves it at (web), or null for a non-route. */
export function fileToUrl(relativeToApp) {
  let p = relativeToApp.replace(/\.(tsx|bloom|ts|jsx|js)$/, '');
  let platform = 'all';
  const platformMatch = /\.(web|native|ios|android)$/.exec(p);
  if (platformMatch) {
    platform = platformMatch[1];
    p = p.slice(0, -platformMatch[0].length);
  }
  const segments = p.split('/');
  const last = segments[segments.length - 1];
  if (last === '_layout' || last.startsWith('+html') || last === '+native-intent') return null;
  const out = [];
  segments.forEach((segment, index) => {
    if (/^\(.+\)$/.test(segment)) return;
    if (segment === 'index' && index === segments.length - 1) return;
    if (segment === '+not-found') {
      out.push('*');
      return;
    }
    const dynamic = /^\[(\.\.\.)?(.+)\]$/.exec(segment);
    if (dynamic) {
      // A top-level `[username]` is addressed as `/@handle` on the web (the segment carries the `@`).
      if (out.length === 0 && dynamic[2] === 'username') out.push('@:username');
      else out.push(dynamic[1] ? '*' : `:${dynamic[2]}`);
      return;
    }
    out.push(segment);
  });
  return { url: `/${out.join('/')}`, platform };
}

const WRAPPER =
  /^\s*(export\s*\{\s*default\s*\}\s*from\s*['"]\.\/[^'"]+\.bloom['"]|export\s+\*\s+from)/m;

/** A route file that only wires a screen (under 60 lines): the largest local file it imports (one level), where the screen really lives. */
function largestImport(frontend, file) {
  const text = read(path.join(frontend, file));
  let best = null;
  for (const m of text.matchAll(/from\s+['"](@\/[^'"]+|\.{1,2}\/[^'"]+)['"]/g)) {
    const spec = m[1];
    const base = spec.startsWith('@/')
      ? path.join(frontend, spec.slice(2))
      : path.resolve(path.dirname(path.join(frontend, file)), spec);
    const found = ['', '.bloom', '.tsx', '.ts', '/index.tsx', '/index.bloom', '/index.ts']
      .map((ext) => base + ext)
      .find((f) => fs.existsSync(f) && fs.statSync(f).isFile());
    if (!found) continue;
    const size = loc(found);
    if (!best || size > best.loc) best = { file: rel(frontend, found), loc: size };
  }
  return best;
}

/**
 * Every route of the original: one entry per URL (a `.tsx` wrapper over a provisional `.bloom` is one
 * entry), with its file, size and which platform files exist.
 */
export function originalRoutes(frontend) {
  const appDir = path.join(frontend, 'app');
  const files = walk(appDir, (f) => isSource(f) && !isTest(rel(frontend, f)));
  const byKey = new Map();
  for (const file of files) {
    const relativeToApp = rel(appDir, file);
    const mapped = fileToUrl(relativeToApp);
    if (!mapped) continue;
    const key = `${mapped.url}|${mapped.platform}`;
    const entry = byKey.get(key) ?? {
      url: mapped.url,
      platform: mapped.platform,
      files: [],
      group: /^\((\w+)\)/.exec(relativeToApp)?.[1] ?? '',
    };
    entry.files.push(rel(frontend, file));
    byKey.set(key, entry);
  }
  const routes = [];
  for (const entry of byKey.values()) {
    const impl =
      entry.files.find((f) => f.endsWith('.bloom')) ??
      entry.files.find((f) => f.endsWith('.tsx')) ??
      entry.files[0];
    const tsx = entry.files.find((f) => f.endsWith('.tsx'));
    const wrapper = tsx !== undefined && WRAPPER.test(read(path.join(frontend, tsx)));
    const size = loc(path.join(frontend, impl));
    const real = size < 60 ? largestImport(frontend, impl) : null;
    routes.push({
      ...entry,
      file: impl,
      wrapper,
      loc: size,
      implFile: real?.file ?? impl,
      implLoc: real?.loc ?? size,
    });
  }
  // A platform file pair (`x.web.tsx` and `x.tsx`) is one URL: keep the web one for the web matrix.
  const merged = new Map();
  for (const route of routes.sort((a, b) => a.url.localeCompare(b.url))) {
    const prior = merged.get(route.url);
    if (!prior) {
      merged.set(route.url, { ...route, platforms: [route.platform] });
    } else {
      prior.platforms.push(route.platform);
      if (route.platform === 'web') {
        prior.file = route.file;
        prior.loc = route.loc;
        prior.implFile = route.implFile;
        prior.implLoc = route.implLoc;
      }
    }
  }
  return [...merged.values()];
}

/** The layouts and special files of `app/` (not URLs, but behaviour a Bloom shell must carry). */
export function originalLayouts(frontend) {
  const appDir = path.join(frontend, 'app');
  return walk(
    appDir,
    (f) => /(_layout|\+html|\+native-intent|\+not-found)/.test(f) && isSource(f) && !isTest(f),
  ).map((f) => ({ file: rel(frontend, f), loc: loc(f) }));
}

/** `components/settings/settingsRoutes.ts`' `SETTINGS_PAGE_IDS`: the settings pages, by id. */
export function originalSettingsPages(frontend) {
  const file = path.join(frontend, 'components/settings/settingsRoutes.ts');
  if (!fs.existsSync(file)) return [];
  const text = read(file);
  const block = /SETTINGS_PAGE_IDS\s*=\s*\[([\s\S]*?)\]\s*as const/.exec(text);
  if (!block) return [];
  const ids = [...block[1].matchAll(/'([^']+)'/g)].map((m) => m[1]);
  const pagesDir = path.join(frontend, 'components/settings/pages');
  return ids.map((id) => {
    const candidates = [`${id}.bloom`, `${id}.tsx`, `${id}/index.bloom`, `${id}/index.tsx`];
    const found = candidates.map((c) => path.join(pagesDir, c)).find((c) => fs.existsSync(c));
    const line =
      block.index +
      text
        .slice(block.index)
        .split('\n')
        .findIndex((l) => l.includes(`'${id}'`));
    return {
      id,
      file: found ? rel(frontend, found) : null,
      loc: found ? loc(found) : 0,
      ref: `components/settings/settingsRoutes.ts:${text.slice(0, line).split('\n').length}`,
    };
  });
}

// ---------------------------------------------------------------------------------------------
// NEW: the Bloom app (`app/`, `components/`, `lib/`, `state/`).
// ---------------------------------------------------------------------------------------------

const kebab = (name) => name.replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase();

/** The new app's folders of Bloom source: the routes and the source roots whose folders are its modules. */
export const NEW_SOURCE_DIRS = ['app', 'components', 'lib', 'state'];

/** Whether `file` (relative to the frontend) is source of the new app: under its folders, not a test. */
const isNewSource = (file) =>
  NEW_SOURCE_DIRS.some((dir) => file.startsWith(`${dir}/`)) && !isTest(file);

/** The new app's `.bloom` files (its tests, `*.test.bloom` beside the code, aside). */
export function newBloomFiles(frontend) {
  return NEW_SOURCE_DIRS.flatMap((dir) =>
    walk(path.join(frontend, dir), (f) => f.endsWith('.bloom') && !isTest(rel(frontend, f))),
  );
}

/** For `countSignal(frontend, …)`: the new app's source, as `originalSourceFilter` is the original's. */
export function newSourceFilter(frontend) {
  return (f) => isNewSource(rel(frontend, f));
}

/** `bloom.json` (JSON with full-line comments and trailing commas) as an object. */
function readBloomJson(frontend) {
  const text = read(path.join(frontend, 'bloom.json'))
    .replace(/^\s*\/\/.*$/gm, '')
    .replace(/,(\s*[}\]])/g, '$1');
  return JSON.parse(text);
}

/** A folder's name as Bloom's module name: `feed` is `Feed`, `post-card` is `PostCard`. */
const moduleName = (folder) =>
  folder
    .split(/[-_ .]/)
    .filter(Boolean)
    .map((part) => part[0].toUpperCase() + part.slice(1))
    .join('');

/** A file of the new app by its name (`ProfileTabs.bloom`), wherever its module's folder is. */
function newFile(frontend, name) {
  const found = newBloomFiles(frontend).find((f) => path.basename(f) === name);
  if (!found) throw new Error(`no ${name} under ${NEW_SOURCE_DIRS.join('/, ')}/`);
  return found;
}

/** The `Route` enum and `RouteScreen` bloom writes from `app/` (any `bloom check` or build writes them). */
const ROUTE_FILE = '.bloom/routes/Routes/Route.bloom';
const SCREEN_FILE = '.bloom/routes/Screens/RouteScreen.bloom';

/**
 * The `Route` enum bloom generates from `app/`, each case as the URL pattern it serves, the route file it comes
 * from (`ref`) and what that file draws: a screen, a sign-in gate, a `ComingScreen` stub or a redirect.
 */
export function newRoutes(frontend) {
  const file = path.join(frontend, ROUTE_FILE);
  if (!fs.existsSync(file)) {
    throw new Error(
      `${ROUTE_FILE} is not there: run \`bloom check\` in packages/frontend (it writes the routes from app/)`,
    );
  }
  const text = read(file);
  const enumMatch = /public enum Route: Routable \{([\s\S]*?)\n\}\n/.exec(text);
  if (!enumMatch) return [];
  const cases = [];
  let pending = null;
  let source = null;
  let redirect = false;
  enumMatch[1].split('\n').forEach((line) => {
    const from = /^\s*\/\/\/ (app\/\S+\.bloom)/.exec(line);
    if (from) {
      source = from[1];
      return;
    }
    const route = /@route\("([^"]+)"\)/.exec(line);
    if (route) {
      pending = route[1];
      return;
    }
    if (/@redirect\(/.test(line)) {
      redirect = true;
      return;
    }
    const declared = /^\s*case\s+(\w+)(?:\(([^)]*)\))?/.exec(line);
    if (!declared) return;
    const params = declared[2]
      ? declared[2].split(',').map((p) => {
          const m = /(\w+):\s*(\w+)(\?)?/.exec(p.trim());
          return { name: m?.[1], optional: Boolean(m?.[3]) };
        })
      : [];
    let url = pending;
    if (!url) {
      url = `/${kebab(declared[1])}`;
      if (declared[1] === 'home') url = '/';
      for (const param of params) if (!param.optional) url += `/:${param.name}`;
    }
    cases.push({ name: declared[1], url, params, ref: source ?? ROUTE_FILE, redirect });
    pending = null;
    source = null;
    redirect = false;
  });

  // RouteScreen: the view each `case` of its `switch route` draws (the route file's screen).
  const screen = path.join(frontend, SCREEN_FILE);
  const screenText = fs.existsSync(screen) ? read(screen) : '';
  const drawn = new Map();
  for (const arm of screenText.split(/\n {4}case /).slice(1)) {
    const head = /^(?:let )?\.?(\w+)/.exec(arm);
    const view = /\n\s+([A-Z]\w+)\(/.exec(arm);
    if (head) drawn.set(head[1], view ? view[1] : '');
  }
  // What the route file draws.
  const kindOf = (route) => {
    if (route.redirect) return { kind: 'redirect', detail: '@redirect' };
    const file = path.join(frontend, route.ref);
    const body = fs.existsSync(file) ? read(file) : '';
    if (/ComingScreen\(/.test(body)) return { kind: 'stub', detail: 'ComingScreen' };
    if (/SignedOutPage\(/.test(body)) return { kind: 'gate', detail: 'SignedOutPage' };
    if (/\bRedirect\(to:/.test(body)) return { kind: 'redirect', detail: 'Redirect' };
    return { kind: 'screen', detail: drawn.get(route.name) ?? '' };
  };
  return cases.map(({ redirect, ...c }) => ({ ...c, ...kindOf({ ...c, redirect }) }));
}

/** Every use of the explicit stubs in the new app: `ComingScreen(title:, path:)` and `SignedOutPage`. */
export function newStubs(frontend) {
  const files = newBloomFiles(frontend);
  const out = [];
  for (const file of files) {
    const lines = read(file).split('\n');
    lines.forEach((line, i) => {
      const coming = /ComingScreen\(title:\s*([^,]+),\s*path:\s*("[^"]*")/.exec(line);
      if (coming)
        out.push({
          kind: 'ComingScreen',
          title: coming[1].trim(),
          path: coming[2],
          ref: `${rel(frontend, file)}:${i + 1}`,
        });
      if (/SignedOutPage\(/.test(line) && !/struct SignedOutPage/.test(line))
        out.push({
          kind: 'SignedOutPage',
          title: '',
          path: '',
          ref: `${rel(frontend, file)}:${i + 1}`,
        });
    });
  }
  return out;
}

/**
 * The new app's Bloom surface: its targets (the app, `bloom.json`'s `name`, and a module per folder of `components/`,
 * `lib/` and `state/`, or per source root with loose files), structs, std imports and `bloom.json`'s permissions.
 */
export function newSurface(frontend) {
  const manifest = readBloomJson(frontend);
  const targets = [manifest.name];
  for (const root of NEW_SOURCE_DIRS.filter((dir) => dir !== 'app')) {
    const dir = path.join(frontend, root);
    if (!fs.existsSync(dir)) continue;
    const entries = fs
      .readdirSync(dir, { withFileTypes: true })
      .sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const bloom = (f) => f.endsWith('.bloom') && !isTest(f);
      if (
        entry.isDirectory() &&
        !entry.name.startsWith('.') &&
        walk(path.join(dir, entry.name), bloom).length
      )
        targets.push(moduleName(entry.name));
    }
    if (entries.some((e) => e.isFile() && e.name.endsWith('.bloom') && !isTest(e.name)))
      targets.push(moduleName(root));
  }
  const permissions = manifest.app?.permissions ?? [];
  const files = newBloomFiles(frontend);
  const structs = new Map();
  const imports = new Map();
  let lines = 0;
  for (const file of files) {
    const text = read(file);
    lines += text.split('\n').length;
    for (const m of text.matchAll(
      /^\s*(?:public\s+|private\s+|internal\s+)?(?:struct|enum|class|actor|protocol)\s+(\w+)/gm,
    ))
      if (!structs.has(m[1])) structs.set(m[1], rel(frontend, file));
    for (const m of text.matchAll(/^import (\w+)/gm))
      imports.set(m[1], (imports.get(m[1]) ?? 0) + 1);
  }
  return { targets, permissions, structs, imports, files: files.length, lines };
}

/**
 * The profile paths the new app serves under `/@:username/<segment>`: the tabs of `ProfileTabs.bloom`, the connection lists
 * (`ConnectionList`, which `ProfileRoute` opens as their own screen) and the extra aliases the tab strip knows (`boosts` is the
 * old name of `reposts`).
 */
export function newProfileSegments(frontend) {
  const tabs = read(newFile(frontend, 'ProfileTabs.bloom'));
  const source = read(newFile(frontend, 'ProfileSource.bloom'));
  const out = new Set();
  const labels = /func profileTabLabel[\s\S]*?\n\}\n/.exec(tabs)?.[0] ?? '';
  for (const m of labels.matchAll(/case "([a-z_]+)":/g)) out.add(m[1]);
  const list = /enum ConnectionList[\s\S]*?\n\}\n/.exec(source)?.[0] ?? '';
  for (const m of list.matchAll(/case (\w+)(?: = "([^"]+)")?/g)) out.add(m[2] ?? m[1]);
  if (/`boosts` is the old name/.test(source)) out.add('boosts');
  return out;
}

/** Route matching: does a new pattern serve an original URL pattern? Params are interchangeable. */
export function matchNewRoute(originalUrl, routes, profileSegments = null) {
  const norm = (u) => u.replace(/:[A-Za-z]+/g, ':_');
  const o = norm(originalUrl);
  const exact = routes.find((r) => norm(r.url) === o);
  if (exact) return { route: exact, via: 'exact' };
  // `/@:username/:tab` (tab optional) serves `/@:username/<anything>` that is a profile tab.
  const withTab = routes.find(
    (r) => r.params.some((p) => p.name === 'tab') && /^\/@:_\/:_$/.test(norm(r.url)),
  );
  const segment = /^\/@:_\/([^/:]+)$/.exec(o)?.[1];
  if (withTab && segment && (!profileSegments || profileSegments.has(segment)))
    return { route: withTab, via: 'profile tab' };
  // `/explore/<tab>` is `explore(tab:)`.
  const explore = routes.find((r) => r.name === 'explore');
  if (explore && /^\/explore\/[^/]+$/.test(o)) return { route: explore, via: 'explore tab' };
  return null;
}

// ---------------------------------------------------------------------------------------------
// ORIGINAL: components, hooks, stores, libs, native modules, locales.
// ---------------------------------------------------------------------------------------------

/** Exported component names of a source file (TS/TSX `export function X`, `export const X`, `export default function X`, Bloom `public struct X`). */
function componentNames(text, file) {
  const names = new Set();
  for (const m of text.matchAll(
    /export\s+(?:default\s+)?(?:async\s+)?(?:function|const|class)\s+([A-Z]\w+)/g,
  ))
    names.add(m[1]);
  for (const m of text.matchAll(/^\s*(?:public\s+)?struct\s+([A-Z]\w+)/gm)) names.add(m[1]);
  const base = path.basename(file).replace(/\.(web|native|ios|android)?\.?(tsx|bloom|ts)$/, '');
  if (/^[A-Z]/.test(base)) names.add(base);
  return [...names];
}

/** `components/**` grouped by top-level directory, each file with its component names and whether the new app holds a type of that name. */
export function originalComponents(frontend, surface) {
  const dir = path.join(frontend, 'components');
  const files = walk(dir, (f) => isSource(f) && !isTest(rel(frontend, f)) && !f.endsWith('.d.ts'));
  const groups = new Map();
  for (const file of files) {
    const relative = rel(dir, file);
    const group = relative.includes('/') ? relative.split('/')[0] : '(root)';
    const names = componentNames(read(file), file);
    const port = names.find((n) => surface.structs.has(n));
    const entry = {
      file: rel(frontend, file),
      loc: loc(file),
      names,
      ported: port ? surface.structs.get(port) : null,
    };
    if (!groups.has(group)) groups.set(group, []);
    groups.get(group).push(entry);
  }
  return groups;
}

/** A directory of the original that is not UI (hooks, stores, services, utils, lib): file and line counts. */
export function originalLogicDirs(frontend) {
  const out = [];
  for (const name of ['hooks', 'stores', 'services', 'lib', 'utils', 'db', 'context', 'modules']) {
    const files = walk(path.join(frontend, name), (f) => isSource(f) && !isTest(rel(frontend, f)));
    out.push({ name, files: files.length, loc: files.reduce((n, f) => n + loc(f), 0) });
  }
  return out;
}

/** Native and platform modules the original depends on: `expo-*`, `react-native-*` and friends, with the files that import each. */
export function originalNativeModules(frontend) {
  const pkg = JSON.parse(read(path.join(frontend, 'package.json')));
  const deps = { ...pkg.dependencies };
  const wanted = Object.keys(deps).filter((n) =>
    /^(expo(-|$)|@expo\/|react-native|@react-native|@livekit\/|@shopify\/|@oxy\.so\/(bloom-avatar-native|expo-splash)|@react-native-)/.test(
      n,
    ),
  );
  const files = walk(frontend, (f) => isSource(f) && !isTest(rel(frontend, f)), []).filter(
    (f) => !/^(Sources|node_modules|Native|scripts|worker)\//.test(rel(frontend, f)),
  );
  const texts = files.map((f) => ({ f: rel(frontend, f), t: read(f) }));
  return wanted.sort().map((name) => {
    const importing = texts.filter(
      ({ t }) => t.includes(`'${name}'`) || t.includes(`"${name}"`) || t.includes(`'${name}/`),
    );
    return {
      name,
      version: deps[name],
      files: importing.length,
      sample: importing.slice(0, 3).map((x) => x.f),
    };
  });
}

/** Files that exist only for a platform (`*.native.*`, `*.web.*`, `*.ios.*`, `*.android.*`). */
export function platformFiles(frontend) {
  const files = walk(
    frontend,
    (f) => /\.(native|web|ios|android)\.(tsx|ts|bloom)$/.test(f) && !isTest(rel(frontend, f)),
  ).filter((f) => !/^(Sources|node_modules|Native)\//.test(rel(frontend, f)));
  const counts = {};
  for (const f of files) {
    const p = /\.(native|web|ios|android)\./.exec(f)[1];
    counts[p] = (counts[p] ?? 0) + 1;
  }
  return {
    counts,
    native: files.filter((f) => /\.(native|ios|android)\./.test(f)).map((f) => rel(frontend, f)),
  };
}

function flatten(obj, prefix = '', out = {}) {
  for (const [k, v] of Object.entries(obj)) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === 'object') flatten(v, key, out);
    else out[key] = v;
  }
  return out;
}

/**
 * The original's locales (`locales/*.json` of `originalFrontend`) and the new app's (its own `locales/*.json`, i18next's
 * nested form), as key counts, plus the keys the new app's source asks for.
 */
export function localeStats(frontend, originalFrontend = frontend) {
  const original = {};
  const dir = path.join(originalFrontend, 'locales');
  for (const file of walk(dir, (f) => f.endsWith('.json'))) {
    try {
      original[path.basename(file, '.json')] = Object.keys(flatten(JSON.parse(read(file)))).length;
    } catch {
      original[path.basename(file, '.json')] = -1;
    }
  }
  const resources = {};
  const resDir = path.join(frontend, 'locales');
  for (const file of walk(resDir, (f) => f.endsWith('.json'))) {
    try {
      resources[path.basename(file, '.json')] = Object.keys(flatten(JSON.parse(read(file)))).length;
    } catch {
      resources[path.basename(file, '.json')] = -1;
    }
  }
  const used = new Set();
  const withDefault = new Set();
  for (const file of newBloomFiles(frontend)) {
    for (const m of read(file).matchAll(/String\(\s*localized:\s*"([^"]+)"/g)) used.add(m[1]);
    for (const m of read(file).matchAll(/String\(\s*localized:\s*"([^"]+)",\s*defaultValue:/g))
      withDefault.add(m[1]);
  }
  let enKeys = new Set();
  const enFile = path.join(dir, 'en.json');
  if (fs.existsSync(enFile)) enKeys = new Set(Object.keys(flatten(JSON.parse(read(enFile)))));
  const known = [...used].filter((k) => enKeys.has(k)).length;
  return {
    original,
    resources,
    usedKeys: used.size,
    usedKeysInOriginalEn: known,
    usedWithDefault: withDefault.size,
    originalEnKeys: enKeys.size,
  };
}

/**
 * Behaviour signals: how often the original source and the new one touch each concern. A regex per side because the
 * two languages spell the same thing differently. A zero on the new side is the finding.
 */
export const SIGNALS = [
  {
    area: 'Keyboard shortcuts',
    orig: /useHotkeys?|KeyboardShortcut|addEventListener\(\s*['"]keydown/,
    next: /\.keyboardShortcut\(|\.onKeyPress\(|KeyboardShortcut/,
  },
  {
    area: 'Accessibility labels',
    orig: /accessibilityLabel|aria-label|accessibilityRole|role=/,
    next: /\.accessibilityLabel\(|\.accessibilityHint\(|\.role\(|\.accessibilityRole\(/,
  },
  {
    area: 'Analytics and telemetry',
    orig: /analytics|trackEvent|logEvent|Sentry|captureException/i,
    next: /Analytics|Telemetry|trackEvent/,
  },
  {
    area: 'Push notifications',
    orig: /expo-notifications|registerForPushNotifications|PushToken/,
    next: /Notifications\.|PushToken|registerPush/,
  },
  {
    area: 'Deep links and share targets',
    orig: /expo-linking|expo-share-intent|useShareIntent|Linking\./,
    next: /openURL|DeepLink|ShareIntent|\.onOpenURL\(/,
  },
  {
    area: 'Offline and persisted cache',
    orig: /persistQueryClient|expo-sqlite|NetInfo|AsyncStorage/,
    next: /Storage\(|SQLite|Reachability|\.cached\(/,
  },
  {
    area: 'Realtime (sockets)',
    orig: /socket\.io|WebSocket|useRealtime|io\(/,
    next: /WebSocket|Realtime/,
  },
  {
    area: 'Camera and media pickers',
    orig: /expo-camera|expo-image-picker|expo-document-picker|ImagePicker/,
    next: /Camera\.|ImagePicker|MediaPicker|DocumentPicker|\bimport Camera\b/,
  },
  {
    area: 'Haptics',
    orig: /expo-haptics|Haptics\./,
    next: /Haptics|\.haptic\(|\.sensoryFeedback\(/,
  },
  {
    area: 'Error boundaries and error states',
    orig: /ErrorBoundary|ErrorState|onError|isError/,
    next: /ErrorState|\.onError\(|errorMessage|Failed/,
  },
  {
    area: 'Empty states',
    orig: /EmptyState|ListEmptyComponent|emptyTitle/,
    next: /EmptyState\(|emptyTitle/,
  },
  {
    area: 'Loading skeletons',
    orig: /Skeleton|ContentSkeleton|ActivityIndicator|isLoading/,
    next: /Skeleton|ProgressView|isLoading/,
  },
  {
    area: 'SEO and web metadata',
    orig: /<SEO|Head>|og:|meta name=/,
    next: /\.title\(|OpenGraph|metaTags|\.metadata\(/,
  },
  {
    area: 'Pull to refresh',
    orig: /RefreshControl|onRefresh|refreshing/,
    next: /\.refreshable\(|onRefresh/,
  },
  {
    area: 'Theming (color presets, dark mode)',
    orig: /useTheme|colorPreset|APP_DEFAULT_COLOR_PRESET|useColorScheme/,
    next: /\.colorPreset\(|colorScheme|\.preferredColorScheme\(/,
  },
  {
    area: 'Forms and text input',
    orig: /TextInput|MentionTextInput|useController/,
    next: /TextField\(|TextEditor\(|SecureField\(/,
  },
  {
    area: 'Bottom sheets and dialogs',
    orig: /BottomSheet|Dialog|Modal/,
    next: /\.sheet\(|Dialog\(|\.alert\(|\.confirmationDialog\(/,
  },
  {
    area: 'Gestures (swipe, long press)',
    orig: /Gesture\.|useAnimatedGestureHandler|onLongPress|PanResponder/,
    next: /\.onLongPress\(|\.gesture\(|\.swipeActions\(|\.onSwipe/,
  },
];

/** Count the files of `dir` (source only, no tests) a regex matches, and the total matches. */
export function countSignal(dir, regex, filter = () => true) {
  const global = new RegExp(regex.source, `${regex.flags.replace('g', '')}g`);
  let files = 0;
  let hits = 0;
  for (const file of walk(dir, (f) => isSource(f) && filter(f))) {
    const found = read(file).match(global);
    if (found) {
      files += 1;
      hits += found.length;
    }
  }
  return { files, hits };
}

export function originalSourceFilter(frontend) {
  return (f) => {
    const r = rel(frontend, f);
    return !isTest(r) && !/^(Sources|Native|scripts|worker|node_modules)\//.test(r);
  };
}
