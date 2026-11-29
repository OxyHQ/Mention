#!/bin/bash
# render-all.sh <tag> <list>: the all-together harness (every listed file written, with the render
# cases' TS copies in place first so --write points their imports at the written modules), then the
# render cases (__perf__/lang-proof/all) under the perf config; results m17/render-<tag>.json.
L=/home/nate/.local/share/bloom-lang; FE=/home/nate/Oxy/Mention/.worktrees/bloom-lang-postitem/packages/frontend
$L/m13/revert.sh > /dev/null

KEEP_OVERLAY=1 NOJEST=1 $L/m17/verify-all.sh r$1 $2 > /dev/null 2>&1
cd $FE && rm -rf /tmp/claude-1000/-home-nate-Oxy-Bloom/ddd1cca7-1c43-4a3d-9b6c-d17d5a187c12/scratchpad/jest-m18
ulimit -u $(( $(ps -eLf --no-headers | wc -l) + 1024 )) 2>/dev/null || true
nice node --max-old-space-size=6144 ../../node_modules/jest/bin/jest.js --cacheDirectory=/tmp/claude-1000/-home-nate-Oxy-Bloom/ddd1cca7-1c43-4a3d-9b6c-d17d5a187c12/scratchpad/jest-m18 --watchAll=false --maxWorkers=3 --forceExit --json --outputFile=$L/m17/render-$1.json --config __perf__/lang-proof/all/jest.render.config.js --runTestsByPath __perf__/lang-proof/all/all*.test.tsx > $L/m17/render-$1.log 2>&1
$L/m13/revert.sh > /dev/null
python3 - $L/m17/render-$1.json <<'PY'
import json,sys,re
d=json.load(open(sys.argv[1])); ok=[];bad=[]
for r in d['testResults']:
    if not r['assertionResults']:
        bad.append((r['name'].split('/')[-1], 'suite failed: ' + re.sub(r'\x1b\[[0-9;]*m','',r.get('message') or '').strip().split('\n')[0][:120]))
    for a in r['assertionResults']:
        f=a['ancestorTitles'][0] if a['ancestorTitles'] else a['fullName']
        (ok if a['status']=='passed' else bad).append((f, re.sub(r'\x1b\[[0-9;]*m','',(a['failureMessages'] or [''])[0]).strip().split('\n')[0][:140]))
print(f"render cases: {len(ok)} match, {len(bad)} differ"); 
for f,m in bad: print('  ',f,'|',m)
json.dump([f for f,_ in ok],open(sys.argv[1].replace('.json','-ok.json'),'w'))
PY
