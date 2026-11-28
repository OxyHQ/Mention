#!/bin/bash
# suites.sh <tag> <suite paths…>: runs the given suites in the harness as it is written now (after `NOJEST=1 m17/verify-all.sh`).
L=/home/nate/.local/share/bloom-lang; tag=$1; shift
cd /home/nate/Oxy/Mention/.worktrees/bloom-lang-postitem/packages/frontend
rm -rf /tmp/claude-1000/-home-nate-Oxy-Bloom/ddd1cca7-1c43-4a3d-9b6c-d17d5a187c12/scratchpad/jest-m18
ulimit -u $(( $(ps -eLf --no-headers | wc -l) + 1024 )) 2>/dev/null || true
nice node --max-old-space-size=6144 ../../node_modules/jest/bin/jest.js --cacheDirectory=/tmp/claude-1000/-home-nate-Oxy-Bloom/ddd1cca7-1c43-4a3d-9b6c-d17d5a187c12/scratchpad/jest-m18 --watchAll=false --maxWorkers=${W:-4} --forceExit --json --outputFile=$L/m18/s-$tag.json --runTestsByPath "$@" > $L/m18/s-$tag.log 2>&1
python3 - $L/m18/s-$tag.json <<'PY'
import json,sys,re
d=json.load(open(sys.argv[1]))
print(f"suites {d['numPassedTestSuites']}/{d['numTotalTestSuites']} tests {d['numPassedTests']}/{d['numTotalTests']}")
for r in d['testResults']:
    k=r['name'].split('packages/frontend/')[1]
    f=[a for a in r['assertionResults'] if a['status']=='failed']
    if r['status']=='passed': print('  PASS',k); continue
    m=re.sub(r'\x1b\[[0-9;]*m','',(f[0]['failureMessages'][0] if f else r.get('message') or '')).strip().split('\n')
    m=[x for x in m if x.strip()]
    print('  FAIL',k,len(f),'|',(f[0]['title'][:70] if f else ''),'|',' / '.join(x.strip()[:160] for x in m[:2]))
PY
