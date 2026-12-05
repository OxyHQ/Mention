# Mention's web (DOM) check: a scratch copy of the pure modules + a web host (MentionWeb) made from MentionNative's
# routes (the ones that exist as pure Bloom) with Home/Videos/Post as "open on mention.org". Nothing here is committed.
import os, re, shutil, subprocess, sys
SRC = '/Users/nate/Developer/OxyHQ/Mention/.worktrees/bloom-migration-next-line/packages/frontend'
OUT = '/Users/nate/Developer/OxyHQ/.android-build/mention-web-check/app'
shutil.rmtree(OUT, ignore_errors=True)
os.makedirs(OUT + '/Sources')
for m in ['MentionCore', 'MentionCards', 'MentionTrends', 'MentionSearch', 'MentionProfile', 'MentionTypes', 'MentionSession', 'MentionHome', 'MentionPost']:
    shutil.copytree(f'{SRC}/Sources/{m}', f'{OUT}/Sources/{m}', symlinks=False)
shutil.copytree(f'{SRC}/Resources', f'{OUT}/Resources')
os.makedirs(OUT + '/assets/images')
for f in ['mention-icon.png', 'mention-icon_foreground.png', 'mention-icon_background.png', 'mention-icon_monochrome.png', 'splash-logo.png']:
    shutil.copy(f'{SRC}/assets/images/{f}', f'{OUT}/assets/images/{f}')
shutil.copy(f'{SRC}/Package.bloom', f'{OUT}/Package.bloom')
pk = open(f'{OUT}/Package.bloom').read()
# keep only the app target + the modules this host imports; no Android-only packages on the web
pk = re.sub(r'    \.package\("Oxy(Core|Host)".*\n', '', pk)
pk = re.sub(r'    queries: \[.*?\n    \],\n', '', pk, flags=re.S)
head, targets = pk.split('  targets: [', 1)
head = re.sub(r'\n    // The Oxy session.*?\n(?=  \],)', '\n', head, flags=re.S)
mods = '''
    .app("Mention", path: "Sources/MentionWeb", dependencies: ["MentionCore", "MentionHome", "MentionPost", "MentionProfile", "MentionSearch", "MentionSession", "MentionTypes"]),
    .module("MentionCore"),
    .module("MentionCards", dependencies: ["MentionCore"]),
    .module("MentionTypes"),
    .module("MentionProfile", dependencies: ["MentionCards", "MentionCore", "MentionTypes"]),
    .module("MentionTrends", dependencies: ["MentionCore"]),
    .module("MentionSearch", dependencies: ["MentionCards", "MentionCore", "MentionTrends"]),
    .module("MentionSession", dependencies: ["MentionCore"], nativeExclude: ["SessionBackend.bloom"]),
    .module("MentionPost", dependencies: ["MentionCore", "MentionTypes"]),
    .module("MentionHome", dependencies: ["MentionCore", "MentionPost", "MentionProfile", "MentionTypes"]),
  ]
)
'''
open(f'{OUT}/Package.bloom', 'w').write(head + '  targets: [' + mods)
# the web has no OxyHost: the session is the stub (nobody signed in)
os.remove(f'{OUT}/Sources/MentionSession/SessionBackend.native.bloom')
# host
os.makedirs(OUT + '/Sources/MentionWeb')
app = open(f'{SRC}/Sources/MentionNative/App.bloom').read()
scr = open(f'{SRC}/Sources/MentionNative/Screens.bloom').read()
for imp in ['FeedIsland', 'PostDetailIsland', 'VideosIsland']:
    app = app.replace(f'import {imp}\n', '')
    scr = scr.replace(f'import {imp}\n', '')
app = app.replace('public enum Route', 'public enum Route')
app = app.replace('case .videos: VideosScreen()', 'case .videos: ComingScreen(title: "Clips", path: "/videos")')
app = app.replace('.bottomToolbar { SignedOutFooter() }.replacesBottomBar()', '')
# screens: drop Home/Post/Videos (islands) and the feedMode key
a = scr.index('/// Where the screens read their rows')
b = scr.index('/// A tab that needs a signed-in reader')
scr = scr[:a] + scr[b:]
a = scr.index('/// Clips: `VideosIsland`')
b = scr.index('/// A place whose native screen is still to come')
scr = scr[:a] + scr[b:]
app = app.replace('icon: "avatar"', 'icon: "account-circle"')
app = app.replace('public struct MentionApp: View', 'public struct App: View')
# the right rail (MentionShell/RightBar.bloom), on a route of its own: the shell that would hold it is not drawn yet
shutil.copy(f'{SRC}/Sources/MentionShell/RightBar.bloom', f'{OUT}/Sources/MentionWeb/RightBar.bloom')
app = app.replace('  case signIn\n}', '  case signIn\n  case rail\n}', 1)
app = app.replace('VideosScreen()', 'ComingScreen(title: "Clips", path: "/videos")')
app = re.sub(r'(case \.signIn:\s*\n\s*SignInScreen\(\))', r'\1\n      case .rail:\n        RightBar(onOpen: { _ in }, onSearch: { _ in })', app, count=1)
open(f'{OUT}/Sources/MentionWeb/App.bloom', 'w').write(app)
open(f'{OUT}/Sources/MentionWeb/Screens.bloom', 'w').write(scr)

# ---- the web scratch patch: what the DOM renderer does not draw yet, neutralised so the rest can be seen.
# Each line is a gap in docs/bloom-gaps/g15-dom-web.md; none is committed to Mention's sources.
NEUTRALISED = {}
def count(key, n=1):
    NEUTRALISED[key] = NEUTRALISED.get(key, 0) + n

def drop_call(text, name):
    """Removes `.name(...)` (balanced, any lines) from a modifier chain."""
    out, i = [], 0
    pat = re.compile(r'\n?[ \t]*\.' + name + r'\(')
    while True:
        m = pat.search(text, i)
        if not m:
            out.append(text[i:]); break
        out.append(text[i:m.start()])
        count('.' + name)
        j, depth = m.end(), 1
        while depth:
            c = text[j]
            depth += (c == '(') - (c == ')')
            j += 1
        i = j
    return ''.join(out)

def patch_file(path, fn):
    t = open(path).read(); n = fn(t)
    open(path, 'w').write(n)

for root, _, files in os.walk(OUT + '/Sources'):
    for f in files:
        if not f.endswith('.bloom'): continue
        p = os.path.join(root, f)
        def fn(t):
            t = t.replace('@Environment(\\.locale) private var locale', 'private let locale = Locale(identifier: "en")')
            for m in ['cursor', 'pressFade', 'verticalSpacing', 'horizontalSpacing', 'scrollLinked', 'hitSlop', 'underline', 'inverted', 'position', 'autoplay', 'countFormat', 'italic', 'strikethrough', 'loops', 'muted', 'link']:
                t = drop_call(t, m)
            t = t.replace('IconCircle(', 'Icon(')
            t = t.replace('ButtonGroup {', 'HStack(spacing: .xs) {')
            t = t.replace('CappedChipRow {', 'HStack(spacing: .xs) {')
            t = re.sub(r'Sparkline\(series, \{[^}]*\}\)\n\s*\.shape\(\.sharp\)\n\s*\.tint\(\.accent\)', 'Spacer()', t)
            t = t.replace('let playing = player?.isPlaying ?? false', 'let playing = false')
            t = re.sub(r'let ended = \(player\?\.duration.*\n', 'let ended = false\n', t)
            if f == 'ProfileCard.bloom':
                t = re.sub(r'  func row\(label: String, name: String\?, handle: String\?\) -> View \{.*?\n  \}\n', '''  func row(label: String, name: String?, handle: String?) -> View {
    HStack(alignment: .center, spacing: .md) {
      avatar(name: name, handle: handle)
      VStack(alignment: .leading, spacing: .xxs) {
        Text(name ?? handle.map { "@\\($0)" } ?? label).font(.headline).weight(.semibold).lines(1)
        Text(handle ?? "").foreground(.muted).lines(1)
      }.flex("1")
      if let follow { follow }
      if let accessory { accessory }
    }
    .padding(.md)
    .onPress { if let onPress { onPress() } }
  }
''', t, count=1, flags=re.S)
            if f == 'PostItem.bloom' and 'ActionBar {' in t:
                count('ActionBar+Action+.active+.count (replaced by an HStack of plain buttons, counts as raw numbers)')
                a = t.index('    ActionBar {')
                b = t.index('    .alignSelf(.stretch)\n', a) + len('    .alignSelf(.stretch)\n')
                t = t[:a] + '''    HStack(spacing: .lg) {
      HStack(spacing: .xs) { Button(Icon(.like)).label("Like").style(.plain).tint(.neutral).onPress { onLike() }; Text(shown ? "\\(row.likes)" : "").font(.sm).foregroundStyle(.muted) }
      HStack(spacing: .xs) { Button(Icon(.reply)).label("Reply").style(.plain).tint(.neutral).onPress { onReply() }; Text(shown ? "\\(row.replies)" : "").font(.sm).foregroundStyle(.muted) }
      HStack(spacing: .xs) { Button(Icon(.repost)).label("Repost").style(.plain).tint(.neutral).onPress { onRepost() }; Text(shown ? "\\(row.reposts)" : "").font(.sm).foregroundStyle(.muted) }
      Button(Icon(.share)).label("Share").style(.plain).tint(.neutral).onPress { onShare() }
      Button(Icon(.bookmark)).label("Save").style(.plain).tint(.neutral).onPress { onSave() }
    }
''' + t[b:]
            if f == 'PostItem.bloom' and 'Video(url: url' in t:
                count('Video (replaced by the poster Image)')
                t = t.replace('Video(url: url, poster: URL.parse(media.url))', 'Image(media.url).contentFit(.cover)')
            if f == 'PostItem.bloom':
                # `Text(..runs.map { ... })`: the DOM compiles the spread to `...p(() => ...)`, a function, not an iterable
                while True:
                    m = re.search(r'Text\(\n\s*\.\.shown\.map \{', t)
                    if not m: break
                    j, depth = m.start() + 5, 1
                    while depth:
                        depth += (t[j] == '(') - (t[j] == ')'); j += 1
                    t = t[:m.start()] + 'Text(shown.map { r in r.text }.joined(separator: ""))' + t[j:]
                    count('Text(..runs.map {...}) spread (links and mentions drawn as plain text)')
            if f == 'PostPollLive.bloom':
                if 'StatBar(' in t: count('StatBar')
                t = re.sub(r'StatBar\(option.text, Double\(percent\), 100.0\)\n\s*\.trailing\(Text\("\\\(percent\)%"\)[^\n]*\)', 'Text("\\(option.text) \\(percent)%")', t)
            if f == 'ProfileLinks.bloom': t = drop_call(t, 'lines')
            if f == 'ProfilePinnedMedia.bloom': t = t.replace('VideoPlayer?', 'String?').replace('player?.pause()', '').replace('player?.seek(to: 0)', ''); t = re.sub(r'  func toggle\(\) \{.*?\n  \}\n', '  func toggle() {}\n', t, count=1, flags=re.S)
            if f == 'Screens.bloom':
                t = t.replace('    let session = MentionSession.shared\n', '')
                t = t.replace('struct YouScreen: View {\n', 'struct YouScreen: View {\n  private let session = MentionSession.shared\n')
                t = t.replace('struct SignInScreen: View {\n', 'struct SignInScreen: View {\n  private let session = MentionSession.shared\n')
            return t
        patch_file(p, fn)
# The API answers CORS only to https://mention.org (checked: `access-control-allow-origin: https://mention.org`), so a page on
# localhost cannot read it. The scratch server forwards `/__api/*` to api.mention.org on the page's own origin.
patch_file(OUT + '/Sources/MentionCore/MentionAPI.bloom', lambda t: re.sub(r'#if DEBUG\npublic let mentionAPIBase = .*?#endif', 'public let mentionAPIBase = "http://localhost:4320/__api"', t, flags=re.S))
# a view whose props all have defaults, called with none (`TrendItemRowSkeleton()`), is `In()` and reads `e.showBorder` of undefined on the DOM
patch_file(OUT + '/Sources/MentionSearch/SearchScreen.bloom', lambda t: t.replace('TrendItemRowSkeleton()', 'TrendItemRowSkeleton(showBorder: false)'))

print('neutralised:', sum(NEUTRALISED.values()), 'pieces', dict(sorted(NEUTRALISED.items())))
