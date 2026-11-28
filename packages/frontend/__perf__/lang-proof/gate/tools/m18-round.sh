#!/bin/bash
# round.sh <n>: CLI, measurement l<n>, list, gate g<n> (fresh packs), render cases r<n>, verified with them.
L=/home/nate/.local/share/bloom-lang; n=$1; FE=/home/nate/Oxy/Mention/.worktrees/bloom-lang-postitem/packages/frontend
J=8 $L/m17/tools.sh "" cli | tail -1
J=6 $L/m17/tools.sh "" run $n | head -4
$L/m13/revert.sh > /dev/null
grep -E '^\./.*: (migrated|needs review)$' $L/m2tools/l$n.txt | sed -E 's/: (migrated|needs review)$//; s#^\./##' | while read -r f; do [ -f "$FE/$f" ] && echo "$f"; done > $L/m18/list$n.txt
echo "list $(wc -l < $L/m18/list$n.txt)"
$L/m18/gate.sh g$n $L/m18/list$n.txt | tail -3
cp $L/m18/list$n.txt $L/m17/list$n.txt
python3 $L/m17/gen-allcases.py $L/m17/verified-g$n.json > $L/m18/gen-$n.log 2>&1; tail -1 $L/m18/gen-$n.log
$L/m17/render-all.sh $n $L/m18/list$n.txt | head -1
python3 $L/m17/verified.py g$n $L/m17/render-$n-ok.json
