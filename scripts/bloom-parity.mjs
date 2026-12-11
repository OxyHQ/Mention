#!/usr/bin/env node
// Writes the Bloom parity matrix: the ORIGINAL Mention app (Expo Router, React Native) against the NEW one (Bloom,
// `app/`, `components/`, `lib/`, `state/`). Everything the files can say is enumerated here (routes, settings pages, components, native modules,
// locales, signals); what only a person or a browser can say lives in `docs/bloom-parity/*.json` (the area matrix, the
// backlog, the Bloom gaps, per-route notes) and in `docs/bloom-parity/crawl.json` (the live check of every route, from
// `scripts/bloom-parity-crawl.mjs`). No network, no install, no absolute path.
//
//   node scripts/bloom-parity.mjs            # rewrites the generated part of docs/bloom-parity.md
//   node scripts/bloom-parity.mjs --check    # exits 1 when the committed doc is stale (CI-friendly)
//   node scripts/bloom-parity.mjs --summary  # prints the counts only
//
// Re-measure after a wave: change the status in the JSON (or land the code: routes, settings and components move by
// themselves), re-run the crawl when the live apps changed, then run this.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as inv from './lib/bloom-parity-inventory.mjs';
import { stringify } from './lib/bloom-parity-json.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const frontend = path.join(root, 'packages/frontend');
/** The original app, from `main` (this branch has only the Bloom app). */
const original = inv.originalCheckout(root);
const dataDir = path.join(root, 'docs/bloom-parity');
const docFile = path.join(root, 'docs/bloom-parity.md');
const START = '<!-- parity:generated:start -->';
const END = '<!-- parity:generated:end -->';

const readJson = (name, fallback) => {
  const file = path.join(dataDir, name);
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : fallback;
};
const esc = (s) =>
  String(s ?? '')
    .replace(/\|/g, '\\|')
    .replace(/\n/g, ' ');
const table = (head, rows) =>
  [
    `| ${head.join(' | ')} |`,
    `|${head.map(() => '---').join('|')}|`,
    ...rows.map((r) => `| ${r.map(esc).join(' | ')} |`),
  ].join('\n');
const STATUSES = ['done', 'partial', 'stub', 'missing', 'n/a'];

// ------------------------------------------------------------------------------------------------ crawl

const crawl = readJson('crawl.json', null);
const crawlByRoute = new Map((crawl?.results ?? []).map((r) => [r.route, r]));

/** The lines every page of a target draws (sidebar, banner, rail): not the page's own content. */
function shellLinesOf(label) {
  const counts = new Map();
  const results = (crawl?.results ?? []).filter((r) => r.results[label]);
  for (const r of results)
    for (const l of new Set(r.results[label].lines)) counts.set(l, (counts.get(l) ?? 0) + 1);
  return new Set(
    [...counts].filter(([, n]) => n >= Math.max(3, results.length * 0.25)).map(([l]) => l),
  );
}
const shell = {};
for (const t of crawl?.targets ?? []) shell[t.label] = shellLinesOf(t.label);

const GATE =
  /sign in to|sign in required|log in to|you need to be signed in|sign in or create|create an account to/i;
const NOT_FOUND_LINE = /^(page not found|this page does not exist|this screen doesn.t exist\.?)$/i;
const safeDecode = (u) => {
  try {
    return decodeURIComponent(u);
  } catch {
    return u;
  }
};

/** What a visit drew: error, notfound, stub, gate, blank or content. */
function classify(visit, label, requested = '') {
  if (!visit) return { cls: 'unknown', content: '' };
  const content = visit.lines.filter((l) => !shell[label]?.has(l));
  const text = content.join(' ');
  if (/performing security verification/i.test(text)) return { cls: 'blocked', content: text };
  if (requested && visit.finalPath && safeDecode(visit.finalPath) !== safeDecode(requested))
    return { cls: 'redirect', content: text };
  if (visit.navError || /could not start/i.test(text)) return { cls: 'error', content: text };
  if (
    /couldn.t load|something went wrong|try again/i.test(content.slice(0, 5).join(' ')) &&
    text.length < 500
  )
    return { cls: 'error', content: text };
  if (/coming to the app soon/i.test(text)) return { cls: 'stub', content: text };
  if (content.some((l) => NOT_FOUND_LINE.test(l))) return { cls: 'notfound', content: text };
  if (GATE.test(content.slice(0, 4).join(' '))) return { cls: 'gate', content: text };
  if (text.length < 30) return { cls: 'blank', content: text };
  return { cls: 'content', content: text };
}

// ------------------------------------------------------------------------------------------------ enumerate

const surface = inv.newSurface(frontend);
const origRoutes = inv.originalRoutes(original);
const newRoutes = inv.newRoutes(frontend);
const stubs = inv.newStubs(frontend);
const settingsPages = inv.originalSettingsPages(original);
const overrides = readJson('route-notes.json', {});
const matrixDir = path.join(dataDir, 'matrix');
const matrix = fs.existsSync(matrixDir)
  ? fs
      .readdirSync(matrixDir)
      .filter((f) => f.endsWith('.json'))
      .sort()
      .flatMap((f) => JSON.parse(fs.readFileSync(path.join(matrixDir, f), 'utf8')).rows)
  : [];
const problems = [];
{
  const seen = new Set();
  for (const r of matrix) {
    if (!r.id || seen.has(r.id)) problems.push(`row id missing or repeated: ${r.id}`);
    seen.add(r.id);
    if (!['done', 'partial', 'stub', 'missing', 'n/a'].includes(r.status))
      problems.push(`${r.id}: status "${r.status}"`);
    if (r.size && !['S', 'M', 'L', 'XL'].includes(r.size))
      problems.push(`${r.id}: size "${r.size}"`);
    if (!r.area || !r.item) problems.push(`${r.id}: area and item are required`);
  }
}
const backlog = readJson('backlog.json', { waves: [] }).waves;
const gaps = readJson('bloom-gaps.json', { gaps: [] }).gaps;

const profileSegments = inv.newProfileSegments(frontend);
const SIZE_BY_LOC = (n) => (n <= 40 ? 'S' : n <= 200 ? 'M' : n <= 600 ? 'L' : 'XL');

function matchProfile(url, routes) {
  // `/@:username` is `profile(username:, tab: nil)`.
  if (/^\/@:username$/.test(url))
    return (
      routes.find((r) => r.name === 'profile') && {
        route: routes.find((r) => r.name === 'profile'),
        via: 'profile',
      }
    );
  return inv.matchNewRoute(url, routes, profileSegments);
}

/** Per original route: the static match, the live check of both apps, the resulting status. */
function routeRows() {
  const out = [];
  for (const route of origRoutes) {
    if (route.url === '/*') continue;
    const note = overrides[route.url] ?? {};
    const match = matchProfile(route.url, newRoutes);
    const live = crawlByRoute.get(route.url);
    const orig = live ? classify(live.results.original, 'original', live.url) : { cls: 'unknown' };
    const ours = live ? classify(live.results.new, 'new', live.url) : { cls: 'unknown' };

    let status;
    let why;
    if (!match) {
      status = 'missing';
      why = 'no Route case';
    } else if (match.route.kind === 'stub') {
      status = 'stub';
      why = 'ComingScreen';
    } else if (match.route.kind === 'gate') {
      status = 'partial';
      why = 'sign-in gate only; no signed-in screen';
    } else if (match.route.kind === 'redirect') {
      status = 'done';
      why = 'redirect';
    } else if (match.route.kind === 'host-only') {
      status = 'partial';
      why = 'Android island only';
    } else {
      status = 'done';
      why = `${match.route.detail}${match.via === 'exact' ? '' : ` (${match.via})`}`;
    }
    // The live check can only take a status away: a route the Route enum names that draws nothing real is not done.
    if (status === 'done' && ours.cls !== 'unknown' && !(match?.route.kind === 'redirect')) {
      if (ours.cls === 'notfound') {
        status = 'missing';
        why += '; draws Page not found';
      } else if (ours.cls === 'stub') {
        status = 'stub';
        why += '; draws the stub';
      } else if (ours.cls === 'blank') {
        status = 'partial';
        why += '; draws blank';
      } else if (ours.cls === 'gate' && orig.cls === 'content') {
        status = 'partial';
        why += '; gate where the original reads';
      }
    }
    if (status === 'missing' && ours.cls === 'content' && match) status = 'partial';
    if (note.status) {
      status = note.status;
      why = note.why ?? why;
    }
    out.push({
      url: route.url,
      file: route.file,
      loc: route.loc,
      group: route.group,
      platforms: route.platforms,
      match,
      status,
      why,
      orig: orig.cls,
      ours: ours.cls,
      verified: live
        ? `browser, run ${live.run ?? 1}${ours.cls === 'error' || orig.cls === 'error' ? ' (error page: unreliable)' : ''}`
        : 'code only',
      origText: orig.content ?? '',
      oursText: ours.content ?? '',
      size: note.size ?? (status === 'done' ? '' : SIZE_BY_LOC(route.implLoc)),
      implFile: route.implFile,
      implLoc: route.implLoc,
      blocker: note.blocker ?? '',
      note: note.note ?? '',
      signedOutOriginal: orig.cls === 'gate' ? 'gate' : orig.cls === 'content' ? 'reads' : orig.cls,
    });
  }
  return out;
}

function settingsRows() {
  return settingsPages.map((page) => {
    const nested = overrides[`/settings/${page.id}`] ?? {};
    // The new app has one settings page (Deck); `/settings` itself is a ComingScreen.
    const exists = page.id === 'deck';
    return {
      id: page.id,
      ref: page.ref,
      file: page.file,
      loc: page.loc,
      status: nested.status ?? (exists ? 'done' : 'missing'),
      size: nested.size ?? (exists ? '' : SIZE_BY_LOC(page.loc)),
      blocker: nested.blocker ?? (exists ? '' : 'session (account API)'),
      note: nested.note ?? '',
    };
  });
}

const routes = routeRows();
const settings = settingsRows();
const countBy = (items, key = 'status') => {
  const c = Object.fromEntries(STATUSES.map((s) => [s, 0]));
  for (const i of items) c[i[key]] = (c[i[key]] ?? 0) + 1;
  return c;
};

// area rows: computed areas + the hand-authored matrix
const areaCounts = new Map();
const addArea = (name, items) => areaCounts.set(name, countBy(items));
addArea('Routes and screens (computed)', routes);
addArea('Settings pages (computed)', settings);
for (const area of [...new Set(matrix.map((r) => r.area))])
  addArea(
    area,
    matrix.filter((r) => r.area === area),
  );

// ------------------------------------------------------------------------------------------------ sections

function summarySection() {
  const lines = [];
  const total = Object.fromEntries(STATUSES.map((s) => [s, 0]));
  for (const c of areaCounts.values()) for (const s of STATUSES) total[s] += c[s] ?? 0;
  const all = STATUSES.reduce((n, s) => n + total[s], 0);
  lines.push('### Counts per area and status');
  lines.push('');
  lines.push(
    table(
      ['Area', ...STATUSES, 'Total', 'Done %'],
      [
        ...[...areaCounts].map(([name, c]) => {
          const n = STATUSES.reduce((a, s) => a + (c[s] ?? 0), 0);
          return [
            name,
            ...STATUSES.map((s) => c[s] ?? 0),
            n,
            n ? `${Math.round(((c.done ?? 0) / n) * 100)}%` : '',
          ];
        }),
        [
          '**All**',
          ...STATUSES.map((s) => total[s]),
          all,
          `${Math.round((total.done / all) * 100)}%`,
        ],
      ],
    ),
  );
  lines.push('');
  const browser = matrix.filter((r) =>
    /live \(|browser|crawl\.json/i.test(r.verified ?? ''),
  ).length;
  lines.push(
    `Verification: ${matrix.length} matrix rows; ${browser} cite a browser observation (a \`live\` check or \`crawl.json\`, all made before the no-local-browser rule), ${matrix.length - browser} are verified by code only. ${routes.length} routes: ${routes.filter((r) => r.verified.startsWith('browser')).length} have a browser check in crawl.json (${routes.filter((r) => r.verified.startsWith('browser, run 1')).length} of them from the rate-limited run 1), ${routes.filter((r) => r.verified === 'code only').length} are code only. ${settings.length} settings pages: code only. Native modules, components and signals: code only (file trees).`,
  );
  lines.push('');
  lines.push(
    `New app: ${surface.files} \`.bloom\` files, ${surface.lines.toLocaleString('en')} lines in ${surface.targets.length} targets; Route enum: ${newRoutes.length} cases (${newRoutes.filter((r) => r.kind === 'screen').length} real screens, ${newRoutes.filter((r) => r.kind === 'gate').length} sign-in gates, ${newRoutes.filter((r) => r.kind === 'stub').length} ComingScreen stubs).`,
  );
  return lines.join('\n');
}

function routesSection() {
  const lines = ['### Routes: every URL of the original, against the new app', ''];
  const c = countBy(routes);
  lines.push(
    `${routes.length} URLs from \`app/**\` (a \`.tsx\` wrapper over a provisional \`.bloom\` counts once; layouts and \`+html\` are not URLs). ` +
      `Status: ${STATUSES.map((s) => `${s} ${c[s]}`).join(', ')}. ` +
      (crawl
        ? `Browser check: ${crawl.browser} (\`crawl.json\`, ${crawl.viewport}, signed out). Columns **Orig** and **New** are what each app drew (content, gate = sign-in page, stub = ComingScreen, notfound, redirect, blank, error); **Verified** says which run, or \`code only\`. The status itself comes from the Route enum bloom generates from \`app/\` and each route file (code); the browser run can only take a \`done\` away (a route the enum names that draws a stub, a not-found or nothing). Runs: ${Object.entries(
            crawl.runs ?? {},
          )
            .map(([k, v]) => `run ${k}: ${v}`)
            .join('; ')}.`
        : 'No crawl.json: statuses are static (the Route enum), verified by code only, not in a browser.'),
  );
  lines.push('');
  lines.push(
    table(
      [
        'URL',
        'Original (file, lines)',
        'New route',
        'Orig',
        'New',
        'Beta',
        'Status',
        'Size',
        'Blocker / note',
      ],
      routes.map((r) => [
        `\`${r.url}\``,
        `\`${r.file}\` ${r.loc}${r.implFile !== r.file ? ` (screen: \`${r.implFile}\` ${r.implLoc})` : ''}`,
        r.match ? `\`${r.match.route.name}\` (${r.match.route.kind})` : '-',
        r.orig,
        r.ours,
        r.verified,
        r.status,
        r.size,
        [r.blocker, r.note, r.status === 'done' ? '' : r.why].filter(Boolean).join('; '),
      ]),
    ),
  );
  return lines.join('\n');
}

function settingsSection() {
  const lines = ['### Settings pages: `SETTINGS_PAGE_IDS`', ''];
  const c = countBy(settings);
  lines.push(
    `${settings.length} pages; ${STATUSES.map((s) => `${s} ${c[s]}`).join(', ')}. The new app has the Deck page only; \`/settings\` is a ComingScreen.`,
  );
  lines.push('');
  lines.push(
    table(
      ['Page id', 'Original (ref)', 'Page file, lines', 'Status', 'Size', 'Blocker / note'],
      settings.map((s) => [
        `\`${s.id}\``,
        s.ref,
        `${s.file ?? '-'} ${s.loc}`,
        s.status,
        s.size,
        [s.blocker, s.note].filter(Boolean).join('; '),
      ]),
    ),
  );
  return lines.join('\n');
}

function componentsSection() {
  const groups = inv.originalComponents(original, surface);
  const lines = ['### Components: `components/**` against the types of the new app', ''];
  lines.push(
    'A component counts as present when the new app (`app/`, `components/`, `lib/`, `state/`) declares a type with one of its exported names. That is a name match, not a behaviour check, and the new app is a rewrite, not a file-by-file port: a component rebuilt under another name counts as not present here, and one with the same name can still lack behaviour. Read the percentage as a rough size of the work; the verified statuses are the area matrix. The per-file list is in `docs/bloom-parity/inventory.json`.',
  );
  lines.push('');
  const rows = [...groups].map(([name, files]) => {
    const ported = files.filter((f) => f.ported).length;
    const sizeLoc = files.reduce((n, f) => n + f.loc, 0);
    return [
      name,
      files.length,
      sizeLoc,
      ported,
      files.length - ported,
      `${Math.round((ported / files.length) * 100)}%`,
    ];
  });
  rows.sort((a, b) => b[4] - a[4]);
  const totalFiles = rows.reduce((n, r) => n + r[1], 0);
  const totalPorted = rows.reduce((n, r) => n + r[3], 0);
  const totalLoc = rows.reduce((n, r) => n + r[2], 0);
  rows.push([
    '**All**',
    totalFiles,
    totalLoc,
    totalPorted,
    totalFiles - totalPorted,
    `${Math.round((totalPorted / totalFiles) * 100)}%`,
  ]);
  lines.push(table(['Directory', 'Files', 'Lines', 'Present by name', 'Not present', '%'], rows));
  lines.push('');
  lines.push(
    'Logic the screens sit on (not UI; the new app reads the same APIs through `MentionCore`, `MentionSession` and the pure modules):',
  );
  lines.push('');
  lines.push(
    table(
      ['Directory', 'Files', 'Lines'],
      inv.originalLogicDirs(original).map((d) => [d.name, d.files, d.loc]),
    ),
  );
  return { text: lines.join('\n'), groups };
}

// What each native module of the original becomes in Bloom: the std module that covers it today and whether it is wired
// into the new app. `std` is a module of Bloom's standard library as pinned (`.bloom/std/Bloom`); null when there is none.
const MODULE_MAP = {
  'expo-router': { std: 'Navigation', status: 'done', note: 'NavigationStack + Route enum' },
  'expo-image': { std: 'Image', status: 'done', note: '' },
  'expo-video': {
    std: 'Video',
    status: 'partial',
    note: 'inline posts and Clips reel; no PiP, no HLS quality menu',
  },
  'expo-audio': {
    std: 'Audio',
    status: 'missing',
    note: 'std module exists; not used by the new app (dictation, voice, podcasts)',
  },
  'expo-camera': { std: 'Camera', status: 'missing', note: 'std module exists; no capture screen' },
  'expo-image-picker': {
    std: 'Media',
    status: 'missing',
    note: 'std photo picker exists; composer absent',
  },
  'expo-document-picker': { std: 'Documents', status: 'missing', note: '' },
  'expo-clipboard': { std: 'Pasteboard', status: 'partial', note: 'used for copy link' },
  'expo-secure-store': { std: 'Storage', status: 'done', note: 'session in OxyHost' },
  'expo-sqlite': { std: 'Data', status: 'missing', note: 'offline cache (db/)' },
  'expo-notifications': {
    std: null,
    status: 'missing',
    note: 'no Notifications module (Permissions has .notifications only)',
  },
  'expo-share-intent': { std: null, status: 'missing', note: 'no share target' },
  'expo-linking': {
    std: 'Navigation',
    status: 'partial',
    note: 'Route paths are the web addresses; scheme in Package.bloom',
  },
  'expo-location': {
    std: 'Permissions',
    status: 'missing',
    note: 'permission only; no Location read',
  },
  'expo-haptics': { std: null, status: 'missing', note: 'no Haptics module' },
  'expo-keep-awake': { std: null, status: 'missing', note: 'video playback' },
  'expo-web-browser': { std: 'Core', status: 'partial', note: 'openURL' },
  'expo-updates': {
    std: null,
    status: 'n/a',
    note: 'Bloom ships the bundle; OTA replaced by Oxy Updates',
  },
  'expo-splash-screen': { std: 'Splash', status: 'done', note: '' },
  'expo-blur': { std: null, status: 'partial', note: 'BloomUI materials' },
  'expo-glass-effect': { std: null, status: 'partial', note: 'BloomUI materials' },
  'expo-linear-gradient': { std: 'Illustration', status: 'partial', note: 'EdgeScrim' },
  'expo-gl': { std: null, status: 'missing', note: '3D avatar characters (bloom-avatar-native)' },
  'expo-file-system': { std: 'Documents', status: 'missing', note: 'uploads' },
  'expo-image-manipulator': { std: null, status: 'missing', note: 'crop/resize before upload' },
  'expo-crypto': { std: null, status: 'missing', note: '' },
  'expo-constants': { std: 'Bundle', status: 'done', note: '' },
  'expo-font': { std: null, status: 'done', note: 'Inter in the DOM host' },
  'expo-asset': { std: null, status: 'n/a', note: 'Bloom resources' },
  'expo-system-ui': { std: null, status: 'n/a', note: '' },
  'expo-dev-client': { std: null, status: 'n/a', note: 'dev tooling' },
  'expo-build-properties': { std: null, status: 'n/a', note: 'build config' },
  'react-native-webview': { std: null, status: 'missing', note: 'external embeds, checkout' },
  '@livekit/react-native': { std: null, status: 'missing', note: 'live rooms (Syra) audio' },
  '@livekit/react-native-webrtc': { std: null, status: 'missing', note: 'live rooms' },
  'react-native-audio-api': { std: 'Audio', status: 'missing', note: 'dictation' },
  'react-native-compressor': {
    std: null,
    status: 'missing',
    note: 'video compression before upload',
  },
  '@shopify/flash-list': { std: null, status: 'done', note: 'Bloom List' },
  '@react-native-community/netinfo': {
    std: 'Core',
    status: 'missing',
    note: 'Reachability: offline banner, retry',
  },
  'react-native-gesture-handler': { std: null, status: 'partial', note: 'Bloom gestures' },
  'react-native-reanimated': { std: null, status: 'partial', note: 'Bloom motion' },
  'react-native-pager-view': { std: null, status: 'partial', note: 'feed tabs' },
  'react-native-qrcode-svg': { std: null, status: 'missing', note: 'share profile QR' },
  'react-native-keyboard-controller': {
    std: null,
    status: 'n/a',
    note: 'Bloom keyboard avoidance',
  },
  'react-native-svg': { std: 'Illustration', status: 'done', note: '' },
  'react-native-screens': { std: null, status: 'n/a', note: 'Navigation' },
  'react-native-safe-area-context': { std: null, status: 'done', note: 'safeAreaInsets' },
  'react-native-web': { std: null, status: 'n/a', note: 'Bloom DOM host' },
  'react-native-worklets': { std: null, status: 'n/a', note: '' },
  'react-native-nitro-modules': { std: null, status: 'n/a', note: '' },
  'react-native-css': { std: null, status: 'n/a', note: '' },
  '@expo/app-integrity': { std: null, status: 'missing', note: 'Play Integrity for sign-up' },
  '@expo/vector-icons': { std: null, status: 'done', note: 'Bloom glyphs' },
  '@oxy.so/bloom-avatar-native': { std: null, status: 'missing', note: '3D bot avatars' },
  '@oxy.so/expo-splash': { std: 'Splash', status: 'done', note: '' },
  '@livekit/react-native-expo-plugin': { std: null, status: 'missing', note: 'live rooms' },
  '@react-native/metro-config': { std: null, status: 'n/a', note: 'build' },
  '@react-native/jest-preset': { std: null, status: 'n/a', note: 'tests' },
  'react-native': { std: null, status: 'n/a', note: 'the point of the migration' },
};

function nativeSection() {
  const modules = inv.originalNativeModules(original);
  const platform = inv.platformFiles(original);
  const rows = modules.map((m) => {
    const map = MODULE_MAP[m.name] ?? {
      std: null,
      status: 'missing',
      note: 'unmapped: classify in MODULE_MAP',
    };
    return { ...m, ...map };
  });
  const lines = ['### Native and platform modules the original depends on', ''];
  const c = countBy(rows);
  lines.push(
    `${rows.length} Expo / React Native packages in \`package.json\` (files = non-test files of the original that import it). Status of the capability in the new app: ${STATUSES.map((s) => `${s} ${c[s]}`).join(', ')}. ` +
      `Platform-only source files of the original: ${Object.entries(platform.counts)
        .map(([k, v]) => `${k} ${v}`)
        .join(', ')}. ` +
      `Permissions the new app declares (Package.bloom): ${surface.permissions.length ? surface.permissions.map((p) => `\`${p}\``).join(', ') : 'none'}.`,
  );
  lines.push('');
  lines.push(
    table(
      ['Package', 'Files using it', 'Bloom std', 'Status', 'Note'],
      rows
        .sort((a, b) => b.files - a.files)
        .map((m) => [`\`${m.name}\``, m.files, m.std ?? '-', m.status, m.note]),
    ),
  );
  return { text: lines.join('\n'), rows };
}

function i18nSection() {
  const s = inv.localeStats(frontend, original);
  const lines = ['### Locales', ''];
  lines.push(
    `Original: ${Object.keys(s.original).length} locales (\`locales/*.json\`), ${s.originalEnKeys} English keys. New app: \`String(localized:)\` asks for ${s.usedKeys} keys (${s.usedKeysInOriginalEn} are the original's own keys, ${s.usedWithDefault} carry an English default); its own catalogs in \`locales/\`: ${
      Object.keys(s.resources).length
        ? Object.entries(s.resources)
            .map(([k, v]) => `${k} ${v}`)
            .join(', ')
        : 'none'
    }.`,
  );
  lines.push('');
  lines.push(
    table(
      ['Locale', 'Original keys', 'New app resource keys'],
      Object.entries(s.original).map(([k, v]) => [k, v, s.resources[k] ?? '-']),
    ),
  );
  return lines.join('\n');
}

function signalsSection() {
  const filterOriginal = inv.originalSourceFilter(original);
  const rows = inv.SIGNALS.map((sig) => {
    const o = inv.countSignal(original, sig.orig, filterOriginal);
    const n = inv.countSignal(frontend, sig.next, inv.newSourceFilter(frontend));
    return [
      sig.area,
      o.files,
      o.hits,
      n.files,
      n.hits,
      n.hits === 0
        ? 'none in new'
        : `${Math.round((n.files / Math.max(o.files, 1)) * 100)}% of files`,
    ];
  });
  return [
    '### Behaviour signals (regex counts, original source against the new app)',
    '',
    'How often each concern appears in non-test source: files and matches. A different spelling on each side (`accessibilityLabel` against `.accessibilityLabel(`), so read a zero as "look here", not as proof. The patterns are `SIGNALS` in `scripts/lib/bloom-parity-inventory.mjs`.',
    '',
    table(['Concern', 'Orig files', 'Orig hits', 'New files', 'New hits', 'New vs orig'], rows),
  ].join('\n');
}

function stubsSection() {
  const lines = ['### Explicit stubs in the new app', ''];
  lines.push(
    table(
      ['Kind', 'Title', 'Path', 'Where'],
      stubs.map((s) => [s.kind, s.title, s.path, `\`${s.ref}\``]),
    ),
  );
  return lines.join('\n');
}

function matrixSection() {
  const lines = ['### Area matrix (hand-verified rows, `docs/bloom-parity/matrix/*.json`)', ''];
  lines.push(
    'Each row: the original reference, the status verified by opening the new app (how: column **Verified**), size (S under a day, M a few days, L a week, XL more), the blocking dependency and whether it reads without a session. A blocker of the form `BG-n` is a row of the Bloom gaps list; `session` is the Oxy session the new web app does not have yet (it reads signed out only).',
  );
  for (const area of [...new Set(matrix.map((r) => r.area))]) {
    const rows = matrix.filter((r) => r.area === area);
    const c = countBy(rows);
    lines.push(
      '',
      `#### ${area}`,
      '',
      `${rows.length} rows: ${STATUSES.map((s) => `${s} ${c[s]}`).join(', ')}.`,
      '',
    );
    lines.push(
      table(
        [
          'Id',
          'Item',
          'Original ref',
          'Status',
          'Size',
          'Blocker',
          'Signed out',
          'Verified',
          'Note',
        ],
        rows.map((r) => [
          r.id,
          r.item,
          r.ref ? `\`${r.ref}\`` : '',
          r.status,
          r.size,
          r.blocker,
          r.session,
          r.verified,
          r.note,
        ]),
      ),
    );
  }
  return lines.join('\n');
}

function backlogSection() {
  const byId = new Map(matrix.map((r) => [r.id, r]));
  const routeById = new Map(routes.map((r) => [`route:${r.url}`, r]));
  const settingById = new Map(settings.map((s) => [`settings:${s.id}`, s]));
  /** A token is a row id, `route:<url>`, `settings:<id>` or `prefix:<id prefix>` (every matrix row whose id starts with it). */
  const expand = (token) => {
    if (token.startsWith('routeprefix:'))
      return routes.filter((r) => r.url.startsWith(token.slice(12))).map((r) => `route:${r.url}`);
    if (token.startsWith('prefix:'))
      return matrix.filter((r) => r.id.startsWith(token.slice(7))).map((r) => r.id);
    return [token];
  };
  const statusOf = (id) =>
    byId.get(id)?.status ?? routeById.get(id)?.status ?? settingById.get(id)?.status ?? 'missing';
  const lines = ['### Backlog: waves ordered by what a reader sees first', ''];
  lines.push(
    'Each item is one agent: a bounded change with a test and a way to see it. `Rows` are the matrix, route or settings rows it closes (progress is computed from their status, `n/a` rows left out); `Needs` are other items or Bloom gaps (BG-n) that must land first.',
  );
  for (const wave of backlog) {
    lines.push('', `#### Wave ${wave.wave}: ${wave.title}`, '', wave.goal ?? '', '');
    lines.push(
      table(
        ['Item', 'What', 'Size', 'Needs', 'Rows', 'Done'],
        wave.items.map((i) => {
          const rows = [...new Set((i.rows ?? []).flatMap(expand))].filter(
            (r) => statusOf(r) !== 'n/a',
          );
          const done = rows.filter((r) => statusOf(r) === 'done').length;
          return [
            i.id,
            i.title,
            i.size,
            (i.needs ?? []).join(', '),
            rows.length,
            rows.length ? `${done}/${rows.length}` : '',
          ];
        }),
      ),
    );
  }
  const assigned = new Set(
    backlog.flatMap((w) => w.items.flatMap((i) => (i.rows ?? []).flatMap(expand))),
  );
  const known = new Set([...byId.keys(), ...routeById.keys(), ...settingById.keys()]);
  const unknown = [...assigned].filter((t) => !known.has(t));
  const open = [...known].filter((id) => !['done', 'n/a'].includes(statusOf(id)));
  const unassigned = open.filter((id) => !assigned.has(id));
  lines.push(
    '',
    `Coverage: ${open.length - unassigned.length} of ${open.length} open rows (status not done or n/a) are in an item above; ${unassigned.length} are not${unknown.length ? `; ${unknown.length} row tokens match nothing` : ''}.`,
  );
  if (unassigned.length)
    lines.push('', `Not yet in an item: ${unassigned.map((i) => `\`${i}\``).join(', ')}.`);
  if (unknown.length)
    process.stderr.write(`backlog tokens matching nothing: ${unknown.join(', ')}\n`);
  return lines.join('\n');
}

function gapsSection() {
  const lines = [
    '### Bloom gaps: language, runtime and library features the app needs that Bloom lacks',
    '',
  ];
  lines.push(
    'Each gap is a Bloom PR. `Needed by` is the original code that cannot be ported until it exists; `Blocks` counts the matrix rows that name it (a row can name several). `Status` is open until the pinned Bloom has it and the new app uses it.',
  );
  lines.push('');
  lines.push(
    table(
      ['Id', 'Gap', 'Needed by (original)', 'Blocks', 'Status', 'Evidence'],
      gaps.map((g) => [
        g.id,
        g.title,
        (g.needs ?? []).map((n) => `\`${n}\``).join(', '),
        `${(g.blocks ?? []).length} rows${(g.blocks ?? []).length ? ` (${g.blocks.slice(0, 4).join(', ')}${g.blocks.length > 4 ? ', ...' : ''})` : ''}`,
        g.status,
        g.evidence ?? '',
      ]),
    ),
  );
  return lines.join('\n');
}

function top15Section() {
  const lines = ['### Top 15 by user-visible impact', ''];
  const items = readJson('backlog.json', { top: [] }).top ?? [];
  lines.push(
    table(
      ['#', 'Item', 'Why it ranks here', 'Size'],
      items.map((t, i) => [i + 1, t.item, t.why, t.size]),
    ),
  );
  return lines.join('\n');
}

// ------------------------------------------------------------------------------------------------ write

const components = componentsSection();
const native = nativeSection();
const parts = [
  `_Generated by \`scripts/bloom-parity.mjs\` from the file trees${crawl ? ` and the live crawl of ${crawl.targets.map((t) => t.label).join(', ')}` : ''}. Do not edit between the markers; edit \`docs/bloom-parity/*.json\` and re-run._`,
  '## Summary',
  summarySection(),
  top15Section(),
  '## Backlog',
  backlogSection(),
  '## Bloom gaps',
  gapsSection(),
  '## Matrix',
  matrixSection(),
  '## Enumerated inventory',
  routesSection(),
  settingsSection(),
  components.text,
  native.text,
  i18nSection(),
  signalsSection(),
  stubsSection(),
];
const generated = `${START}\n\n${parts.join('\n\n')}\n\n${END}`;

if (problems.length) {
  console.error(problems.join('\n'));
  process.exit(1);
}

if (process.argv.includes('--summary')) {
  for (const [name, c] of areaCounts)
    console.log(name.padEnd(36), STATUSES.map((s) => `${s} ${c[s] ?? 0}`).join('  '));
  process.exit(0);
}

const existing = fs.existsSync(docFile) ? fs.readFileSync(docFile, 'utf8') : '';
const head = existing.includes(START)
  ? existing.slice(0, existing.indexOf(START))
  : '# Bloom parity: the original Mention app against the Bloom one\n\n';
const tail = existing.includes(END) ? existing.slice(existing.indexOf(END) + END.length) : '\n';
const next = `${head}${generated}${tail}`;

// Machine-readable copy: what a wave agent diffs.
const inventory = {
  routes: routes.map(({ origText, oursText, ...r }) => ({
    ...r,
    match: r.match
      ? { name: r.match.route.name, kind: r.match.route.kind, via: r.match.via }
      : null,
  })),
  settings,
  newRoutes,
  stubs,
  nativeModules: native.rows.map(({ sample, ...m }) => m),
  componentsByDirectory: Object.fromEntries([...components.groups].map(([k, v]) => [k, v])),
};
fs.mkdirSync(dataDir, { recursive: true });
const inventoryText = `${stringify(inventory)}\n`;

if (process.argv.includes('--check')) {
  const stale =
    existing !== next ||
    !fs.existsSync(path.join(dataDir, 'inventory.json')) ||
    fs.readFileSync(path.join(dataDir, 'inventory.json'), 'utf8') !== inventoryText;
  if (stale) {
    console.error('docs/bloom-parity.md is stale: run `node scripts/bloom-parity.mjs`');
    process.exit(1);
  }
  process.exit(0);
}
fs.writeFileSync(docFile, next);
fs.writeFileSync(path.join(dataDir, 'inventory.json'), inventoryText);
console.log(`wrote ${path.relative(root, docFile)} (${next.split('\n').length} lines)`);
for (const [name, c] of areaCounts)
  console.log(name.padEnd(36), STATUSES.map((s) => `${s} ${c[s] ?? 0}`).join('  '));
