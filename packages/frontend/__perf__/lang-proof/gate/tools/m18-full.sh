#!/bin/bash
# full.sh <tag>: the whole frontend suite in the harness as written now; m17/jest-<tag>.json; compares with the TS baseline.
L=/home/nate/.local/share/bloom-lang; tag=$1
cd /home/nate/Oxy/Mention/.worktrees/bloom-lang-postitem/packages/frontend
rm -rf /tmp/claude-1000/-home-nate-Oxy-Bloom/ddd1cca7-1c43-4a3d-9b6c-d17d5a187c12/scratchpad/jest-m18; rm -f $L/m17/jest-$tag.json
ulimit -u $(( $(ps -eLf --no-headers | wc -l) + 1024 )) 2>/dev/null || true
flock /tmp/claude-1000/-home-nate-Oxy-Bloom/ddd1cca7-1c43-4a3d-9b6c-d17d5a187c12/scratchpad/jest.lock nice node --max-old-space-size=6144 ../../node_modules/jest/bin/jest.js --cacheDirectory=/tmp/claude-1000/-home-nate-Oxy-Bloom/ddd1cca7-1c43-4a3d-9b6c-d17d5a187c12/scratchpad/jest-m18 --watchAll=false --maxWorkers=4 --forceExit --json --outputFile=$L/m17/jest-$tag.json > $L/m17/jest-$tag.log 2>&1
python3 $L/m17/compare.py $tag
