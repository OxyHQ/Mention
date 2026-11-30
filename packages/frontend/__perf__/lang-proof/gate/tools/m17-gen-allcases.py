# gen-allcases.py <files.json-key-list> : render cases for migrated files no suite imports.
# Writes the overlay m17/allcases/packages/frontend/__perf__/lang-proof/all/: a TS copy of each
# file (HEAD's source, relative imports as @/ paths; `--write` then points its imports at the
# written modules, as it does every TS module) and all.perf.tsx, which draws both forms with
# the same generated props under Mention's providers and compares the host trees.
import json, os, re, subprocess, sys, posixpath

L = '/home/nate/.local/share/bloom-lang/m17'
# HARNESS: the Mention worktree the cases are drawn in (as the round scripts take it); RENDER_DIR:
# where the overlay (allcases/) and allcases-skipped.json are written (lang-mention-render-2).
HARNESS = os.environ.get('HARNESS', '/home/nate/Oxy/Mention/.worktrees/bloom-lang-postitem')
R = os.environ.get('RENDER_DIR', L)
FE = f'{HARNESS}/packages/frontend'
OUT = f'{R}/allcases/__perf__/lang-proof/all'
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
        # `const X: React.FC = () =>`, and `const X = () =>` (lang-mention-render-2: LiveRoomsScreen): no props.
        if not m and re.search(r'const\s+%s\s*:\s*(?:React\.)?(?:FC|FunctionComponent)\s*=\s*\(\s*\)' % fn, src):
            return {}, []
        if not m and re.search(r'const\s+%s\s*=\s*(?:memo\(|React\.memo\()?\s*\(\s*\)\s*(?::[^=]*)?=>' % fn, src):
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
# A case no longer generated leaves no file behind (lang-mention-render-2).
for old in os.listdir(OUT):
    if old.endswith('.test.tsx'):
        os.remove(f'{OUT}/{old}')
cases, skipped, own = [], {}, []
# Hand fixtures: props a case needs to draw anything (the TS form drew nothing with the generated ones).
FIXTURES = {
    'components/PresenceIndicator.tsx': {'userId': "'x'", 'showOffline': 'true'},
    # lang-render-1: a post of the feed row-cost fixtures (the PostItem proof's), and an application.
    'components/Compose/PostPreviewSurface.tsx': {
        'post': "require('@/components/Feed/__perf__/fixtures').makeRow('text', 'case-post')"},
    'components/Jobs/JobCurrencyField.tsx': {'value': "'EUR'"},
    # Plus's monthly offer, charged in USD (lib/payments/plusCheckout's PlusOffer price).
    'components/payments/PlusDisplayEstimate.tsx': {'price': "{ currency: 'USD', amountMinorUnits: 800, interval: 'month' }"},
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
    'components/Profile/ProfileHeader.tsx': {'FollowButtonComponent': '() => null', 'username': "'ada'",
                                             # A served avatar: Jest's asset transform gives the bundled default no URI.
                                             'avatarUri': "'https://example.com/ada.png'",
                                             'profileId': "'person-1'", 'isFollowing': 'false'},
    # lang-mention-render-2: the composing organisation (@oxy.so/core's AccountNode), owned by the viewer.
    'components/Compose/JobPickerSheet.tsx': {'employer': (
        "{ accountId: 'org-1', kind: 'organization', parentAccountId: null, relationship: 'owner', "
        "callerMembership: null, account: { id: 'org-1', username: 'acme', name: { displayName: 'Acme' } } }")},
    # A person's profile (hooks/useProfileData's ProfileData): a bio past the 200-character
    # collapse with a link in it, a link, a location and a join date.
    'components/Profile/ProfileContent.tsx': {'profileData': (
        "{ id: 'person-1', username: 'ada', kind: 'personal', name: { first: 'Ada', last: 'Lovelace', displayName: 'Ada Lovelace' }, "
        "bio: 'Writing about the analytical engine, notes on Bernoulli numbers and the poetry of science. ' + "
        "'Ask me about looms, cards and why a machine might compose music one day. More at https://example.com/ada and in the notes.', "
        "createdAt: '2024-03-01T00:00:00.000Z', postsCount: 12, boostsCount: 3, repliesCount: 5, "
        "primaryLocation: 'London', links: ['https://ada.example'], design: { displayName: 'Ada Lovelace' } }")},
    # lang-mention-render-2: what each of these draws only when given it (they drew nothing).
    'components/Profile/ProfileMeta.tsx': {'location': "'London'", 'createdAt': "'2024-03-01T00:00:00.000Z'",
                                           'aboutHref': "'/@ada/about'"},
    'components/Profile/ProfileCommunities.tsx': {'communities': (
        "[{ id: 'community-1', name: 'Cartographers', description: 'Maps and the people who draw them', memberCount: 1280 }, "
        "{ id: 'community-2', name: 'Night walks', memberCount: 42 }]")},
    'components/Compose/QuoteCard.tsx': {'post': "require('@/components/Feed/__perf__/fixtures').makeRow('text', 'case-quote')"},
    'components/Compose/PublishAsDialog.tsx': {'open': 'true', 'selectedOxyUserId': 'null'},
    # A name in a post: on a device with no hovering pointer, the target alone.
    'components/ProfileHoverCard/index.web.tsx': {'username': "'ada'", 'children': "createElement(Text, null, '@ada')"},
    'components/Profile/FollowedByRow.tsx': {'profileId': "'person-1'", 'username': "'ada'"},
    'components/Jobs/JobApplicationDetailSheet.tsx': {
        'application': "{ id: 'application-1', jobId: 'x', applicantOxyUserId: 'person-1', displayName: 'Ada', "
                       "status: 'new', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' }"},
}

# Cases the harness cannot draw yet in either form, with what each needs (lang-render-1).
NEEDS = {
    # lang-mention-render-2: `if (Platform.OS !== 'web') return null`; a native render draws nothing
    # in both forms by design. It needs the web render pass, not a fixture.
    'components/KeyboardShortcutsModal.tsx': 'the web (it draws nothing on native)',
    # DeckColumnHeaderActions reads `usePanelNavigation()`, which only a deck panel's
    # PanelNavigation provides (its context is not exported): the TS form throws too.
}

# Cases drawn in a setting of their own (lang-mention-render-2):
# - 'parts': the file's views drawn together, each [export, props] (the file's own forms of each);
# - 'wrap': what the drawn parts sit in, an expression `(el) => element` (both forms alike);
# - 'mocks' / 'services': module mocks and services-mock entries for this case alone: the case
#   gets a test file of its own, so no other case meets them.
SVC = '../../../../../node_modules/@oxy.so/services/lib/commonjs/ui'
# A signed-in viewer (lang-mention-render-2): the services mock's useAuth/useOxy while a case draws.
VIEWER = ("{ isAuthenticated: true, isReady: true, canUsePrivateApi: true, currentLanguage: 'en-US', currentLanguages: [], "
          "isLanguageReady: true, user: { id: 'viewer-1', username: 'grace', name: { displayName: 'Grace Hopper' } } }")
# People as the SDK's `User` (served avatars: Jest gives a bundled one no URI).
PEOPLE = ("[{ id: 'person-2', username: 'alan', name: { displayName: 'Alan Turing' }, avatar: 'https://example.com/alan.png' }, "
          "{ id: 'person-3', username: 'katherine', name: { displayName: 'Katherine Johnson' }, avatar: 'https://example.com/katherine.png' }]")
# Recommendations as the app caches them (hooks/useRecommendations): the default filters, then a page
# of people under the key those filters give. Signed out the viewer key is `anon`.
RECOMMENDED = ("[{ id: 'person-2', username: 'alan', name: { displayName: 'Alan Turing' }, avatar: 'https://example.com/alan.png', bio: 'Computing machinery' }, "
               "{ id: 'person-3', username: 'katherine', name: { displayName: 'Katherine Johnson' }, avatar: 'https://example.com/katherine.png' }, "
               "{ id: 'person-4', username: 'grace', name: { displayName: 'Grace Hopper' }, avatar: 'https://example.com/grace.png', verified: true }]")
SEED_RECOMMENDATIONS = (
    "(qc: QueryClient) => { const keys = require('@/lib/viewerQueryKeys').viewerQueryKeys; "
    "const filters = require('@/lib/recommendationFilters').DEFAULT_RECOMMENDATION_FILTERS; "
    "const csv = require('@/lib/recommendations').deriveExcludeTypes(filters).join(','); "
    "qc.setQueryData(keys.recommendationFilters('anon'), filters); "
    f"qc.setQueryData(keys.recommendations('anon', csv), {RECOMMENDED}); }}")
# Something for a view that hands back its children to hand back (lang-mention-render-2).
CHILD = "createElement(Text, null, 'the page')"
# A signed-in viewer in the communities preview (shared-types' COMMUNITY_PREVIEW_HANDLES).
PREVIEW_VIEWER = VIEWER.replace("username: 'grace'", "username: 'oxy'")
SPECIAL = {
    # Its two like styles each draw a RadioIndicator (lang-ship-2's batch 1 checks the count).
    'components/settings/pages/thread-preferences.tsx': {
        'counts': ["{ label: 'RadioIndicator', of: () => require('@oxy.so/bloom/radio-indicator').RadioIndicator, expect: 2 }"]},
    # The bans page behind CommunitiesPreviewGate: signed out (outside the preview, the not-found
    # page) and signed in as a preview account (the page itself).
    'app/(app)/communities/[id]/bans.tsx': {'viewers': ['undefined', PREVIEW_VIEWER]},
    # Each of the file's views, each given children: the providers hand them back, the frame pads
    # them, and the surface, concealed, shows them in place of the video (the feed's video row).
    'components/videos/WatchPlayerSurface.tsx': {
        'parts': [
            ('WatchPlaybackProvider', f"{{ pathname: '/videos', children: {CHILD} }}"),
            ('WatchBrowseRail', f"{{ children: {CHILD} }}"),
            ('WatchVideoRailFrame', f"{{ postId: 'case-watch', children: {CHILD} }}"),
            ('WatchPlayerSurface', "{ video: require('@/components/videos/watchVideo').watchVideo("
                                   "require('@/components/Feed/__perf__/fixtures').makeRow('video', 'case-watch'), null), "
                                   f"focused: true, dockable: false, concealed: true, canContinue: false, children: {CHILD} }}"),
        ],
    },
    'components/widgets/WhoToFollowWidget.tsx': {'seed': SEED_RECOMMENDATIONS},
    'components/suggestions/SuggestedUsers.tsx': {'seed': SEED_RECOMMENDATIONS},
    # Signed in, with two rooms live: Syra's rooms service (lib/syraApi's getLiveRooms) answers them.
    'components/widgets/LiveRoomsWidget.tsx': {
        'viewer': VIEWER,
        'mocks': (
            "jest.mock('@/lib/syraApi', () => ({\n"
            "  ...jest.requireActual('@/lib/syraApi'),\n"
            "  getLiveRooms: async () => [\n"
            "    { _id: 'room-1', title: 'Mapping the night sky', host: 'person-2', type: 'talk', status: 'live', participants: ['person-2', 'person-3'], speakers: ['person-2'], startedAt: '2026-11-29T20:00:00.000Z' },\n"
            "    { _id: 'room-2', title: 'Office hours', host: 'person-3', type: 'stage', status: 'live', participants: ['person-3'], speakers: ['person-3'], startedAt: '2026-11-29T21:00:00.000Z' },\n"
            "  ],\n"
            "}));\n"),
    },
    # Signed in, looking at Ada's profile: two of the people Grace follows follow Ada, of five in all.
    'components/Profile/FollowedByRow.tsx': {
        'viewer': VIEWER,
        'seed': ("(qc: QueryClient) => qc.setQueryData(require('@/lib/viewerQueryKeys').viewerQueryKeys.mutualFollowers('viewer-1', 'person-1'), "
                 f"{{ mutuals: {PEOPLE}, total: 5 }})"),
    },
    # A trend in the current batch (shared-types' TrendTopicResponse): its people, curve and related trends.
    'components/topic/TopicWidgets.tsx': {
        'parts': [('TopicRailWidgets', "{ term: 'cartography' }"), ('TopicInlineWidgets', "{ term: 'cartography' }")],
        'seed': ("(qc: QueryClient) => qc.setQueryData(require('@/lib/viewerQueryKeys').publicQueryKeys.trendTopic('cartography'), "
                 "{ term: 'cartography', displayName: 'Cartography', updatedAt: '2026-11-29T12:00:00.000Z', windowHours: 24, "
                 "volume: 1840, authorCount: 312, momentum: 0.42, series: [3, 5, 8, 13, 21, 18, 25], "
                 "topAuthors: [{ id: 'person-2', username: 'alan', name: { displayName: 'Alan Turing' }, avatar: 'https://example.com/alan.png' }], "
                 "related: [{ term: 'maps', displayName: 'Maps', volume: 920, authorCount: 150, strength: 0.6 }] })"),
    },
    # The tabs group's layout as expo-router draws it (lang-mention-render-2): the layout module of
    # each form as the root `_layout` of an in-memory route tree with one page, in expo-router's
    # own root (its testing context), so NativeTabs has the route context the stand-in lacked.
    'app/(app)/(tabs)/_layout.tsx': {
        'real_expo_router': True,
        # Its pages, as the app's MentionNavigation gives the pager: two with bar items (one with a
        # badge) and one hidden; each a route of the tree.
        'tab_pager': (
            "jest.mock('@oxy.so/bloom/tab-pager', () => {\n"
            "  const stub = jest.requireActual('@oxy.so/bloom/tab-pager');\n"
            "  const pages = [\n"
            "    { name: '(home)', label: 'Home', bar: true },\n"
            "    { name: 'videos', label: 'Videos', bar: true, badge: 3 },\n"
            "    { name: 'settings', label: 'Settings', bar: false },\n"
            "  ];\n"
            "  const pager = { ...stub.useTabPager(), pages };\n"
            "  return { ...stub, useTabPager: () => pager, useTabPagerActions: () => pager };\n"
            "});"),
        'route': ("(layout: never) => { process.env.EXPO_ROUTER_IMPORT_MODE = 'sync'; "
                  "return createElement(require('expo-router/build/ExpoRoot').ExpoRoot, { location: '/', "
                  "context: require('expo-router/build/testing-library/context-stubs').inMemoryContext({ "
                  "_layout: layout, '(home)/index': () => createElement(Text, null, 'home'), "
                  "videos: () => createElement(Text, null, 'videos'), settings: () => createElement(Text, null, 'settings') }) }); }"),
    },
    # A viewer who shows prices in euros (lang-mention-render-2): the SDK's real useDisplayPrice
    # and its formatter (@peable.to/sdk's convertDisplayAmount, core's translator), with the
    # display currency the viewer chose and FairCoin-indexed rates fresh for the next hour.
    'components/payments/PlusDisplayEstimate.tsx': {
        'services': (f"useDisplayPrice: () => jest.requireActual('{SVC}/hooks/useDisplayPrice.js').useDisplayPrice(),\n"),
        'mocks': (
            f"jest.mock('{SVC}/hooks/useDisplayCurrency.js', () => ({{\n"
            "  useDisplayCurrency: () => ({ currency: 'EUR', selectCurrency: () => undefined, isSaving: false, error: null }),\n"
            "}));\n"
            f"jest.mock('{SVC}/context/oxyRuntimeContext.js', () => ({{\n"
            f"  ...jest.requireActual('{SVC}/context/oxyRuntimeContext.js'),\n"
            "  useOxy: () => ({ oxyServices: {}, isAuthenticated: false, user: null }),\n"
            "  useOptionalOxy: () => ({ currentLanguage: 'en-US', isAuthenticated: false, user: null }),\n"
            "}));\n"
            f"jest.mock('{SVC}/data/displayRates.js', () => {{\n"
            "  const { entity, source } = jest.requireActual('@oxy.so/bloom-data');\n"
            "  const now = Date.now();\n"
            "  const at = (ms: number) => new Date(now + ms).toISOString();\n"
            "  // Fresh as the SDK checks them (display.js): FairCoin's observed 10 s ago and good for two\n"
            "  // minutes from then; the ECB reference observed a minute ago and good for its maximum age.\n"
            "  const ecbMaxAge = 4 * 24 * 60 * 60 * 1000;\n"
            "  const rates = {\n"
            "    id: 'faircoin-indexed-price', usdPerFair: '0.25', eurPerFair: '0.23', source: 'faircoin-explorer',\n"
            "    eurReference: { usdPerEur: '1.0870', source: 'ecb', observedAt: at(-60_000), expiresAt: at(-60_000 + ecbMaxAge) },\n"
            "    observedAt: at(-10_000), expiresAt: at(110_000),\n"
            "  };\n"
            "  const DisplayRatesOf = entity('oxy.display-rates', { id: (r: { id: string }) => r.id });\n"
            "  return { DisplayRatesOf, displayRates: source(DisplayRatesOf, { stale: 30_000, gcTime: 0, retry: 0,\n"
            "    key: () => 'faircoin-indexed-price', load: async () => rates }) };\n"
            "});\n"),
    },
    # The home header in Bloom's real AppShell (app-shell/index.ts, not the Jest stand-in the
    # `@oxy.so/bloom/app-shell` mapping gives), with a sidebar: a phone's width makes it a drawer.
    'components/navigation/MentionHomeHeader.tsx': {
        # Alia's sheet provider sits above the shell, as app/_layout.tsx places it.
        'wrap': ("(drawn: ReactElement) => createElement(require('@/context/MentionAskProvider').MentionAskProvider, null, "
                 "createElement(require('../../../../../node_modules/@oxy.so/bloom/src/app-shell/index.ts').AppShell, "
                 "{ drawer: 'reveal', sidebar: { items: [{ key: 'home', label: 'Home', href: '/' }] } }, drawn))"),
    },
    # A deck column as the app's layout places it (app/(app)/_layout.tsx): Bloom's own panel
    # navigation (app-shell/PanelNavigation.tsx), at the panel's source route, around the header
    # actions and the column. Deck 0's source is `explore`.
    'components/deck/DeckColumn.tsx': {
        'parts': [('DeckColumnHeaderActions', "{ panelId: 'deck-0' }"), ('DeckColumn', "{ panelId: 'deck-0' }")],
        'wrap': ("(drawn: ReactElement) => createElement(require('../../../../../node_modules/@oxy.so/bloom/src/app-shell/PanelNavigation').PanelNavigation, "
                 "{ id: 'deck-0', active: true, options: { initialEntries: [{ key: 'root', "
                 "...require('@/components/deck/deckSettings').deckRouteForSource('explore') }], render: () => drawn } })"),
    },
}

# Modules with no view (lang-render-1): their exports compared, the same inputs in both forms.
# 'exports' compares every runtime export: plain values by value, a ViewModifier by the host tree
# of one view it modifies. A function export is called with the arguments given here; a node it
# returns is drawn, any other result compared by value; 'hook' calls it inside a component.
# The post may show its insights, which the menu's first row opens (a prop the row hands in).
POST_MENU_PROPS = ("{ post: { ...require('@/components/Feed/__perf__/fixtures').makeRow('text', 'case-post'), "
                   "permissions: { canViewInsights: true } }, isPostDetail: false, "
                   "onOpenArticle: caseLog('openArticle'), onInsights: caseLog('insights') }")
POST_MENU_SERVICES = ("{ t: require('@/components/Feed/postMenuServices').menuTranslations(appI18n.t), viewerId: undefined, "
                      "canUsePrivateApi: false, router: mockRouter, back: undefined, queryClient: new QueryClient(), "
                      "noteHandlers: {}, toggleSave: async () => undefined, communitiesPreview: false }")
VALUES = {
    'components/Compose/composeLayout.ts': {
        'cardRemoveControl': ('call', '[() => undefined]'),
        'timelineLineAbove': ('call', '[]'), 'timelineLineBelow': ('call', '[]')},
    'components/Post/postContextRowLayout.ts': {},
    'components/Post/PostLocation.tsx': {
        'postLocation': ('call', "[{ type: 'Point', coordinates: [2.1734, 41.3851] }]")},
    # A post's ⋯ menu, signed out (lang-mention-render-2): its rows from the services the app
    # binds (postMenuServices' PostMenuServices: this harness's i18n, router and an empty query
    # cache), drawn open; its actions() view resolving them, the Insights row chosen.
    'components/Feed/PostMenu.tsx': {
        'describePostMenu': ('menu', f'[{POST_MENU_PROPS}, {POST_MENU_SERVICES}]'),
        'PostMenuActions': ('actions', f'[{POST_MENU_PROPS}]', "{ rows: 'describePostMenu', choose: 'Insights' }")},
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
    calls = ', '.join(f'{k}: [{json.dumps(v[0])}, () => {v[1]}' + (f', {v[2]}' if len(v) > 2 else '') + ']'
                      for k, v in VALUES[f].items())
    return (f"  {{ file: {json.dumps(f)}, ts: () => require('./ts/{name}'), "
            f"bloom: () => require('@/{m}.bloom'), calls: {{ {calls} }} }},")


# A list file's proof is its behaviour case (alllists.test.tsx, below), not a host tree: Bloom's
# VirtualList and RN's FlatList draw different cells by design (lang-mention-render-2).
LIST_FILES = {
    'components/Compose/LanguagePickerSheet.tsx', 'components/Compose/LanePickerSheet.tsx',
    'components/Compose/CommunityPickerSheet.tsx', 'components/Compose/CommercePickerSheet.tsx',
    'components/Compose/ScheduledPostsList.tsx', 'components/Post/CollaboratorsList.tsx',
    'components/Compose/PodcastPickerSheet.tsx', 'components/Profile/MediaPickerSheet.tsx',
    'components/Compose/DraftsList.tsx',
}
for f in files:
    if f in LIST_FILES:
        continue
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
    sp = SPECIAL.get(f, {})
    extra = ''
    if 'parts' in sp:
        extra += ', parts: [' + ', '.join(f'[{json.dumps(n)}, {pp}]' for n, pp in sp['parts']) + ']'
    if 'wrap' in sp:
        extra += f", wrap: {sp['wrap']}"
    if 'route' in sp:
        extra += f", route: {sp['route']}"
    if 'viewer' in sp:
        extra += f", viewer: {sp['viewer']}"
    if 'counts' in sp:
        extra += f", counts: [{', '.join(sp['counts'])}]"
    if 'viewers' in sp:
        extra += f", viewers: [{', '.join(sp['viewers'])}]"
    if 'seed' in sp:
        extra += f", seed: {sp['seed']}"
    line = (f"  {{ file: {json.dumps(f)}, name: {json.dumps(exp)}, bloomName: {json.dumps(fn or exp)}, ts: () => require('./ts/{name}'), "
            f"bloom: () => require('@/{m}.bloom'), props: {p}{extra} }},")
    if 'mocks' in sp or 'services' in sp or sp.get('real_expo_router'):
        own.append((f, line, sp))
    else:
        cases.append(line)

HARNESS = r'''import type { ReactElement, ReactNode } from 'react';
import { createElement, Fragment, isValidElement } from 'react';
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

/*__CATALOG_IMPORTS__*/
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

/** The router a case's views get; what they ask of it is logged (a list trace reads it). */
const mockRouterLog = (to: string) => (...args: unknown[]) => {
  ((globalThis as { __routerLog?: string[] }).__routerLog ??= []).push(`${to} ${JSON.stringify(args)}`);
};
const mockRouter = {
  push: mockRouterLog('push'),
  back: mockRouterLog('back'),
  replace: mockRouterLog('replace'),
  canGoBack: () => false,
  navigate: mockRouterLog('navigate'),
  setParams: mockRouterLog('setParams'),
  dismiss: mockRouterLog('dismiss'),
};
jest.mock('@/lib/navigation/router', () => ({
  ...jest.requireActual('@/lib/navigation/router'),
  Link: ({ children }: { children: ReactNode }) => children,
  useRouter: () => mockRouter,
  useLocalSearchParams: () => ({}),
  useFocusEffect: () => undefined,
}));
/*__EXPO_ROUTER__*/jest.mock('expo-router', () => ({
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
}));/*__EXPO_ROUTER_END__*/
// Signed out: every Oxy service call resolves to nothing.
jest.mock('@oxy.so/services/ui/client', () => {
  // Signed out, as OxyContext gives it: no account languages, the device's locale (the harness's
  // `preferBloomLocale('en-US')`), ready (lang-render-1).
  const signedOut = {
    isAuthenticated: false,
    user: null,
    isReady: true,
    // lang-mention-render-2: the SDK's signed-out value (no session: private calls are off).
    canUsePrivateApi: false,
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
  const signedOutFollow = {
    isFollowing: false,
    isLoading: false,
    error: null,
    toggleFollow: async () => undefined,
    setFollowStatus: () => undefined,
    fetchStatus: async () => undefined,
    clearError: () => undefined,
    followerCount: null,
    followingCount: null,
    isLoadingCounts: false,
    fetchUserCounts: async () => undefined,
    setFollowerCount: () => undefined,
    setFollowingCount: () => undefined,
  };
  // Every other export: a hook or function answering nothing (the real module loads Oxy's ESM core).
  const known: Record<string, unknown> = {
    __esModule: true,
    // A case may draw for a signed-in viewer (`viewer`, set while it draws; lang-mention-render-2).
    useAuth: () => ({ ...((globalThis as { __renderViewer?: object }).__renderViewer ?? signedOut), oxyServices: call }),
    useOxy: () => ({ ...((globalThis as { __renderViewer?: object }).__renderViewer ?? signedOut), oxyServices: call }),
    // A person read (`@oxy.so/bloom-data`'s `useRecord`): skipped with no handle, else loading (signed
    // out, no service call answers). The real hook's shape; `() => undefined` crashed both forms.
    useUserByUsername: (name: unknown) => record(name),
    useUserById: (id: unknown) => record(id),
    // The SDK's person entity itself (bloom-data's `entity('user', …)`), which app reads
    // (`useCachedUserSnapshot`) look up in the store: the real definition, not a stand-in.
    User: jest.requireActual('../../../../../node_modules/@oxy.so/services/lib/commonjs/ui/data/user.js').User,
    // lang-mention-render-2: a follow read signed out (useFollow.types' SingleFollowResult): not
    // following, no counts loaded, actions that do nothing. `() => undefined` crashed both forms.
    useFollow: () => signedOutFollow,
    // The SDK's own colour picker state (ui/hooks/useAccountColor.js), signed out: its useAuth and
    // profile mutation are the signed-out ones below; the entitlement filter and theme are real.
    useAccountColorSave: (options: unknown) =>
      jest.requireActual('../../../../../node_modules/@oxy.so/services/lib/commonjs/ui/hooks/useAccountColor.js').useAccountColorSave(options),
    // A file's URL (ui/hooks/useFileDownloadUrl.js, the real one): no file, no URL; reads no service signed out.
    useFileDownloadUrl: (...args: unknown[]) =>
      jest.requireActual('../../../../../node_modules/@oxy.so/services/lib/commonjs/ui/hooks/useFileDownloadUrl.js').useFileDownloadUrl(...args),
    // The sign-in prompt a signed-out page draws: a host of its name, so its label and description are compared.
    OxyAuthPrompt: 'OxyAuthPrompt',
    /*__SERVICES__*/
  };
  return new Proxy(known, { get: (t, k) => (k in t ? t[k as string] : () => undefined) });
});
// The SDK modules its real hooks read (useAccountColorSave above), signed out (lang-mention-render-2).
jest.mock('../../../../../node_modules/@oxy.so/services/lib/commonjs/ui/hooks/useAuth.js', () => ({
  useAuth: () => ({ isAuthenticated: false, user: null, isReady: true }),
}));
jest.mock('../../../../../node_modules/@oxy.so/services/lib/commonjs/ui/hooks/mutations/useAccountMutations.js', () => ({
  useUpdateProfile: () => ({ run: async () => undefined, isPending: false }),
}));
// The bundled default avatar as React Native gives a required image: its asset ID. Jest's asset
// transform gives `{ testUri }`, which Bloom's image check refuses (ZoomableAvatar's fallback).
jest.mock('@/assets/images/default-avatar.jpg', () => 1);
/*__MOCKS__*/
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
/*__TAB_PAGER__*/jest.mock('@oxy.so/bloom/tab-pager', () => {
  const stub = jest.requireActual('@oxy.so/bloom/tab-pager');
  const { pages, progress, chromeProgress, selectTab, leaveTab, selectDestination } = stub.useTabPager();
  const actions = { pages, progress, chromeProgress, selectTab, leaveTab, selectDestination };
  return { ...stub, useTabPagerActions: () => actions };
});/*__TAB_PAGER_END__*/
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
async function draw(
  element: () => ReactElement,
  interact?: (renderer: TestRenderer.ReactTestRenderer) => void,
  seed?: (queryClient: QueryClient) => void,
): Promise<string[]> {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  // What a case's data reads find already loaded (lang-mention-render-2), as a cache the app filled.
  seed?.(queryClient);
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
  // lang-mention-render-2: what the case does once drawn (a menu row chosen), then it settles again.
  if (interact) {
    await act(async () => {
      interact(renderer);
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
/** What the harness draws around nothing: its providers' host views (drawn once). */
let providersTree: string[] | undefined;
async function providersOnly(): Promise<string[]> {
  providersTree ??= await draw(() => createElement(Fragment));
  return providersTree;
}
interface Case {
  file: string;
  name: string;
  bloomName: string;
  ts: () => Record<string, unknown>;
  bloom: () => Record<string, unknown>;
  props: Record<string, unknown>;
  parts?: [string, Record<string, unknown>][];
  wrap?: (drawn: ReactElement) => ReactElement;
  /** A signed-in viewer for this case's draws (the services mock's useAuth and useOxy). */
  viewer?: object;
  /** Components counted in each form's mounted tree (`expect`: the count the TS must have). */
  counts?: { label: string; of: () => unknown; expect?: number }[];
  /** Several viewers, each drawn in both forms (`undefined` is signed out). */
  viewers?: (object | undefined)[];
  /** Query data the case's reads find loaded, and any store state, set before each draw. */
  seed?: (queryClient: QueryClient) => void;
  /** A route module's export drawn as the route it is (a layout in expo-router's root). */
  route?: (component: never) => ReactElement;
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
/** A case's drawing: its view, or its parts together (each its form's own export), in its wrap. */
function element(form: 'ts' | 'bloom', c: Case): ReactElement {
  const drawn = c.parts
    ? createElement(Fragment, null, ...c.parts.map(([name, props]) => one(form, { ...c, name, bloomName: name, props })))
    : one(form, c);
  return c.wrap ? c.wrap(drawn) : drawn;
}
function one(form: 'ts' | 'bloom', c: Case): ReactElement {
  const mod = form === 'ts' ? c.ts() : c.bloom();
  const exported = (form === 'ts' ? mod[c.name] : (mod[c.bloomName] ?? mod.default)) as unknown;
  if (exported === undefined) throw new Error(`${c.file}: no ${form === 'ts' ? c.name : c.bloomName} in the ${form} form`);
  if (c.route) return c.route(exported as never);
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
/** PROOF_DUMP_DIR: both forms' lines as files (Jest's console drops long output; lang-mention-render-2). */
function dumpTrees(name: string, ts: string[], bloom: string[]): void {
  const dir = process.env.PROOF_DUMP_DIR;
  if (!dir) return;
  const fs = require('fs') as typeof import('fs');
  const base = `${dir}/${name.replace(/[^A-Za-z0-9_.-]/g, '_')}`;
  fs.writeFileSync(`${base}.ts.txt`, ts.join('\n'));
  fs.writeFileSync(`${base}.bloom.txt`, bloom.join('\n'));
}

beforeAll(async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  await initializeI18n();
  /*__CATALOG_REGISTER__*/
});
jest.setTimeout(60_000);

const CASES: Case[] = [
__CASES__
];

describe.each(CASES.map((c) => [c.file, c] as const))('%s', (_file, c) => {
  it('draws the same host tree as the TypeScript', async () => {
    // Each viewer the case is drawn for (`viewers`, else its one `viewer` or none), both forms each;
    // every drawing must clear the vacuity floor on its own (lang-mention-render-2).
    const viewerHolder = globalThis as { __renderViewer?: object };
    const ts: string[] = [];
    const bloom: string[] = [];
    const viewers = c.viewers ?? [c.viewer];
    for (const [i, viewer] of viewers.entries()) {
      viewerHolder.__renderViewer = viewer;
      try {
        // `counts`: how many of a component each form mounted, read once the case is drawn.
        const counted = (form: string[]) => (renderer: TestRenderer.ReactTestRenderer) => {
          for (const k of c.counts ?? []) {
            // A memo or forwardRef component's instances carry its inner function as their type.
            const of = k.of() as { type?: unknown; render?: unknown };
            const mounted = renderer.root.findAll((n) => n.type === of || n.type === of.type || n.type === of.render, { deep: true });
            form.push(`count ${k.label}: ${mounted.length}`);
          }
        };
        const aCounts: string[] = [];
        const bCounts: string[] = [];
        const a = await draw(() => element('ts', c), counted(aCounts), c.seed);
        const b = await draw(() => element('bloom', c), counted(bCounts), c.seed);
        a.push(...aCounts);
        b.push(...bCounts);
        expect(a.length).toBeGreaterThan((await providersOnly()).length);
        if (viewers.length > 1) {
          ts.push(`-- viewer ${i}`);
          bloom.push(`-- viewer ${i}`);
        }
        ts.push(...a);
        bloom.push(...b);
      } finally {
        viewerHolder.__renderViewer = undefined;
      }
    }
    if (process.env.PROOF_DUMP) console.log(`${c.file}\n${ts.join('\n')}\n=====\n${bloom.join('\n')}`);
    dumpTrees(c.file, ts, bloom);
    for (const k of c.counts ?? []) {
      if (k.expect !== undefined) expect(ts).toContain(`count ${k.label}: ${k.expect}`);
    }
    // Vacuity floor: something the file drew, past the harness's own providers. lang-mention-render-2:
    // the providers draw 3 lines, so the old floor (more than 2) passed a case that drew nothing.
    expect(ts.length).toBeGreaterThan((await providersOnly()).length);
    if (ts.join('\n') !== bloom.join('\n')) throw new Error(firstDifference(ts, bloom));
  });
});
'''
VALUE_HARNESS = HARNESS.split('interface Case {')[0] + r'''import { Menu as LMenu, Text as LText, VStack as LVStack } from '@oxy.so/bloom-language';

/** A module with no view: each runtime export of the TS form against the Bloom form's (lang-render-1). */
interface ValueCase {
  file: string;
  ts: () => Record<string, unknown>;
  bloom: () => Record<string, unknown>;
  calls: Record<string, Call>;
}
/**
 * How an export is called: 'call' and 'hook' as given; 'menu' draws the rows it returns in an
 * open menu; 'actions' (an `actions()` view) is the menu its form's rows export draws (`rows`,
 * called as that export's own call), opened, with these actions: its tags, its tree, and what
 * choosing the row titled `choose` ran (lang-mention-render-2).
 */
type Call = ['call' | 'hook' | 'menu', () => unknown[]] | ['actions', () => unknown[], { rows: string; choose: string }];
/** What a case's callbacks record (`caseLog('…')`), read after a choice. */
const loggedRuns: string[] = [];
function caseLog(name: string): (...args: unknown[]) => void {
  return (...args: unknown[]) => {
    loggedRuns.push(args.length ? `${name} ${plain(args)}` : name);
  };
}
function textOf(node: TestRenderer.ReactTestInstance | string): string {
  return typeof node === 'string' ? node : node.children.map(textOf).join('');
}
function openMenu(rows: unknown[], actions?: unknown): ReactElement {
  const menu = LMenu(LText('⋯'), ...(rows as never[])).presented([true, () => undefined]);
  return toElement((actions ? menu.actions(actions as never) : menu) as never) as ReactElement;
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
async function result(mod: Record<string, unknown>, key: string, how: Call, calls: Record<string, Call>): Promise<string[]> {
  const fn = mod[key] as (...a: unknown[]) => unknown;
  if (typeof fn !== 'function') throw new Error(`${key} is not a function`);
  if (how[0] === 'call') return shown(fn(...how[1]()));
  if (how[0] === 'menu') {
    const rows = fn(...how[1]()) as unknown[];
    if (!Array.isArray(rows) || rows.length === 0) throw new Error(`${key}: no rows to draw`);
    return draw(() => openMenu(rows));
  }
  if (how[0] === 'actions') {
    const { rows: rowsKey, choose } = how[2];
    const rows = (mod[rowsKey] as (...a: unknown[]) => unknown[])(...calls[rowsKey][1]());
    const view = fn(...how[1]()) as { kind: string; props: { body: (p: unknown) => Record<string, unknown>; props: unknown } };
    if (view?.kind !== 'menuActions') throw new Error(`${key}: not an actions() view`);
    let tags: string[] = [];
    function Tags(): null {
      tags = Object.keys(view.props.body(view.props.props)).sort();
      return null;
    }
    await draw(() => createElement(Tags));
    loggedRuns.length = 0;
    let found = 0;
    const tree = await draw(
      () => openMenu(rows, view),
      (renderer) => {
        const items = renderer.root.findAll((n) => typeof n.type === 'string' && n.props.accessibilityRole === 'menuitem' && typeof n.props.onPress === 'function' && textOf(n) === choose);
        found = items.length;
        items[0]?.props.onPress();
      },
    );
    if (found !== 1) throw new Error(`${key}: ${found} rows titled ${choose}`);
    return [`tags: ${tags.join(', ')}`, ...tree, `chose ${choose}: ran ${loggedRuns.join(', ') || 'nothing'}`];
  }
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
  /*__CATALOG_REGISTER__*/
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
      const a = how ? await result(ts, key, how, c.calls) : await shown(ts[key]);
      const b = how ? await result(bloom, key, how, c.calls) : await shown(bloom[key]);
      if (process.env.PROOF_DUMP) console.log(`${c.file} ${key}\n${a.join('\n')}\n=====\n${b.join('\n')}`);
      dumpTrees(`${c.file} ${key}`, a, b);
      if (a.join('\n') !== b.join('\n')) throw new Error(`${key}: ` + firstDifference(a, b));
    }
  });
});
'''
# Bloom's strings as the app registers them at boot (lib/i18n.ts through lib/bloomLocalization.bloom):
# a harness whose app has no such registration registers none, so a `.bloom` form shows what the
# app would show (lang-mention-render-2).
APP_REGISTERS_CATALOGS = bool(head('lib/bloomLocalization.bloom')) and bool(head('lib/bloomCatalog.ts'))
CATALOG_IMPORTS = ("import { toBloomCatalog } from '@/lib/bloomCatalog';\n"
                   "import { preferBloomLocale, registerBloomCatalog } from '@/lib/bloomLocalization.bloom';"
                   if APP_REGISTERS_CATALOGS else
                   "// The app registers no Bloom catalogs (no lib/bloomLocalization.bloom): none are registered here.")
CATALOG_REGISTER = ("registerBloomCatalog('en', toBloomCatalog(en));\n  preferBloomLocale('en-US');"
                    if APP_REGISTERS_CATALOGS else "void en;")


LIST_PART = r'''import { FlatList } from 'react-native';
/** What a case's callbacks record (`caseLog('…')`), read by a trace. */
const loggedRuns: string[] = [];
function caseLog(name: string): (...args: unknown[]) => void {
  return (...args: unknown[]) => {
    loggedRuns.push(args.length ? `${name} ${plain(args)}` : name);
  };
}

/**
 * DEV ONLY (lang-mention-render-2). Behaviour cases for a list the TS draws with React Native's
 * FlatList and the `.bloom` with Bloom's VirtualList (FlashList on native; in Jest both run on
 * FlatList, the harness's FlashList stand-in). Each form is mounted once and driven by the case's
 * script; what it records is a trace, not the host tree (the engines' cell wrappers differ by
 * design): the keys, the visible items once laid out to a viewport, each row's tree and its press
 * target's props, the list's header, footer and empty content, keyboardShouldPersistTaps, what
 * end-reached, refresh and presses ran, and the scroll commands a data change issued.
 */
interface ListCase {
  file: string;
  name: string;
  bloomName: string;
  ts: () => Record<string, unknown>;
  bloom: () => Record<string, unknown>;
  props: Record<string, unknown>;
  viewer?: object;
  seed?: (queryClient: QueryClient) => void;
  viewport?: { width: number; height: number };
  rowHeight?: number;
  script: Step[];
}
type Step =
  | ['layout']
  | ['trace', string]
  | ['type', string, string]
  | ['press', number]
  | ['end']
  | ['refresh']
  | ['scroll', number]
  | ['props', Record<string, unknown>]
  | ['wait', number];

type Inst = TestRenderer.ReactTestInstance;
type HostNode = { type: string; props: Record<string, unknown>; children: (HostNode | string)[] | null };
/** An instance's host nodes, as toJSON() draws them; a cell inside it is a marker. */
function hostNodes(inst: Inst | string, skip?: (i: Inst) => string | undefined): (HostNode | string)[] {
  if (typeof inst === 'string') return [inst];
  const marker = skip?.(inst);
  if (marker !== undefined) return [marker];
  const children = inst.children.flatMap((child) => hostNodes(child as Inst | string, skip));
  if (typeof inst.type !== 'string') return children;
  const { children: _children, ...props } = inst.props as Record<string, unknown>;
  return [{ type: inst.type, props, children }];
}
function isCell(inst: Inst): boolean {
  return typeof inst.type !== 'string' && typeof inst.props.cellKey === 'string' && 'item' in inst.props;
}
function cellsOf(list: Inst): Inst[] {
  return list.findAll((n) => isCell(n), { deep: true });
}
/** The scroll host a list drew (its onLayout, onScroll and onContentSizeChange). */
function scrollHostOf(list: Inst): Inst {
  return list.find((n) => typeof n.type === 'string' && typeof n.props.onScroll === 'function');
}
/** A row's press target: the first host with a press handler or a role. */
function pressTargetOf(cell: Inst): Inst | undefined {
  return cell.findAll((n) => typeof n.type === 'string' && (typeof n.props.onPress === 'function' || typeof n.props.onClick === 'function' || n.props.accessibilityRole != null || n.props.role != null))[0];
}
function pressProps(target: Inst | undefined): string {
  if (!target) return 'none';
  const p = target.props;
  return plain({
    role: p.role ?? p.accessibilityRole,
    label: p['aria-label'] ?? p.accessibilityLabel,
    testID: p.testID,
    state: p.accessibilityState,
    disabled: p.disabled ?? p['aria-disabled'],
  });
}
const scrollCommands: string[] = [];
for (const method of ['scrollToOffset', 'scrollToIndex', 'scrollToEnd', 'scrollToItem'] as const) {
  const proto = FlatList.prototype as unknown as Record<string, (...a: unknown[]) => unknown>;
  const original = proto[method];
  proto[method] = function (this: unknown, ...args: unknown[]) {
    scrollCommands.push(`${method} ${plain(args)}`);
    return original?.apply(this, args);
  };
}

async function settle(): Promise<void> {
  for (let i = 0; i < 5; i++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
  }
}
function listsOf(renderer: TestRenderer.ReactTestRenderer): Inst[] {
  return renderer.root.findAllByType(FlatList as never);
}
async function laidOut(renderer: TestRenderer.ReactTestRenderer, c: ListCase): Promise<void> {
  const { width, height } = c.viewport ?? { width: 390, height: 600 };
  const rowHeight = c.rowHeight ?? 56;
  for (const list of listsOf(renderer)) {
    const host = scrollHostOf(list);
    const count = ((list.props.data as unknown[] | undefined) ?? []).length;
    await act(async () => {
      (host.props.onLayout as ((e: unknown) => void) | undefined)?.({ nativeEvent: { layout: { x: 0, y: 0, width, height } } });
      (host.props.onContentSizeChange as ((w: number, h: number) => void) | undefined)?.(width, count * rowHeight);
    });
    for (const [index, cell] of cellsOf(list).entries()) {
      const target = cell.findAll((n) => typeof n.type === 'string' && typeof n.props.onLayout === 'function')[0];
      await act(async () => {
        (target?.props.onLayout as ((e: unknown) => void) | undefined)?.({ nativeEvent: { layout: { x: 0, y: index * rowHeight, width, height: rowHeight } } });
      });
    }
  }
  await settle();
}
async function contentLines(value: unknown): Promise<string[]> {
  if (value == null || value === false) return ['none'];
  const element = isValidElement(value) ? value : createElement(value as never);
  return draw(() => element as ReactElement);
}
const SIZING = ['flex', 'flexGrow', 'flexShrink', 'flexBasis', 'height', 'minHeight', 'maxHeight', 'width', 'maxWidth'];
function sizing(style: unknown): Record<string, unknown> {
  const flat = (StyleSheet.flatten(style as never) ?? {}) as Record<string, unknown>;
  return Object.fromEntries(SIZING.filter((k) => flat[k] !== undefined).map((k) => [k, flat[k]]));
}
/**
 * A list's className as the device gets it: NativeWind's style for each class, resolved by the
 * app's own pipeline (support/resolve-class.mjs: Tailwind over global.css, then react-native-css's
 * compiler) in a child process, since Jest does not apply NativeWind (lang-mention-26's ruling (1)).
 * A conditional class fails the case: no static style stands for it.
 */
const resolvedClasses = new Map<string, Record<string, unknown>>();
function classStyle(className: string): Record<string, unknown> {
  const hit = resolvedClasses.get(className);
  if (hit) return hit;
  const { execFileSync } = require('child_process') as typeof import('child_process');
  const path = require('path') as typeof import('path');
  const frontend = path.resolve(__dirname, '../../..');
  const out = JSON.parse(execFileSync('node', [path.join(__dirname, 'support/resolve-class.mjs'), frontend, className], { encoding: 'utf8' })) as Record<string, Record<string, unknown> | null>;
  let style: Record<string, unknown> = {};
  for (const [name, rule] of Object.entries(out)) {
    if (rule === null) throw new Error(`className ${name}: a conditional rule, no static style`);
    style = { ...style, ...rule };
  }
  resolvedClasses.set(className, style);
  return style;
}
/** The sizing of a list's scroll host (its className resolved onto it) and of each host above it that sizes itself. */
function boxOf(list: Inst): string {
  const className = typeof list.props.className === 'string' ? list.props.className : '';
  const own = { ...sizing(scrollHostOf(list).props.style), ...(className ? sizing(classStyle(className)) : {}) };
  const parts = [`scroll ${plain(own)}`];
  let at: Inst | null = list.parent;
  for (let depth = 0; at && depth < 40; depth++, at = at.parent) {
    if (typeof at.type !== 'string') continue;
    const own = sizing(at.props.style);
    if (Object.keys(own).length > 0) parts.push(`${at.type} ${plain(own)}`);
    if (parts.length >= 4) break;
  }
  return parts.join(' < ');
}
/** Each list's scroll offset, as the case last scrolled it (a list starts at 0). */
const offsets = new WeakMap<object, number>();
async function traceOf(renderer: TestRenderer.ReactTestRenderer, label: string, c: ListCase): Promise<string[]> {
  const out = [`== ${label}`];
  const height = (c.viewport ?? { width: 390, height: 600 }).height;
  const rowHeight = c.rowHeight ?? 56;
  for (const [n, list] of listsOf(renderer).entries()) {
    const p = list.props as Record<string, unknown>;
    const data = (p.data as unknown[] | undefined) ?? [];
    const keyOf = p.keyExtractor as ((item: unknown, index: number) => string) | undefined;
    // Each engine setting as the engine applies it: React Native's default where the prop is unset
    // (ScrollView's keyboardShouldPersistTaps 'never' and showsVerticalScrollIndicator true,
    // VirtualizedList's onEndReachedThresholdOrDefault 2), so `undefined` and an explicit default
    // compare equal and any other value shows as itself (lang-mention-26).
    out.push(`list ${n}: ${data.length} items, keyboardShouldPersistTaps ${String(p.keyboardShouldPersistTaps ?? 'never')}`);
    // The engine's settings a list's extras map to (lang-mention-26): its end threshold and its
    // indicator, and the box it is laid out in: the scroll host's own sizing and each ancestor
    // host's, up to the case's root (a class the TS gave, or a Bloom frame the .bloom gave).
    out.push(`onEndReachedThreshold ${String(p.onEndReachedThreshold ?? 2)}, showsVerticalScrollIndicator ${String(p.showsVerticalScrollIndicator ?? true)}`);
    out.push(`box: ${boxOf(list)}`);
    out.push(`keys: ${data.map((item, i) => (keyOf ? keyOf(item, i) : String(i))).join(' ')}`);
    const cells = cellsOf(list);
    // Rendered: the engine's window. In the viewport: the rows each laid out (rowHeight a row) that
    // the viewport, at the list's offset, shows.
    const offset = offsets.get(list.instance as object) ?? 0;
    // The engine's rendered window (FlatList's batches, FlashList's draw distance) is the engine's
    // own and timing-dependent: not compared. What the viewport shows is.
    const shown = cells.filter((cell) => {
      const top = Number(cell.props.index) * rowHeight;
      return top < offset + height && top + rowHeight > offset;
    });
    out.push(`in viewport at ${offset}: ${shown.map((cell) => cell.props.cellKey).join(' ')}`);
    for (const cell of shown) {
      out.push(`row ${String(cell.props.cellKey)} press ${pressProps(pressTargetOf(cell))}`);
      out.push(...lines(hostNodes(cell) as never, 1));
    }
    for (const part of ['ListHeaderComponent', 'ListFooterComponent', 'ListEmptyComponent'] as const) {
      out.push(`${part}${part === 'ListEmptyComponent' ? (data.length === 0 ? ' (shown)' : ' (not shown)') : ''}:`);
      out.push(...(await contentLines(p[part])).map((l) => `  ${l}`));
    }
    const refresh = p.refreshControl as ReactElement<{ refreshing?: boolean }> | undefined;
    out.push(`refreshing: ${refresh ? String(refresh.props.refreshing) : 'no refresh control'}`);
    out.push(`maintainVisibleContentPosition: ${plain(p.maintainVisibleContentPosition) ?? 'none'}`);
  }
  out.push(`ran: ${loggedRuns.splice(0).join(', ') || 'nothing'}`);
  const routes = (globalThis as { __routerLog?: string[] }).__routerLog ?? [];
  out.push(`router: ${routes.splice(0).join(' | ') || 'nothing'}`);
  const services = (globalThis as { __listServiceLog?: string[] }).__listServiceLog ?? [];
  out.push(`service calls: ${services.splice(0).join(' | ') || 'none'}`);
  out.push(`scroll commands: ${scrollCommands.splice(0).join(' | ') || 'none'}`);
  return out;
}
async function runList(form: 'ts' | 'bloom', c: ListCase): Promise<string[]> {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  c.seed?.(queryClient);
  let props = c.props;
  const tree = () => (
    <GestureHandlerRootView>
      <SafeAreaProvider initialMetrics={SAFE_AREA}>
        <BloomProvider fonts={false} haptics={false} defaultMode="light">
          <QueryClientProvider client={queryClient}>
            <I18nextProvider i18n={appI18n}>
              <MentionSettingsContext.Provider value={settings}>{element(form, { ...c, props })}</MentionSettingsContext.Provider>
            </I18nextProvider>
          </QueryClientProvider>
        </BloomProvider>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
  let renderer!: TestRenderer.ReactTestRenderer;
  loggedRuns.length = 0;
  scrollCommands.length = 0;
  ((globalThis as { __listServiceLog?: string[] }).__listServiceLog ??= []).length = 0;
  ((globalThis as { __routerLog?: string[] }).__routerLog ??= []).length = 0;
  await act(async () => {
    renderer = TestRenderer.create(tree());
  });
  await settle();
  const out: string[] = [];
  for (const step of c.script) {
    if (step[0] === 'layout') await laidOut(renderer, c);
    else if (step[0] === 'trace') out.push(...(await traceOf(renderer, step[1], c)));
    else if (step[0] === 'type') {
      // The field by its label or placeholder, given as the text or as its i18n key (translated
      // here: the case list is built before i18n starts).
      const [, label, text] = step;
      const names = [label, appI18n.t(label)];
      const input = renderer.root.find((n) => typeof n.type === 'string' && typeof n.props.onChangeText === 'function' && names.some((name) => n.props.accessibilityLabel === name || n.props.placeholder === name || n.props['aria-label'] === name));
      await act(async () => (input.props.onChangeText as (t: string) => void)(text));
      await settle();
      await laidOut(renderer, c);
    } else if (step[0] === 'press') {
      const cell = cellsOf(listsOf(renderer)[0])[step[1]];
      if (!cell) throw new Error(`${c.file}: no visible row ${step[1]}`);
      const target = pressTargetOf(cell);
      await act(async () => {
        ((target?.props.onPress ?? target?.props.onClick) as (() => void) | undefined)?.();
      });
      await settle();
    } else if (step[0] === 'end' || step[0] === 'scroll') {
      const { width, height } = c.viewport ?? { width: 390, height: 600 };
      for (const list of listsOf(renderer)) {
        const count = ((list.props.data as unknown[] | undefined) ?? []).length;
        const contentHeight = count * (c.rowHeight ?? 56);
        const y = step[0] === 'end' ? Math.max(0, contentHeight - height) : step[1];
        offsets.set(list.instance as object, y);
        await act(async () => {
          (scrollHostOf(list).props.onScroll as (e: unknown) => void)({
            nativeEvent: { contentOffset: { x: 0, y }, contentSize: { width, height: contentHeight }, layoutMeasurement: { width, height }, zoomScale: 1 },
            timeStamp: Date.now(),
          });
        });
      }
      await settle();
      await laidOut(renderer, c);
    } else if (step[0] === 'refresh') {
      for (const list of listsOf(renderer)) {
        const refresh = list.props.refreshControl as ReactElement<{ onRefresh?: () => void }> | undefined;
        await act(async () => refresh?.props.onRefresh?.());
      }
      await settle();
    } else if (step[0] === 'wait') {
      // A debounce or a timer the file owns (a search's 350ms), then the list laid out again.
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, step[1]));
      });
      await settle();
      await laidOut(renderer, c);
    } else if (step[0] === 'props') {
      props = { ...props, ...step[1] };
      await act(async () => renderer.update(tree()));
      await settle();
      await laidOut(renderer, c);
    }
  }
  act(() => renderer.unmount());
  queryClient.clear();
  return out;
}

const LIST_CASES: ListCase[] = [
__CASES__
];

describe.each(LIST_CASES.map((c) => [c.file, c] as const))('%s', (_file, c) => {
  it('behaves as the TypeScript list does', async () => {
    const holder = globalThis as { __renderViewer?: object };
    holder.__renderViewer = c.viewer;
    let ts: string[];
    let bloom: string[];
    try {
      ts = await runList('ts', c);
      bloom = await runList('bloom', c);
    } finally {
      holder.__renderViewer = undefined;
    }
    dumpTrees(c.file, ts, bloom);
    // Vacuity floor: some row is visible in a trace.
    expect(ts.some((l) => /^in viewport at \d+: \S/.test(l))).toBe(true);
    if (ts.join('\n') !== bloom.join('\n')) throw new Error(firstDifference(ts, bloom));
  });
});
'''


def unmarked(body):
    body = body.replace('/*__CATALOG_IMPORTS__*/', CATALOG_IMPORTS).replace('/*__CATALOG_REGISTER__*/', CATALOG_REGISTER)
    return (body.replace('    /*__SERVICES__*/\n', '').replace('/*__MOCKS__*/\n', '')
            .replace('/*__EXPO_ROUTER__*/', '').replace('/*__EXPO_ROUTER_END__*/', '')
            .replace('/*__TAB_PAGER__*/', '').replace('/*__TAB_PAGER_END__*/', ''))


def without_expo_router_mock(body):
    """The harness without its expo-router stand-in: a case drawn in expo-router's own root."""
    i, j = body.index('/*__EXPO_ROUTER__*/'), body.index('/*__EXPO_ROUTER_END__*/')
    return body[:i] + '// expo-router is the real one here: the case draws in its own root (lang-mention-render-2).' + body[j + len('/*__EXPO_ROUTER_END__*/'):]


if value_cases:
    body = VALUE_HARNESS.replace('__CASES__', '\n'.join(value_cases))
    # firstDifference lives after `interface Case` in HARNESS: carried over.
    fd = HARNESS[HARNESS.index('function firstDifference'):HARNESS.index('beforeAll(')]
    open(f'{OUT}/allvalues.test.tsx', 'w').write(unmarked(body.replace('beforeAll(async', fd + 'beforeAll(async', 1)))
# Behaviour cases for the FlatList → VirtualList files (lang-mention-render-2, with lang-mention-25):
# one file, alllists.test.tsx. LIST_SELF=1 draws the TS copy as both forms (the trace's own
# determinism, before the mapping lands).
LIST_SCRIPT = "[['layout'], ['trace', 'mounted'], ['press', 0], ['trace', 'after the first row'], ['end'], ['trace', 'at the end'], ['refresh'], ['trace', 'refreshed']]"
LISTS = {
    'components/Compose/LanguagePickerSheet.tsx': {
        'props': "{ usedTags: ['es'], currentTag: 'en', onSelect: caseLog('select'), onClose: caseLog('close') }",
        'script': ("[['layout'], ['trace', 'mounted'], ['press', 0], ['press', 2], ['trace', 'after two presses'], "
                   "['end'], ['trace', 'at the end'], ['type', 'Search languages', 'zzzz'], ['trace', 'no match'], "
                   "['type', 'Search languages', 'port'], ['trace', 'filtered']]"),
    },
    # Grace's lanes (shared-types' Lane), cached as the owned-lanes query holds them.
    'components/Compose/LanePickerSheet.tsx': {
        'props': "{ selectedLaneId: 'lane-2', onSelect: caseLog('select'), onClose: caseLog('close') }",
        'viewer': VIEWER,
        'seed': ("(qc: QueryClient) => qc.setQueryData(require('@/lib/viewerQueryKeys').viewerQueryKeys.ownedLanes('viewer-1'), ["
                 "{ id: 'lane-1', ownerId: 'viewer-1', name: 'Essays', displayMode: 'tab', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' }, "
                 "{ id: 'lane-2', ownerId: 'viewer-1', name: 'Notes', displayMode: 'mixed', createdAt: '2026-01-02T00:00:00.000Z', updatedAt: '2026-01-02T00:00:00.000Z' }, "
                 "{ id: 'lane-3', ownerId: 'viewer-1', name: 'Drafts in public', displayMode: 'hidden', createdAt: '2026-01-03T00:00:00.000Z', updatedAt: '2026-01-03T00:00:00.000Z' }])"),
        'script': "[['layout'], ['trace', 'mounted'], ['press', 0], ['press', 2], ['trace', 'after two presses']]",
    },
    # The communities Grace joined (PostUser accounts of kind community).
    'components/Compose/CommunityPickerSheet.tsx': {
        'props': "{ selectedCommunityId: 'community-1', onSelect: caseLog('select'), onClose: caseLog('close') }",
        'viewer': VIEWER,
        'seed': ("(qc: QueryClient) => qc.setQueryData(require('@/lib/viewerQueryKeys').viewerQueryKeys.joinedCommunities('viewer-1'), ["
                 "{ id: 'community-1', username: 'cartographers', name: { displayName: 'Cartographers' }, kind: 'community', avatar: 'https://example.com/c1.png' }, "
                 "{ id: 'community-2', username: 'nightwalks', name: { displayName: 'Night walks' }, kind: 'community', avatar: 'https://example.com/c2.png' }])"),
        'script': "[['layout'], ['trace', 'mounted'], ['press', 1], ['trace', 'after a press']]",
    },
    # Mercaria's products, a page cached and the next one answered by the commerce service's stand-in
    # (the list file's mocks): the end of the list loads it.
    'components/Compose/CommercePickerSheet.tsx': {
        'props': "{ selected: [], onSelect: caseLog('select'), onClose: caseLog('close') }",
        'seed': ("(qc: QueryClient) => qc.setQueryData(require('@/lib/viewerQueryKeys').publicQueryKeys.commerceProducts(''), "
                 "{ pages: [{ items: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11].map((i) => ({ ref: { kind: 'product', id: `product-${i}` }, title: `Atlas ${i}` })), nextCursor: 'c2' }], pageParams: [undefined] })"),
        'script': ("[['layout'], ['trace', 'mounted'], ['end'], ['trace', 'at the end'], ['end'], ['trace', 'at the end again'], "
                   "['press', 0], ['trace', 'after a press']]"),
    },
    # Two scheduled posts of the feed fixtures', then a third scheduled (a data change at an offset).
    'components/Compose/ScheduledPostsList.tsx': {
        'props': ("{ posts: [0, 1].map((i) => ({ ...require('@/components/Feed/__perf__/fixtures').makeRow('text', `scheduled-${i}`), "
                  "metadata: { scheduledFor: `2026-12-0${i + 1}T09:00:00.000Z` } })), isLoading: false, isError: false, onRetry: caseLog('retry'), "
                  "viewerId: 'viewer-1', onPreview: caseLog('preview'), onEdit: caseLog('edit'), onCancel: async () => undefined }"),
        'script': ("[['layout'], ['trace', 'mounted'], ['press', 0], ['trace', 'after a press'], ['scroll', 40], "
                   "['props', { posts: [0, 1, 2].map((i) => ({ ...require('@/components/Feed/__perf__/fixtures').makeRow('text', `scheduled-${i}`), "
                   "metadata: { scheduledFor: `2026-12-0${i + 1}T09:00:00.000Z` } })) }], ['trace', 'a third scheduled']]"),
    },
    # A search typed (the hook's 350ms debounce waited), its first page drawn, the end loading the
    # second (threshold 0.4), a podcast chosen.
    'components/Compose/PodcastPickerSheet.tsx': {
        'props': "{ onSelect: caseLog('select'), onClose: caseLog('close') }",
        'script': ("[['layout'], ['trace', 'no query'], ['type', 'compose.podcast.searchPlaceholder', 'tolkien'], ['wait', 500], "
                   "['trace', 'first page'], ['end'], ['wait', 100], ['trace', 'at the end'], ['press', 1], ['trace', 'after a press']]"),
    },
    # The profile's media picker on its song tab, searched the same way.
    'components/Profile/MediaPickerSheet.tsx': {
        'props': "{ currentMedia: null, onClose: caseLog('close') }",
        'script': ("[['layout'], ['trace', 'no query'], ['type', 'profile.media.song.searchPlaceholder', 'blue'], ['wait', 500], "
                   "['trace', 'first page'], ['end'], ['wait', 100], ['trace', 'at the end'], ['press', 0], ['trace', 'after a press']]"),
    },
    # Grace's server drafts (two of the feed fixtures' posts as drafts); her device has none.
    'components/Compose/DraftsList.tsx': {
        'props': ("{ onLoadDraft: caseLog('load'), onPreviewDraft: caseLog('preview'), currentDraftId: null, "
                  "onPreviewServerDraft: caseLog('previewServer'), onEditServerDraft: caseLog('editServer') }"),
        'viewer': VIEWER,
        'seed': ("(qc: QueryClient) => qc.setQueryData(require('@/lib/viewerQueryKeys').viewerQueryKeys.serverDrafts('viewer-1'), "
                 "[0, 1].map((i) => ({ ...require('@/components/Feed/__perf__/fixtures').makeRow('text', `draft-${i}`), "
                 "createdAt: `2026-11-2${i}T10:00:00.000Z`, updatedAt: `2026-11-2${i}T10:00:00.000Z` })))"),
        'script': "[['layout'], ['trace', 'mounted'], ['press', 0], ['trace', 'after a press']]",
    },
    'components/Post/CollaboratorsList.tsx': {
        'props': f"{{ authors: {PEOPLE}, onClose: caseLog('close') }}",
        'script': ("[['layout'], ['trace', 'mounted'], ['press', 1], ['trace', 'after a press'], "
                   f"['props', {{ authors: [] }}], ['trace', 'no authors']]"),
    },
}
assert set(LISTS) == LIST_FILES, 'LIST_FILES and LISTS name the same files'
list_cases = []
for f, spec in LISTS.items():
    if f not in files and not os.environ.get('LIST_ALL'):
        continue
    src = head(f)
    exp, fn = export_of(src)
    name = flat(f)
    open(f'{OUT}/ts/{name}.tsx', 'w').write(
        f'// DEV ONLY: HEAD\'s {f}, relative imports as @/ paths (list case, lang-mention-render-2).\n'
        + subpath_imports(absolute_imports(src, f)))
    m = re.sub(r'\.(tsx|ts)$', '', f)
    bloom = f"require('./ts/{name}')" if os.environ.get('LIST_SELF') else f"require('@/{m}.bloom')"
    extra = ''.join(f", {k}: {spec[k]}" for k in ('viewer', 'seed', 'viewport', 'rowHeight') if k in spec)
    list_cases.append(f"  {{ file: {json.dumps(f)}, name: {json.dumps(exp)}, bloomName: {json.dumps(fn or exp)}, "
                      f"ts: () => require('./ts/{name}'), bloom: () => {bloom}, props: {spec['props']}, "
                      f"script: {spec.get('script', LIST_SCRIPT)}{extra} }},")
LIST_MOCKS = r'''
// Syra's catalog search (hooks/useInfiniteCatalogSearch's `profile/media/search`): two pages of
// podcasts or songs for a query, each request logged for the trace (lang-mention-render-2).
jest.mock('@/utils/api', () => {
  const actual = jest.requireActual('@/utils/api');
  const log = ((globalThis as { __listServiceLog?: string[] }).__listServiceLog ??= []);
  const page = (type: string, q: string, offset: number) => {
    const rows = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map((i) => offset + i).map((i) =>
      type === 'podcast'
        ? { syraPodcastId: `podcast-${i}`, title: `${q} podcast ${i}`, author: `Host ${i}`, artworkUrl: `https://example.com/p${i}.png` }
        : { syraTrackId: `track-${i}`, title: `${q} song ${i}`, artist: `Artist ${i}`, artworkUrl: `https://example.com/t${i}.png`, durationSec: 180 + i, previewAvailable: i % 2 === 0 },
    );
    return { data: { data: rows, pagination: { hasMore: offset === 0, offset, limit: 10 } } };
  };
  const get = async (path: string, options?: { params?: { type: string; q: string; offset: number } }) => {
    if (path === 'profile/media/search' && options?.params) {
      log.push(`search ${JSON.stringify(options.params)}`);
      return page(options.params.type, options.params.q, options.params.offset);
    }
    return actual.authenticatedClient.get(path, options);
  };
  return { ...actual, authenticatedClient: new Proxy(actual.authenticatedClient, { get: (t, k) => (k === 'get' ? get : t[k]) }) };
});
// The commerce service (lang-mention-render-2): the next page of products for cursor `c2`, the end
// after it; each call logged for the trace.
jest.mock('@/services/commerceService', () => {
  const log = ((globalThis as { __listServiceLog?: string[] }).__listServiceLog ??= []);
  return {
    commerceService: {
      products: async (args: { query?: string; cursor?: string }) => {
        log.push(`products ${JSON.stringify(args)}`);
        return args.cursor === 'c2'
          ? { items: [12, 13, 14].map((i) => ({ ref: { kind: 'product', id: `product-${i}` }, title: `Atlas ${i}` })), nextCursor: null }
          : { items: [], nextCursor: null };
      },
      storeCollections: async () => ({ items: [], nextCursor: null }),
    },
  };
});
'''
if list_cases:
    os.makedirs(f'{OUT}/support', exist_ok=True)
    open(f'{OUT}/support/resolve-class.mjs', 'w').write(open(os.path.join(os.path.dirname(os.path.abspath(__file__)), 'resolve-class.mjs')).read())
    prelude = HARNESS.split('const CASES: Case[] = [')[0].replace('/*__MOCKS__*/', LIST_MOCKS.strip() + '\n/*__MOCKS__*/')
    open(f'{OUT}/alllists.test.tsx', 'w').write(unmarked(prelude + LIST_PART.replace('__CASES__', '\n'.join(list_cases))))

# A case with mocks of its own: a file of its own (lang-mention-render-2).
for f, line, sp in own:
    body = HARNESS.replace('__CASES__', line).replace('/*__MOCKS__*/', sp.get('mocks', '')).replace('/*__SERVICES__*/', sp.get('services', ''))
    if sp.get('real_expo_router'):
        body = without_expo_router_mock(body)
    if 'tab_pager' in sp:
        i, j = body.index('/*__TAB_PAGER__*/'), body.index('/*__TAB_PAGER_END__*/') + len('/*__TAB_PAGER_END__*/')
        body = body[:i] + sp['tab_pager'] + body[j:]
    open(f'{OUT}/allown_{flat(f)}.test.tsx', 'w').write(unmarked(body))
# Eight cases a file: a case that crashes its worker (a stack-deep render) takes only its chunk.
for i in range(0, len(cases), 8):
    open(f'{OUT}/all{i // 8:02d}.test.tsx', 'w').write(unmarked(HARNESS.replace('__CASES__', '\n'.join(cases[i:i + 8]))))
# The render cases' Jest config: the unit config, plus what these files load that no unit suite
# draws whole (lang-render-1): Gemie's SDK ships TS source (MentionHomeHeader), and `lazy(() =>
# import(…))` runs in Jest's VM through the dynamic-import transform the unit config gives a few
# files (LazyInsightsView). Both forms load the same modules through it.
# The Jest stand-ins the harness was written against (the gate harness's test-support): one the
# harness's own unit config does not map is mapped to a copy in the overlay (lang-mention-render-2).
STANDIN_REF = os.environ.get('STANDIN_REF', 'origin/feat/bloom-lang-postitem')
STANDINS = {
    '^@oxy.so/bloom/app-shell$': 'bloomAppShell.js',
    '^@oxy.so/bloom/bottom-bar$': 'bloomBottomBar.js',
    '^@oxy.so/bloom/dialog$': 'bloomDialog.js',
    '^@oxy.so/bloom/engagement-bar$': 'bloomEngagementBar.js',
    '^@oxy.so/bloom/fab$': 'bloomFab.js',
    '^@oxy.so/bloom/tab-pager$': 'bloomTabPager.js',
    '^@oxy.so/bloom/tab-pager/expo-router$': 'bloomTabPagerRouter.js',
}
_mapped = json.loads(head('package.json'))['jest']['moduleNameMapper']
standin_map = {}
# STANDIN_REF=none: the harness's own unit config as it is (its real Bloom families).
# STANDIN_SKIP: stand-ins left out (comma-separated file names): the real family instead.
STANDIN_SKIP = set(filter(None, os.environ.get('STANDIN_SKIP', '').split(',')))
for key, name in ({} if STANDIN_REF == 'none' else STANDINS).items():
    if key in _mapped or name in STANDIN_SKIP:
        continue
    text = subprocess.run(['git', 'show', f'{STANDIN_REF}:packages/frontend/test-support/{name}'], cwd=FE,
                          capture_output=True, text=True, check=True).stdout
    os.makedirs(f'{OUT}/support', exist_ok=True)
    # The old dialog stand-in predates `useDialogContext`: it is Bloom's own (dialog/context.ts, a plain
    # React context, outside a dialog `isWithinDialog: false`), for VideoReplies.
    if name == 'bloomDialog.js' and 'useDialogContext' not in text:
        text += ("\nmodule.exports.useDialogContext =\n"
                 "  require('../../../../../../node_modules/@oxy.so/bloom/src/dialog/context').useDialogContext;\n")
    open(f'{OUT}/support/{name}', 'w').write(f'// DEV ONLY: {STANDIN_REF}\'s test-support/{name} (render harness, lang-mention-render-2).\n' + text)
    standin_map[key] = f'<rootDir>/__perf__/lang-proof/all/support/{name}'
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
  // @peable.to/sdk's display entry ships ESM to the react-native condition: its CommonJS build
  // (the SDK's useDisplayPrice formats with it; lang-mention-render-2).
  moduleNameMapper: {
    '^@peable\\.to/sdk/display$': '<rootDir>/../../node_modules/@oxy.so/services/node_modules/@peable.to/sdk/dist/cjs/display.js',
    // The stand-ins this harness's unit config lacks, from the overlay's support/.
    ...__STANDINS__,
    ...base.moduleNameMapper,
  },
  transformIgnorePatterns: [
    base.transformIgnorePatterns[0].replace('(?!(', '(?!(@gemies|'),
    ...base.transformIgnorePatterns.slice(1),
  ],
};
''')
_config = open(f'{OUT}/jest.render.config.js').read()
open(f'{OUT}/jest.render.config.js', 'w').write(_config.replace('__STANDINS__', json.dumps(standin_map)))
json.dump(skipped, open(f'{R}/allcases-skipped.json', 'w'), indent=1)
print(f'cases {len(cases) + len(own)} ({len(own)} in files of their own), values {len(value_cases)}, skipped {len(skipped)}')
