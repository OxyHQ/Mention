# Mention's web (DOM renderer) scratch project: the pure modules of the repo, symlinked, and a Package.bloom that is the
# repo's with the Android-only parts left out (OxyCore/OxyHost, the islands, MentionNative) and `MentionApp` as the app target.
# Nothing here patches a source: `NEUTRALISED` below is what the DOM still does not draw, and it is empty when Bloom has closed
# every gap (docs/bloom-gaps/g15-dom-web.md).
import os, re, shutil
SRC = '/Users/nate/Developer/OxyHQ/Mention/.worktrees/bloom-migration-next-line/packages/frontend'
OUT = '/Users/nate/Developer/OxyHQ/.android-build/mention-web-check/app'
shutil.rmtree(OUT, ignore_errors=True)
os.makedirs(OUT + '/Sources')
PURE = ['MentionCore', 'MentionCards', 'MentionTrends', 'MentionSearch', 'MentionProfile', 'MentionTypes', 'MentionSession',
        'MentionHome', 'MentionPost', 'MentionShell', 'MentionApp', 'MentionWeb']
for m in PURE:
    os.symlink(os.path.realpath(f'{SRC}/Sources/{m}'), f'{OUT}/Sources/{m}')
os.symlink(f'{SRC}/Resources', f'{OUT}/Resources')
os.makedirs(OUT + '/assets')
os.symlink(f'{SRC}/assets/images', f'{OUT}/assets/images')
pk = open(f'{SRC}/Package.bloom').read()
pk = re.sub(r'    \.package\("Oxy(Core|Host)".*\n', '', pk)
pk = re.sub(r'    queries: \[.*?\n    \],\n', '', pk, flags=re.S)
head, targets = pk.split('  targets: [', 1)
head = re.sub(r'\n    // The Oxy session.*?\n(?=  \],)', '\n', head, flags=re.S)
head = head.replace('"../../../../../Bloom/.worktrees/mention-shell/packages/bloom-ui"', '"/Users/nate/Developer/OxyHQ/Bloom/.worktrees/mention-shell/packages/bloom-ui"')
keep = []
for line in targets.split('\n'):
    m = re.match(r'\s*\.(module|app)\("(\w+)"', line)
    if m:
        if m.group(1) == 'app':
            continue
        if m.group(2) not in PURE or m.group(2) == 'MentionWeb':
            continue
    elif line.strip().startswith('//') or line.strip() in (']', ')', ''):
        keep.append(line); continue
    keep.append(line)
t = '\n'.join(keep)
t = t.replace('dependencies: ["MentionCore", "OxyCore", "OxyHost"]', 'dependencies: ["MentionCore"]')
open(f'{OUT}/Package.bloom', 'w').write(head + '  targets: [\n    .app("Mention", path: "Sources/MentionWeb", dependencies: ["MentionApp", "MentionCore", "MentionHome", "MentionPost", "MentionProfile", "MentionSearch", "MentionSession", "MentionShell", "MentionTypes"]),\n' + t)

# ---- what the DOM does not draw yet (copies of the files, the rest stays a symlink to the repo)
NEUTRALISED = {}
def patch(module, name, edits):
    d = f'{OUT}/Sources/{module}'
    if os.path.islink(d):
        real = os.path.realpath(d); os.unlink(d); shutil.copytree(real, d)
    path = f'{d}/{name}'
    t = open(path).read()
    import re as _re
    for key, old, new in edits:
        t, n = _re.subn(old, new, t, flags=_re.S if ('toggle' in key or 'CORS' in key) else 0)
        assert n, (name, old)
        NEUTRALISED[key] = NEUTRALISED.get(key, 0) + n
    open(path, 'w').write(t)
patch('MentionPost', 'PostItem.bloom', [('.autoplay', r'\n\s*\.autoplay\(\)', ''), ('.countFormat', r'\n\s*\.countFormat\(itemCompactCount\)', ''), ('.loops', r'\n\s*\.loops\(\)', ''), ('.muted', r'\n\s*\.muted\(muted\)', ''), ('Video (the poster Image)', r'Video\(url: url, poster: URL\.parse\(media\.url\)\)', 'Image(media.url).contentFit(.cover)')])
# `Text(..runs.map { ... })`: the DOM compiles the spread to `...p(() => ...)`, a function, not an iterable (a TypeError at run time)
_t = open(f'{OUT}/Sources/MentionPost/PostItem.bloom').read()
while True:
    _m = re.search(r'Text\(\n\s*\.\.shown\.map \{', _t)
    if not _m: break
    _j, _d = _m.start() + 5, 1
    while _d:
        _d += (_t[_j] == '(') - (_t[_j] == ')'); _j += 1
    _t = _t[:_m.start()] + 'Text(shown.map { r in r.text }.joined(separator: ""))' + _t[_j:]
    NEUTRALISED['Text(..runs.map {...}) spread (links, mentions, tags as plain text)'] = NEUTRALISED.get('Text(..runs.map {...}) spread (links, mentions, tags as plain text)', 0) + 1
open(f'{OUT}/Sources/MentionPost/PostItem.bloom', 'w').write(_t)
# ActionBar / Action / .active / .count: the engagement row as plain buttons with the counts written out
_t = open(f'{OUT}/Sources/MentionPost/PostItem.bloom').read()
_a = _t.index('    ActionBar {'); _b = _t.index('.alignSelf(.stretch)', _a) + len('.alignSelf(.stretch)')
_row = '''    HStack(spacing: .lg) {
      HStack(spacing: .xs) { Button(Icon(.like)).label("Like").style(.plain).tint(.neutral).onPress { onLike() }; Text(shown ? "\\(row.likes)" : "").font(.sm).foregroundStyle(.muted) }
      HStack(spacing: .xs) { Button(Icon(.reply)).label("Reply").style(.plain).tint(.neutral).onPress { onReply() }; Text(shown ? "\\(row.replies)" : "").font(.sm).foregroundStyle(.muted) }
      HStack(spacing: .xs) { Button(Icon(.repost)).label("Repost").style(.plain).tint(.neutral).onPress { onRepost() }; Text(shown ? "\\(row.reposts)" : "").font(.sm).foregroundStyle(.muted) }
      Button(Icon(.share)).label("Share").style(.plain).tint(.neutral).onPress { onShare() }
      Button(Icon(.bookmark)).label("Save").style(.plain).tint(.neutral).onPress { onSave() }
    }'''
open(f'{OUT}/Sources/MentionPost/PostItem.bloom', 'w').write(_t[:_a] + _row + _t[_b:])
NEUTRALISED['ActionBar+Action+.active+.count (an HStack of plain buttons)'] = 1
patch('MentionProfile', 'ProfilePinnedMedia.bloom', [
    ('VideoPlayer (a pinned song: the bundle cannot resolve video-view)', r'@State private var player: VideoPlayer\? = none', '@State private var player: String? = none'),
    ('VideoPlayer toggle', r'  func toggle\(\) \{.*?\n  \}\n', '  func toggle() {}\n'),
    ('VideoPlayer reads', r'let playing = player\?\.isPlaying \?\? false', 'let playing = false'),
    ('VideoPlayer reads', r'let ended = \(player\?\.duration[^\n]*', 'let ended = false'),
    ('VideoPlayer calls', r'\n\s*player\?\.pause\(\)', ''),
    ('VideoPlayer calls', r'\n\s*player\?\.seek\(to: 0\)', ''),
])
patch('MentionShell', 'RightBar.bloom', [('.link', r'\n\s*\.link\(url\)', '')])
patch('MentionShell', 'Shell.bloom', [('@Environment(\\.pathname)', r'@Environment\(\\\.pathname\) private var pathname', 'private let pathname = ""')])
# The API answers CORS only to https://mention.org: a page on localhost reads it through dom-web-probe/cors-proxy-mention.mjs (4322).
patch('MentionCore', 'MentionAPI.bloom', [('mentionAPIBase (CORS: reads through the local proxy)', r'#if DEBUG\npublic let mentionAPIBase = .*?#endif', 'public let mentionAPIBase = "http://localhost:4322"')])
print('neutralised:', sum(NEUTRALISED.values()), 'pieces', NEUTRALISED)
