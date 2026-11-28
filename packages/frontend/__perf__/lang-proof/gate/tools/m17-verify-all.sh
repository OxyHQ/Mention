#!/bin/bash
# verify-all.sh <tag> <list>: reverts the harness, writes every listed file (--write, frozen CLI, test patches), runs the whole frontend Jest suite.
M=/home/nate/.local/share/bloom-lang/m13; L=/home/nate/.local/share/bloom-lang/m17; tag=$1
$M/revert.sh > /dev/null
cd /home/nate/Oxy/Mention/.worktrees/bloom-lang-postitem/packages/frontend
# The old proof corpus (__perf__, never in the main suite) shares the module: aside while written.
rm -rf __perf__/lang-proof/corpus/bloom
# Render cases (m17/render-all.sh): their TS copies in place before --write rewrites importers.
[ -n "$KEEP_OVERLAY" ] && mkdir -p __perf__/lang-proof && cp -r $L/allcases/__perf__/lang-proof/all __perf__/lang-proof/
(cd /home/nate/.local/share/bloom-lang/m16/extra && find . -type f) | while read -r x; do cp "/home/nate/.local/share/bloom-lang/m16/extra/$x" "$x"; done
# m18: modules the harness already holds as .bloom (no .tsx to write), re-migrated by this codemod.
(cd /home/nate/.local/share/bloom-lang/m18/extra && find . -type f) | while read -r x; do cp "/home/nate/.local/share/bloom-lang/m18/extra/$x" "$x"; done
mapfile -t F < "$2"
for f in "${F[@]}"; do p=$M/testpatches/${f//\//_}.pre.patch; [ -f "$p" ] && (cd ../.. && git apply "$p" && echo "pre test patch: $f"); done
[ ${#F[@]} -gt 0 ] && $L/bloom-frozen migrate --write "${F[@]}" > $L/write-$tag.log 2>&1
grep -cE '\.tsx: (migrated|needs review)' $L/write-$tag.log
for f in "${F[@]}"; do p=$M/testpatches/${f//\//_}.patch; [ -f "$p" ] && (cd ../.. && git apply "$p" && echo "test patch: $f"); done
[ -n "$NOJEST" ] && exit 0
# A TS module's transform is cached by its own source only (not the .bloom modules it reads): fresh.
rm -rf /tmp/claude-1000/-home-nate-Oxy-Bloom/ddd1cca7-1c43-4a3d-9b6c-d17d5a187c12/scratchpad/jest-m18
rm -f $L/jest-$tag.json
ulimit -u $(( $(ps -eLf --no-headers | wc -l) + 1024 )) 2>/dev/null || true
flock /tmp/claude-1000/-home-nate-Oxy-Bloom/ddd1cca7-1c43-4a3d-9b6c-d17d5a187c12/scratchpad/jest.lock nice node --max-old-space-size=6144 ../../node_modules/jest/bin/jest.js --cacheDirectory=/tmp/claude-1000/-home-nate-Oxy-Bloom/ddd1cca7-1c43-4a3d-9b6c-d17d5a187c12/scratchpad/jest-m18 --watchAll=false --maxWorkers=4 --forceExit --json --outputFile=$L/jest-$tag.json > $L/jest-$tag.log 2>&1
python3 - "$L/jest-$tag.json" <<'PY'
import json,sys
d=json.load(open(sys.argv[1]))
print(f"suites {d['numPassedTestSuites']}/{d['numTotalTestSuites']} tests {d['numPassedTests']}/{d['numTotalTests']}")
PY
