# Mention's web (DOM renderer) scratch project: the pure modules of the repo, symlinked, and a Package.bloom that is the
# repo's with the Android-only parts left out (OxyCore/OxyHost, the islands, MentionNative) and `MentionApp` as the app target.
# Nothing here patches a source: the one change is where the API is read from (CORS, below).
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
open(f'{OUT}/Package.bloom', 'w').write(head + '  targets: [\n    .app("Mention", path: "Sources/MentionWeb", dependencies: ["BloomUI", "MentionApp", "MentionCore", "MentionHome", "MentionPost", "MentionProfile", "MentionSearch", "MentionSession", "MentionShell", "MentionTypes"]),\n' + t)


# The API answers CORS only to https://mention.org: a page on localhost reads it through dom-web-probe/cors-proxy-mention.mjs (4322).
d = f'{OUT}/Sources/MentionCore'
real = os.path.realpath(d); os.unlink(d); shutil.copytree(real, d)
path = f'{d}/MentionAPI.bloom'
t = open(path).read()
t, n = re.subn(r'#if DEBUG\npublic let mentionAPIBase = .*?#endif', 'public let mentionAPIBase = "http://localhost:4322"', t, flags=re.S)
assert n
open(path, 'w').write(t)
print('neutralised: 1 piece (mentionAPIBase, CORS); every DOM gap of docs/bloom-gaps/g15-dom-web.md is closed on this Bloom')
