# gen-allcases.py <files.json-key-list> : render cases for migrated files no suite imports.
# Writes the overlay m17/allcases/packages/frontend/__perf__/lang-proof/all/: a TS copy of each
# file (HEAD's source, relative imports as @/ paths; `--write` then points its imports at the
# written modules, as it does every TS module) and all.perf.tsx, which draws both forms with
# the same generated props under Mention's providers and compares the host trees.
import json, os, re, subprocess, sys, posixpath

L = '/home/nate/.local/share/bloom-lang/m17'
FE = '/home/nate/Oxy/Mention/.worktrees/bloom-lang-postitem/packages/frontend'
OUT = f'{L}/allcases/__perf__/lang-proof/all'
_v = json.load(open(sys.argv[1])); files = _v['untested'] + _v.get('by_render', [])


def head(path):
    return subprocess.run(['git', 'show', f'HEAD:packages/frontend/{path}'], cwd=FE,
                          capture_output=True, text=True).stdout


def flat(path):
    return re.sub(r'[^A-Za-z0-9_]', '_', re.sub(r'\.(tsx|ts)$', '', path))


def absolute_imports(src, path):
    d = posixpath.dirname(path)
    def fix(m):
        spec = m.group(2)
        return f"{m.group(1)}'@/{posixpath.normpath(posixpath.join(d, spec))}'"
    return re.sub(r"""(from\s+|import\(\s*|require\(\s*|jest\.mock\(\s*)['"](\.{1,2}/[^'"]+)['"]""", fix, src)


SUBPATHS = {k: v[0] for k, v in json.load(open(f'{L}/subpaths.json')).items() if v}


def subpath_imports(src):
    """The release's TS import rewrite (main's ruling): a root import of a family name is its
    subpath's (`Row` from `@oxy.so/bloom-language/containers`)."""
    def fix(m):
        kind, clause = m.group(1) or '', m.group(2)
        specs = [x.strip() for x in clause.split(',') if x.strip()]
        root, moved = [], {}
        for spec in specs:
            name = spec.replace('type ', '').split(' as ')[0].strip()
            sub = SUBPATHS.get(name)
            (moved.setdefault(sub, []) if sub else root).append(spec)
        if not moved:
            return m.group(0)
        out = []
        if root:
            out.append(f"import {kind}{{ {', '.join(root)} }} from '@oxy.so/bloom-language';")
        for sub, names in moved.items():
            out.append(f"import {kind}{{ {', '.join(names)} }} from '{sub}';")
        return '\n'.join(out)
    return re.sub(r"import\s+(type\s+)?\{([^}]*)\}\s*from\s*['\"]@oxy\.so/bloom-language['\"];?", fix, src)


def export_of(src):
    """(export name or 'default', function name) of the file's view."""
    pats = [
        (r'export default (?:view|screen|layout|memo)\(\s*function\s+(\w+)', 'default'),
        (r'export default function\s+([A-Z]\w*)', 'default'),
        (r'export const ([A-Z]\w*)\s*=\s*(?:view|screen|layout|memo)\(', None),
        (r'export function ([A-Z]\w*)\s*\(', None),
    ]
    for pat, kind in pats:
        m = re.search(pat, src)
        if m:
            return (kind or m.group(1)), m.group(1)
    m = re.search(r'export default (?:React\.)?(?:memo\()?([A-Z]\w*)\)?;', src)
    if m:
        return 'default', m.group(1)
    m = re.search(r'export default \w*\(\s*function\s+(\w+)', src)
    if m:
        return 'default', m.group(1)
    # `export default layout(() => …)`: a component with no props.
    if re.search(r'export default \w+\(\s*\(\s*\)\s*=>', src):
        return 'default', None
    return None, None


def members(src, ty):
    m = re.search(r'(?:interface\s+%s\s*(?:extends[^{]*)?\{|type\s+%s\s*=\s*\{)' % (ty, ty), src)
    if not m:
        return None
    i, depth, j = m.end(), 1, m.end()
    while j < len(src) and depth:
        depth += {'{': 1, '}': -1}.get(src[j], 0)
        j += 1
    body = src[i:j - 1]
    # top-level members only
    out, depth, cur = [], 0, ''
    for ch in body:
        if ch in '{(<[':
            depth += 1
        elif ch in '})>]':
            depth -= 1
        if ch in ';\n' and depth == 0:
            out.append(cur); cur = ''
        else:
            cur += ch
    out.append(cur)
    fields = []
    for line in out:
        line = re.sub(r'/\*.*?\*/|//.*', '', line, flags=re.S).strip()
        mm = re.match(r'(?:readonly\s+)?([A-Za-z_]\w*)(\??)\s*:\s*(.+)$', line, re.S)
        if mm:
            fields.append((mm.group(1), mm.group(2) == '?', mm.group(3).strip()))
    return fields


def value(ty):
    t = re.sub(r'\s+', ' ', ty.replace('readonly ', '')).strip()
    # `T | null` / `T | undefined`: T's value (a top-level union only).
    parts = [x.strip() for x in t.split('|')] if '=>' not in t and '{' not in t and '<' not in t else [t]
    if len(parts) > 1 and any(x in ('null', 'undefined') for x in parts):
        rest = [x for x in parts if x not in ('null', 'undefined')]
        return value(' | '.join(rest)) if rest else 'null'
    if t.endswith('[]') or t.startswith(('Array<', 'ReadonlyArray<')):
        return '[]'
    if t in ('string',):
        return "'x'"
    if t == 'number':
        return '1'
    if t == 'boolean':
        return 'false'
    lit = re.match(r"^'([^']*)'(\s*\|.*)?$", t)
    if lit:
        return f"'{lit.group(1)}'"
    if '=>' in t:
        return '() => undefined'
    if re.search(r'\b(ReactNode|ReactElement|JSX\.Element)\b', t):
        return 'null'
    return None


def props_of(src, fn):
    if fn is None:
        return {}, []
    m = re.search(r'function\s+%s\s*\(\s*([^)]*?)\)' % fn, src, re.S)
    if not m or not m.group(1).strip():
        return {}, []
    sig = m.group(1)
    tm = re.search(r':\s*([A-Z]\w*)\s*$', sig.strip())
    if not tm:
        lit = re.search(r':\s*\{(.*)\}\s*$', sig, re.S)
        if not lit:
            return None, ['props type']
        fields = members('interface __P {' + lit.group(1) + '}', '__P')
    else:
        fields = members(src, tm.group(1))
        if fields is None:
            return None, [f'props type {tm.group(1)} (imported)']
    props, missing = {}, []
    for name, optional, ty in fields:
        if optional:
            continue
        v = value(ty)
        if v is None:
            missing.append(f'{name}: {ty[:40]}')
        else:
            props[name] = v
    return (None if missing else props), missing


os.makedirs(f'{OUT}/ts', exist_ok=True)
cases, skipped = [], {}
# Hand fixtures: props a case needs to draw anything (the TS form drew nothing with the generated ones).
FIXTURES = {
    'components/PresenceIndicator.tsx': {'userId': "'x'", 'showOffline': 'true'},
}

for f in files:
    src = head(f)
    exp, fn = export_of(src)
    if not exp:
        skipped[f] = 'no view export'
        continue
    props, missing = props_of(src, fn)
    if f in FIXTURES:
        props = {**(props or {}), **FIXTURES[f]}
    if props is None:
        skipped[f] = 'needs fixture: ' + ', '.join(missing)
        continue
    name = flat(f)
    open(f'{OUT}/ts/{name}.tsx', 'w').write(
        f'// DEV ONLY: HEAD\'s {f}, relative imports as @/ paths (render case, lang-mention-17).\n'
        + subpath_imports(absolute_imports(src, f)))
    m = re.sub(r'\.(tsx|ts)$', '', f)
    p = '{ ' + ', '.join(f'{k}: {v}' for k, v in props.items()) + ' }'
    cases.append(f"  {{ file: {json.dumps(f)}, name: {json.dumps(exp)}, bloomName: {json.dumps(fn or exp)}, ts: () => require('./ts/{name}'), "
                 f"bloom: () => require('@/{m}.bloom'), props: {p} }},")

HARNESS = r'''import type { ReactElement, ReactNode } from 'react';
import { createElement, isValidElement } from 'react';
import { StyleSheet } from 'react-native';
import TestRenderer, { act } from 'react-test-renderer';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { I18nextProvider } from 'react-i18next';
import { BloomProvider } from '@oxy.so/bloom/provider';
import { toElement } from '@oxy.so/bloom-language';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaProvider } from 'react-native-safe-area-context';

/** The app's root gives a safe area (sheets and settings pages read its insets). */
const SAFE_AREA = { frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 47, left: 0, right: 0, bottom: 34 } };

import { toBloomCatalog } from '@/lib/bloomCatalog';
import { preferBloomLocale, registerBloomCatalog } from '@/lib/bloomLocalization.bloom';
import { appI18n, initializeI18n } from '@/lib/i18n';
import en from '@/locales/en.json';
import { MentionSettingsContext } from '@/context/MentionSettingsContext';

/** A settings page reads its sheet's navigation: one that goes nowhere. */
const settings = {
  open: () => undefined,
  close: () => undefined,
  page: 'account',
  navigate: () => undefined,
  afterClose: () => undefined,
};

/**
 * DEV ONLY (lang-mention-17). Render cases for the migrated files no Mention suite imports, in
 * the all-together harness (every migrated file written): each drawn in both forms (HEAD's TS,
 * `./ts/`, and the written `.bloom`) with the same generated props, signed out, under Mention's
 * Bloom provider, i18n and React Query, after its async work settles; the host trees must match.
 * Child components are the real ones in both forms. Generated by m17/gen-allcases.py.
 */

const mockRouter = {
  push: () => undefined,
  back: () => undefined,
  replace: () => undefined,
  canGoBack: () => false,
  navigate: () => undefined,
  setParams: () => undefined,
  dismiss: () => undefined,
};
jest.mock('@/lib/navigation/router', () => ({
  ...jest.requireActual('@/lib/navigation/router'),
  Link: ({ children }: { children: ReactNode }) => children,
  useRouter: () => mockRouter,
  useLocalSearchParams: () => ({}),
  useFocusEffect: () => undefined,
}));
jest.mock('expo-router', () => ({
  Link: ({ children }: { children: ReactNode }) => children,
  Redirect: () => null,
  Stack: Object.assign(() => null, { Screen: () => null }),
  Tabs: Object.assign(() => null, { Screen: () => null }),
  Slot: () => null,
  useRouter: () => mockRouter,
  router: mockRouter,
  useLocalSearchParams: () => ({}),
  useGlobalSearchParams: () => ({}),
  usePathname: () => '/',
  useSegments: () => [],
  useNavigation: () => ({ addListener: () => () => undefined, setOptions: () => undefined }),
  useFocusEffect: () => undefined,
  useIsFocused: () => true,
}));
// Signed out: every Oxy service call resolves to nothing.
jest.mock('@oxy.so/services/ui/client', () => {
  const call: unknown = new Proxy(() => Promise.resolve(undefined), { get: () => call });
  // Every other export: a hook or function answering nothing (the real module loads Oxy's ESM core).
  const known: Record<string, unknown> = {
    __esModule: true,
    useAuth: () => ({ isAuthenticated: false, user: null, isReady: true, oxyServices: call }),
    useOxy: () => ({ isAuthenticated: false, user: null, isReady: true, oxyServices: call }),
  };
  return new Proxy(known, { get: (t, k) => (k in t ? t[k as string] : () => undefined) });
});
jest.mock('@oxy.so/bloom/toast', () => ({ toast: () => undefined }));
// Ready and not supervised (both forms run their real gates over it), as corpus13's world.
jest.mock('@/hooks/useSupervisionState', () => ({
  useSupervisionState: () => ({
    isSupervised: false,
    restrictions: {},
    ready: true,
    supervised: false,
    isError: false,
    refetch: async () => undefined,
  }),
}));
// FlashList ships ESM the unit config does not transform: React Native's FlatList stands in.
jest.mock('@shopify/flash-list', () => {
  const { FlatList } = jest.requireActual<typeof import('react-native')>('react-native');
  return { __esModule: true, FlashList: FlatList, AnimatedFlashList: FlatList };
});
jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true,
  default: { getItem: async () => null, setItem: async () => undefined, removeItem: async () => undefined },
}));
// The web view's native module is not in Jest: a host of its name (embeds draw it, no page loads).
jest.mock('react-native-webview', () => ({ __esModule: true, WebView: 'WebView', default: 'WebView' }));
jest.mock('@/services/socketService', () => ({
  // A request (`getPresence`) answers "no"; the rest (`on`, `emit`) do nothing and give an unsubscribe.
  socketService: new Proxy({}, { get: (_, name) => (String(name).startsWith('get') ? () => Promise.resolve(false) : () => () => undefined) }),
}));

type Json = TestRenderer.ReactTestRendererJSON;
function plain(value: unknown): string {
  const seen = new WeakSet<object>();
  return JSON.stringify(value, (_key, v: unknown) => {
    if (typeof v === 'function') return undefined;
    if (v === null || typeof v !== 'object') return v;
    if ('$$typeof' in v) return '[react]';
    const proto = Object.getPrototypeOf(v);
    if (proto !== Object.prototype && proto !== Array.prototype && proto !== null)
      return `[${(v as object).constructor?.name ?? 'object'}]`;
    if (seen.has(v)) return '[cycle]';
    seen.add(v);
    return v;
  });
}
function lines(node: Json | Json[] | string | null, depth = 0, out: string[] = []): string[] {
  if (node == null) return out;
  if (Array.isArray(node)) {
    for (const child of node) lines(child, depth, out);
    return out;
  }
  const pad = '  '.repeat(depth);
  if (typeof node === 'string') {
    out.push(`${pad}"${node}"`);
    return out;
  }
  const props: Record<string, unknown> = {};
  for (const key of Object.keys(node.props).sort()) {
    const value = node.props[key];
    if (typeof value === 'function' || value === undefined) continue;
    props[key] = key === 'style' ? StyleSheet.flatten(value) : value;
  }
  out.push(`${pad}<${node.type} ${plain(props).replace(/-r[0-9a-z]+(?=[-"])/g, '-r·')}>`);
  const children: (Json | string)[] = [];
  for (const child of (node.children ?? []) as (Json | string)[]) {
    const last = children[children.length - 1];
    if (typeof child === 'string' && typeof last === 'string') children[children.length - 1] = last + child;
    else children.push(child);
  }
  for (const child of children) lines(child, depth + 1, out);
  return out;
}
async function draw(element: () => ReactElement): Promise<string[]> {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  let renderer!: TestRenderer.ReactTestRenderer;
  await act(async () => {
    renderer = TestRenderer.create(
      <GestureHandlerRootView>
        <SafeAreaProvider initialMetrics={SAFE_AREA}>
        <BloomProvider fonts={false} haptics={false} defaultMode="light">
          <QueryClientProvider client={queryClient}>
            <I18nextProvider i18n={appI18n}>
              <MentionSettingsContext.Provider value={settings}>{element()}</MentionSettingsContext.Provider>
            </I18nextProvider>
          </QueryClientProvider>
        </BloomProvider>
        </SafeAreaProvider>
      </GestureHandlerRootView>,
    );
  });
  for (let i = 0; i < 3; i++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
  }
  const drawn = lines(renderer.toJSON());
  act(() => renderer.unmount());
  queryClient.clear();
  return drawn;
}
interface Case {
  file: string;
  name: string;
  bloomName: string;
  ts: () => Record<string, unknown>;
  bloom: () => Record<string, unknown>;
  props: Record<string, unknown>;
}
/** The TS form is a component; the `.bloom` form is a view (a node) or a route's component. */
/** Whether a TS export is a language view (`view(function X …)`): it returns a node when called. */
function isViewFactory(exported: unknown): boolean {
  if (typeof exported !== 'function') return false;
  const text = Function.prototype.toString.call(exported);
  return text.includes('new Node(') || text.includes("Node('view'") || text.includes('new _node.Node(');
}
function element(form: 'ts' | 'bloom', c: Case): ReactElement {
  const mod = form === 'ts' ? c.ts() : c.bloom();
  const exported = (form === 'ts' ? mod[c.name] : (mod[c.bloomName] ?? mod.default)) as unknown;
  if (exported === undefined) throw new Error(`${c.file}: no ${form === 'ts' ? c.name : c.bloomName} in the ${form} form`);
  // A TS form written in the embedded language (`export const X = view(…)`) is a node factory too.
  if (form === 'ts' && !(exported as { $$bloomView?: true }).$$bloomView && !isViewFactory(exported)) return createElement(exported as never, c.props);
  if (typeof exported === 'function') {
    try {
      const node = (exported as (p: unknown) => unknown)(c.props);
      if (isValidElement(node)) return node;
      if (node && typeof node === 'object' && 'kind' in (node as object)) return toElement(node as never) as ReactElement;
    } catch {
      // a component (a route's default): drawn as one
    }
  }
  return createElement(exported as never, c.props);
}
function firstDifference(a: string[], b: string[]): string {
  const at = a.findIndex((line, i) => line !== b[i]);
  const i = at === -1 ? Math.min(a.length, b.length) : at;
  const show = (xs: string[]) => xs.slice(Math.max(0, i - 3), i + 4).join('\n');
  return `line ${i + 1} (ts ${a.length} lines, bloom ${b.length})\n--- ts\n${show(a)}\n--- bloom\n${show(b)}`;
}

beforeAll(async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  await initializeI18n();
  registerBloomCatalog('en', toBloomCatalog(en));
  preferBloomLocale('en-US');
});
jest.setTimeout(60_000);

const CASES: Case[] = [
__CASES__
];

describe.each(CASES.map((c) => [c.file, c] as const))('%s', (_file, c) => {
  it('draws the same host tree as the TypeScript', async () => {
    const ts = await draw(() => element('ts', c));
    const bloom = await draw(() => element('bloom', c));
    if (process.env.PROOF_DUMP) console.log(`${c.file}\n${ts.join('\n')}\n=====\n${bloom.join('\n')}`);
    // Vacuity floor: the root, the providers' host view and something the file drew.
    expect(ts.length).toBeGreaterThan(2);
    if (ts.join('\n') !== bloom.join('\n')) throw new Error(firstDifference(ts, bloom));
  });
});
'''
# Eight cases a file: a case that crashes its worker (a stack-deep render) takes only its chunk.
for i in range(0, len(cases), 8):
    open(f'{OUT}/all{i // 8:02d}.test.tsx', 'w').write(HARNESS.replace('__CASES__', '\n'.join(cases[i:i + 8])))
json.dump(skipped, open(f'{L}/allcases-skipped.json', 'w'), indent=1)
print(f'cases {len(cases)}, skipped {len(skipped)}')
