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
        (r'export function ([A-Z]\w*)\s*(?:<[^>]*>)?\s*\(', None),
        # lang-render-1: `export const X: React.FC = () =>` (BannerSection, RoomsListSkeleton).
        (r'export const ([A-Z]\w*)\s*:\s*(?:React\.)?(?:FC|FunctionComponent)\b', None),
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
    m = re.search(r'(?:interface\s+%s\s*(?:<[^{]*?>)?\s*(?:extends[^{]*)?\{|type\s+%s\s*(?:<[^=]*?>)?\s*=\s*\{)' % (ty, ty), src)
    if not m:
        return None
    i, depth, j = m.end(), 1, m.end()
    while j < len(src) and depth:
        depth += {'{': 1, '}': -1}.get(src[j], 0)
        j += 1
    body = src[i:j - 1]
    # top-level members only
    out, depth, cur = [], 0, ''
    for k, ch in enumerate(body):
        if ch in '{(<[':
            depth += 1
        elif ch in '})]' or (ch == '>' and body[k - 1:k] != '='):
            # lang-render-1: the `>` of an arrow type (`(x: T) => U`) closes nothing; counted, it
            # merged every later field into the arrow's (NotificationsList lost 5 required props).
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
            continue
        # A method signature (`onPick(value: T): void`) is a function member (lang-render-1: it was dropped).
        mm = re.match(r'([A-Za-z_]\w*)(\??)\s*\((.*)\)\s*:\s*(.+)$', line, re.S)
        if mm:
            fields.append((mm.group(1), mm.group(2) == '?', f'({mm.group(3)}) => {mm.group(4).strip()}'))
    return fields


def value(ty):
    t = re.sub(r'\s+', ' ', ty.replace('readonly ', '')).strip()
    # `T | null` / `T | undefined`: T's value (a top-level union only).
    parts = [x.strip() for x in t.split('|')] if '=>' not in t and '{' not in t and '<' not in t else [t]
    if len(parts) > 1 and any(x in ('null', 'undefined') for x in parts):
        rest = [x for x in parts if x not in ('null', 'undefined')]
        # lang-render-1: `null`/`undefined` is itself a value of the union when the rest has none.
        v = value(' | '.join(rest)) if rest else None
        return v if v is not None else ('null' if 'null' in parts else 'undefined')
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
    if re.search(r'\b(ReactElement|JSX\.Element)\b', t):
        # lang-render-1: a required element (no `| null`, stripped above) is one; `null` is not a
        # value of the type, and the forms differ only in how they treat the invalid value.
        return "createElement(Text, null, 'x')"
    if re.search(r'\bReactNode\b', t):
        return 'null'
    return None


class _Sig:
    def __init__(self, text):
        self.text = text

    def group(self, _):
        return self.text


def balanced_params(src, fn):
    """The parameter list of `function fn(…)`, parentheses balanced (lang-render-1: the old
    `[^)]*` stopped at a callback member's `)`, ExperienceEmployerField, CheckoutPreviewControls)."""
    m = re.search(r'function\s+%s\s*(?:<[^>]*>)?\s*\(' % fn, src)
    if not m:
        return None
    i, depth = m.end(), 1
    j = i
    while j < len(src) and depth:
        depth += {'(': 1, ')': -1}.get(src[j], 0)
        j += 1
    return _Sig(src[i:j - 1].strip())


def imported_members(src, ty, path):
    """The members of a props type the file imports (`import type { P } from './types'`)."""
    if path is None:
        return None
    m = re.search(r'import\s+(?:type\s+)?\{[^}]*\b%s\b[^}]*\}\s*from\s*[\'"]([^\'"]+)[\'"]' % ty, src)
    if not m:
        return None
    spec = m.group(1)
    if spec.startswith('@/'):
        base = spec[2:]
    elif spec.startswith('.'):
        base = posixpath.normpath(posixpath.join(posixpath.dirname(path), spec))
    else:
        return None
    for cand in (base + '.ts', base + '.tsx', base + '/index.ts', base + '/index.tsx', base):
        other = head(cand)
        if other:
            return members(other, ty)
    return None


def alias_of(src, name, path, depth=0):
    """`type Name = …` in the file or the module it imports Name from (lang-render-1)."""
    m = re.search(r'(?:^|\n)\s*(?:export\s+)?type\s+%s\s*=\s*([^;]+);' % name, src)
    if m:
        return m.group(1).strip()
    if depth > 1 or path is None:
        return None
    im = re.search(r'import\s+(?:type\s+)?\{[^}]*\b%s\b[^}]*\}\s*from\s*[\'"]([^\'"]+)[\'"]' % name, src)
    if not im:
        return None
    spec = im.group(1)
    if spec.startswith('@/'):
        base = spec[2:]
    elif spec.startswith('.'):
        base = posixpath.normpath(posixpath.join(posixpath.dirname(path), spec))
    else:
        return None
    for cand in (base + '.ts', base + '.tsx', base + '/index.ts', base + '/index.tsx'):
        other = head(cand)
        if other:
            return alias_of(other, name, cand, depth + 1)
    return None


def props_of(src, fn, path=None):
    if fn is None:
        return {}, []
    m = balanced_params(src, fn)
    fc = None
    if not m:
        # lang-render-1: `const X: React.FC<P> = ({ … }) =>` and `const X = ({ … }: P) =>`. The
        # case was drawn with no props at all when neither matched (PostLanguageSheet,
        # SourcesSheet, JobApplicationDetailSheet, PostPreviewSurface).
        fc = re.search(r'const\s+%s\s*:\s*(?:React\.)?(?:FC|FunctionComponent)<\s*([A-Z]\w*)\s*>\s*=\s*\(' % fn, src)
        m = fc or re.search(r'const\s+%s\s*=\s*(?:memo\(|React\.memo\()?\s*\(\s*(\{.*?\}\s*:\s*[A-Z]\w*)\s*\)\s*(?::[^=]*)?=>' % fn, src, re.S)
        # `const X: React.FC = () =>`: no props.
        if not m and re.search(r'const\s+%s\s*:\s*(?:React\.)?(?:FC|FunctionComponent)\s*=\s*\(\s*\)' % fn, src):
            return {}, []
        if not m:
            if re.search(r'const\s+%s\s*[:=]' % fn, src):
                return None, ['props signature not found']
            return {}, []
    if fc:
        sig = ': ' + fc.group(1)
    elif not m.group(1).strip():
        return {}, []
    else:
        sig = m.group(1)
    tm = re.search(r':\s*([A-Z]\w*)(?:<[^<>]*>)?\s*$', sig.strip())
    if not tm:
        lit = re.search(r':\s*\{(.*)\}\s*$', sig, re.S)
        if not lit:
            return None, ['props type']
        fields = members('interface __P {' + lit.group(1) + '}', '__P')
    else:
        fields = members(src, tm.group(1))
        if fields is None:
            fields = imported_members(src, tm.group(1), path)
        if fields is None:
            return None, [f'props type {tm.group(1)} (imported)']
    props, missing = {}, []
    for name, optional, ty in fields:
        if optional:
            continue
        v = value(ty)
        if v is None and re.fullmatch(r'[A-Z]\w*', ty.strip()):
            # A named alias of a value type (`CurrencyCode`, `CheckoutScenario`): its first value.
            target = alias_of(src, ty.strip(), path)
            v = value(target) if target else None
        if v is None:
            missing.append(f'{name}: {ty[:40]}')
        else:
            props[name] = v
    return props, missing


os.makedirs(f'{OUT}/ts', exist_ok=True)
cases, skipped = [], {}
# Hand fixtures: props a case needs to draw anything (the TS form drew nothing with the generated ones).
FIXTURES = {
    'components/PresenceIndicator.tsx': {'userId': "'x'", 'showOffline': 'true'},
    # lang-render-1: a post of the feed row-cost fixtures (the PostItem proof's), and an application.
    'components/Compose/PostPreviewSurface.tsx': {
        'post': "require('@/components/Feed/__perf__/fixtures').makeRow('text', 'case-post')"},
    'components/Jobs/JobCurrencyField.tsx': {'value': "'EUR'"},
    # A week's account insights (services/insightsService.ts's AccountInsights), fixed dates.
    'components/insights/WeeklyRecapContent.tsx': {'stats': (
        "{ period: { startDate: '2026-11-16T00:00:00.000Z', endDate: '2026-11-22T23:59:59.000Z', days: 7 }, "
        "overview: { totalPosts: 6, totalViews: 1240, totalInteractions: 87, engagementRate: 7.0, averageEngagementPerPost: 14.5 }, "
        "interactions: { likes: 60, replies: 12, boosts: 10, shares: 5 }, "
        "dailyBreakdown: [{ date: '2026-11-16', views: 300, likes: 20, replies: 4, boosts: 3, interactions: 27 }], "
        "topPosts: [], postsByType: { text: 4, image: 2 } }")},
    'components/Feed/interstitials/InterstitialShell.tsx': {'seeMoreHref': "'/explore'", 'report': '() => undefined'},
    # A cell's look, as the attachments row passes one (a frame, PostAttachmentEvent's shape).
    'components/Post/Attachments/PostAttachmentPoll.tsx': {
        'look': "require('@oxy.so/bloom-language').defineModifier((v) => v.frame({ width: '200' }))"},
    'components/suggestions/SuggestedUserCard.tsx': {
        'user': "{ id: 'person-1', username: 'ada', name: { displayName: 'Ada' } }"},
    # The follow button the profile screen hands in: drawn the same (nothing) in both forms.
    'components/Profile/ProfileHeader.tsx': {'FollowButtonComponent': '() => null'},
    'components/Jobs/JobApplicationDetailSheet.tsx': {
        'application': "{ id: 'application-1', jobId: 'x', applicantOxyUserId: 'person-1', displayName: 'Ada', "
                       "status: 'new', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' }"},
}

# Cases the harness cannot draw yet in either form, with what each needs (lang-render-1).
NEEDS = {
    # DeckColumnHeaderActions reads `usePanelNavigation()`, which only a deck panel's
    # PanelNavigation provides (its context is not exported): the TS form throws too.
    'components/deck/DeckColumn.tsx': "a deck panel's navigation (usePanelNavigation)",
    # `useAppShell()` (app-shell/hooks, not the stand-in) throws outside the app's real AppShell.
    'components/navigation/MentionHomeHeader.tsx': 'the app shell (useAppShell)',
    # `useAccountColorSave` is real account-colour logic the signed-out services mock does not model.
    'components/settings/pages/edit-profile.tsx': "useAccountColorSave's signed-out value",
    # `useFollow` (through useFederatedFollowSync) is real follow-state logic the mock does not model.
    'components/Profile/ProfileHeader.tsx': "useFollow's signed-out value",
    # TabView draws expo-router's NativeTabs, which needs the router's own route context (its
    # Jest render throws "No filename found" in both forms).
    'app/(app)/(tabs)/_layout.tsx': "expo-router's route context (NativeTabs)",
}

# Modules with no view (lang-render-1): their exports compared, the same inputs in both forms.
# 'exports' compares every runtime export: plain values by value, a ViewModifier by the host tree
# of one view it modifies. A function export is called with the arguments given here; a node it
# returns is drawn, any other result compared by value; 'hook' calls it inside a component.
VALUES = {
    'components/Compose/composeLayout.ts': {
        'cardRemoveControl': ('call', '[() => undefined]'),
        'timelineLineAbove': ('call', '[]'), 'timelineLineBelow': ('call', '[]')},
    'components/Post/postContextRowLayout.ts': {},
    'components/Post/PostLocation.tsx': {
        'postLocation': ('call', "[{ type: 'Point', coordinates: [2.1734, 41.3851] }]")},
    'components/settings/useOxyIdentityRows.tsx': {
        'useOxyIdentityRows': ('hook', '[{ full: true }]')},
}
value_cases = []


def value_case(f, src):
    name = flat(f)
    open(f'{OUT}/ts/{name}.tsx', 'w').write(
        f'// DEV ONLY: HEAD\'s {f}, relative imports as @/ paths (value case, lang-render-1).\n'
        + subpath_imports(absolute_imports(src, f)))
    m = re.sub(r'\.(tsx|ts)$', '', f)
    calls = ', '.join(f'{k}: [{json.dumps(kind)}, () => {args}]' for k, (kind, args) in VALUES[f].items())
    return (f"  {{ file: {json.dumps(f)}, ts: () => require('./ts/{name}'), "
            f"bloom: () => require('@/{m}.bloom'), calls: {{ {calls} }} }},")


for f in files:
    if f in NEEDS:
        skipped[f] = 'needs fixture: ' + NEEDS[f]
        continue
    src = head(f)
    exp, fn = export_of(src)
    if not exp:
        if f in VALUES:
            value_cases.append(value_case(f, src))
            continue
        skipped[f] = 'no view export'
        continue
    props, missing = props_of(src, fn, f)
    fixture = FIXTURES.get(f, {})
    # A fixture fills the props the generator could not (lang-render-1: the generated ones stay).
    missing = [m for m in missing if m.split(':')[0] not in fixture]
    if props is None or missing:
        skipped[f] = 'needs fixture: ' + ', '.join(missing or ['props'])
        continue
    props = {**props, **fixture}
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
import { StyleSheet, Text } from 'react-native';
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
  // Signed out, as OxyContext gives it: no account languages, the device's locale (the harness's
  // `preferBloomLocale('en-US')`), ready (lang-render-1).
  const signedOut = {
    isAuthenticated: false,
    user: null,
    isReady: true,
    currentLanguage: 'en-US',
    currentLanguages: [] as string[],
    isLanguageReady: true,
  };
  const record = (arg: unknown) => ({
    status: arg ? 'loading' : 'idle',
    fetchStatus: arg ? 'fetching' : 'idle',
    error: null,
    value: undefined,
    isLoading: Boolean(arg),
    isFetching: Boolean(arg),
    refresh: () => Promise.resolve(),
  });
  const call: unknown = new Proxy(() => Promise.resolve(undefined), { get: () => call });
  // Every other export: a hook or function answering nothing (the real module loads Oxy's ESM core).
  const known: Record<string, unknown> = {
    __esModule: true,
    useAuth: () => ({ ...signedOut, oxyServices: call }),
    useOxy: () => ({ ...signedOut, oxyServices: call }),
    // A person read (`@oxy.so/bloom-data`'s `useRecord`): skipped with no handle, else loading (signed
    // out, no service call answers). The real hook's shape; `() => undefined` crashed both forms.
    useUserByUsername: (name: unknown) => record(name),
    useUserById: (id: unknown) => record(id),
    // The SDK's person entity itself (bloom-data's `entity('user', …)`), which app reads
    // (`useCachedUserSnapshot`) look up in the store: the real definition, not a stand-in.
    User: jest.requireActual('../../../../../node_modules/@oxy.so/services/lib/commonjs/ui/data/user.js').User,
  };
  return new Proxy(known, { get: (t, k) => (k in t ? t[k as string] : () => undefined) });
});
jest.mock('@oxy.so/bloom/toast', () => ({ toast: () => undefined }));
// Gesture Handler's own Jest module (its jestSetup.js): Jest has no native gesture module, and Bloom's
// pressables configure handlers on it in both forms (ThreadSortGroup, ReplyPreferencesSheet).
jest.mock('react-native-gesture-handler/src/RNGestureHandlerModule', () =>
  jest.requireActual('react-native-gesture-handler/src/mocks/module'),
);
jest.mock('react-native-gesture-handler/lib/module/RNGestureHandlerModule', () =>
  jest.requireActual('react-native-gesture-handler/lib/module/mocks/module'),
);
// The tab-pager stand-in (test-support/bloomTabPager.js) answers as a pager with no pages; Bloom's
// newer `useTabPagerActions` (tab-pager/context.ts) is that pager's actions.
jest.mock('@oxy.so/bloom/tab-pager', () => {
  const stub = jest.requireActual('@oxy.so/bloom/tab-pager');
  const { pages, progress, chromeProgress, selectTab, leaveTab, selectDestination } = stub.useTabPager();
  const actions = { pages, progress, chromeProgress, selectTab, leaveTab, selectDestination };
  return { ...stub, useTabPagerActions: () => actions };
});
// The app-shell stand-in (test-support/bloomAppShell.js) has only AppShell: outside a panel, Bloom's
// `useAppShellPanel` is its OUTSIDE_PANEL value (app-shell/context.ts).
jest.mock('@oxy.so/bloom/app-shell', () => ({
  ...jest.requireActual('@oxy.so/bloom/app-shell'),
  useAppShellPanel: () => ({ alone: false, framed: false, visibilityReady: true }),
}));
// No native audio in Jest: drawing never plays; a play would fail loudly here.
jest.mock('expo-audio', () => ({
  createAudioPlayer: () => {
    throw new Error('render harness: no audio player');
  },
  setAudioModeAsync: async () => undefined,
}));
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
  // lang-render-1: an animation still running (an insights bar growing to its width) is a snapshot
  // of wall time, not of the view: wait until the tree holds still across 100ms (at most 3s).
  let drawn = lines(renderer.toJSON());
  for (let i = 0; i < 30; i++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 100));
    });
    const next = lines(renderer.toJSON());
    if (next.join('\n') === drawn.join('\n')) break;
    drawn = next;
  }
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
function DrawnTs({ fn, props }: { fn: (p: unknown) => unknown; props: unknown }): ReactNode {
  const out = fn(props);
  return out && typeof out === 'object' && 'kind' in out && 'modifiers' in out ? toElement(out as never) : (out as ReactNode);
}
function element(form: 'ts' | 'bloom', c: Case): ReactElement {
  const mod = form === 'ts' ? c.ts() : c.bloom();
  const exported = (form === 'ts' ? mod[c.name] : (mod[c.bloomName] ?? mod.default)) as unknown;
  if (exported === undefined) throw new Error(`${c.file}: no ${form === 'ts' ? c.name : c.bloomName} in the ${form} form`);
  // A TS form written in the embedded language (`export const X = view(…)`) is a node factory too.
  // A plain TS function is called inside a component's render, as its JSX or node importers use it:
  // a component draws its element, a function returning a node (`PostAttachmentRoom`, called by
  // PostItem as `PostAttachmentRoom({ … })`) draws that node (lang-render-1).
  if (form === 'ts' && !(exported as { $$bloomView?: true }).$$bloomView && !isViewFactory(exported)) {
    const fn = exported as { prototype?: { isReactComponent?: unknown } };
    if (typeof exported !== 'function' || fn.prototype?.isReactComponent) return createElement(exported as never, c.props);
    return createElement(DrawnTs, { fn: exported as (p: unknown) => unknown, props: c.props });
  }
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
VALUE_HARNESS = HARNESS.split('interface Case {')[0] + r'''import { Text as LText, VStack as LVStack } from '@oxy.so/bloom-language';

/** A module with no view: each runtime export of the TS form against the Bloom form's (lang-render-1). */
interface ValueCase {
  file: string;
  ts: () => Record<string, unknown>;
  bloom: () => Record<string, unknown>;
  calls: Record<string, ['call' | 'hook', () => unknown[]]>;
}
function isModifier(v: unknown): boolean {
  return !!v && typeof v === 'object' && (v as object).constructor?.name === 'ViewModifier';
}
function isNode(v: unknown): boolean {
  return !!v && typeof v === 'object' && 'kind' in (v as object) && 'modifiers' in (v as object);
}
/** What an export is, as lines: a value by value, a modifier or a node by what it draws. */
async function shown(v: unknown): Promise<string[]> {
  if (isModifier(v)) return draw(() => toElement(LVStack(LText('x')).modifier(v as never)) as ReactElement);
  if (isNode(v)) return draw(() => toElement(v as never) as ReactElement);
  if (isValidElement(v)) return draw(() => v as ReactElement);
  // A token's `key` is its registration's sequence number in this process (`@7`): two definitions
  // of the same tokens get different ones, as the drawn trees' generated `-r…` ids are masked.
  return [(plain(v) ?? String(v)).replace(/"key":"@\d+"/g, '"key":"@·"')];
}
async function result(mod: Record<string, unknown>, key: string, how: ['call' | 'hook', () => unknown[]]): Promise<string[]> {
  const fn = mod[key] as (...a: unknown[]) => unknown;
  if (typeof fn !== 'function') throw new Error(`${key} is not a function`);
  if (how[0] === 'call') return shown(fn(...how[1]()));
  let out: unknown;
  function Probe(): null {
    out = fn(...how[1]());
    return null;
  }
  await draw(() => createElement(Probe));
  return shown(out);
}
beforeAll(async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  await initializeI18n();
  registerBloomCatalog('en', toBloomCatalog(en));
  preferBloomLocale('en-US');
});
jest.setTimeout(60_000);

const VALUE_CASES: ValueCase[] = [
__CASES__
];

describe.each(VALUE_CASES.map((c) => [c.file, c] as const))('%s', (_file, c) => {
  it('gives the same values as the TypeScript', async () => {
    const ts = c.ts();
    const bloom = c.bloom();
    const keys = Object.keys(ts).filter((k) => k !== '__esModule' && k !== 'default');
    // Vacuity floor: the module exports something to compare.
    expect(keys.length).toBeGreaterThan(0);
    for (const key of keys) {
      if (!(key in bloom)) throw new Error(`${c.file}: no ${key} in the bloom form`);
      const how = c.calls[key];
      if (!how && typeof ts[key] === 'function') throw new Error(`${c.file}: ${key} is a function with no call given`);
      const a = how ? await result(ts, key, how) : await shown(ts[key]);
      const b = how ? await result(bloom, key, how) : await shown(bloom[key]);
      if (process.env.PROOF_DUMP) console.log(`${c.file} ${key}\n${a.join('\n')}\n=====\n${b.join('\n')}`);
      if (a.join('\n') !== b.join('\n')) throw new Error(`${key}: ` + firstDifference(a, b));
    }
  });
});
'''
if value_cases:
    body = VALUE_HARNESS.replace('__CASES__', '\n'.join(value_cases))
    # firstDifference lives after `interface Case` in HARNESS: carried over.
    fd = HARNESS[HARNESS.index('function firstDifference'):HARNESS.index('beforeAll(')]
    open(f'{OUT}/allvalues.test.tsx', 'w').write(body.replace('beforeAll(async', fd + 'beforeAll(async', 1))
# Eight cases a file: a case that crashes its worker (a stack-deep render) takes only its chunk.
for i in range(0, len(cases), 8):
    open(f'{OUT}/all{i // 8:02d}.test.tsx', 'w').write(HARNESS.replace('__CASES__', '\n'.join(cases[i:i + 8])))
# The render cases' Jest config: the unit config, plus what these files load that no unit suite
# draws whole (lang-render-1): Gemie's SDK ships TS source (MentionHomeHeader), and `lazy(() =>
# import(…))` runs in Jest's VM through the dynamic-import transform the unit config gives a few
# files (LazyInsightsView). Both forms load the same modules through it.
open(f'{OUT}/jest.render.config.js', 'w').write(r'''const path = require('path');
const root = path.resolve(__dirname, '../../..');
const base = require(path.join(root, 'package.json')).jest;
module.exports = {
  ...base,
  rootDir: root,
  transform: {
    ...base.transform,
    '\\.[jt]sx?$': '<rootDir>/test-support/hlsPlaybackTransform.js',
  },
  transformIgnorePatterns: [
    base.transformIgnorePatterns[0].replace('(?!(', '(?!(@gemies|'),
    ...base.transformIgnorePatterns.slice(1),
  ],
};
''')
json.dump(skipped, open(f'{L}/allcases-skipped.json', 'w'), indent=1)
print(f'cases {len(cases)}, skipped {len(skipped)}')
