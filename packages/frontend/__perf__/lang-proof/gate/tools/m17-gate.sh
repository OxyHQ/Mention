#!/bin/bash
# gate.sh <l-number>: packs the stack, installs it, writes every measured file of l<N> present in the harness, runs the whole frontend suite, compares with the TS baseline.
set -e; L=/home/nate/.local/share/bloom-lang; n=$1
c=$($L/m17/pack.sh 2>&1 | tail -1 | sed -E 's#.*/compiler-([0-9a-f]{8})\.tgz.*#\1#')
r=$($L/m17/pack-runtime.sh | tail -1 | sed -E 's#.*/runtime-([0-9a-f]{8})\.tgz.*#\1#')
$L/m17/install.sh $c $r
cp $L/target-mention1/debug/bloom $L/m17/bloom-frozen
FE=/home/nate/Oxy/Mention/.worktrees/bloom-lang-postitem/packages/frontend
$L/m13/revert.sh > /dev/null
grep -E '^\./.*: (migrated|needs review)$' $L/m2tools/l$n.txt | sed -E 's/: (migrated|needs review)$//; s#^\./##' | while read -r f; do if [ -f "$FE/$f" ]; then echo "$f"; fi; done > $L/m17/list$n.txt
echo "list: $(wc -l < $L/m17/list$n.txt)"
set +e
$L/m17/verify-all.sh g$n $L/m17/list$n.txt | grep -v "test patch\|patch does not apply\|patch failed"
$L/m13/revert.sh > /dev/null
python3 $L/m17/compare.py g$n
