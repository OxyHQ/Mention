#!/bin/bash
# gate.sh <tag> <list> [compiler-sha8]: (re)packs the runtime (and the compiler unless given), installs, copies the CLI frozen, writes the list, whole suite, compare, verified.
set -e; L=/home/nate/.local/share/bloom-lang; tag=$1; list=$2
if [ -n "$3" ]; then c=$3; else c=$($L/m17/pack.sh 2>&1 | tail -1 | sed -E 's#.*/compiler-([0-9a-f]{8})\.tgz.*#\1#'); fi
r=$($L/m17/pack-runtime.sh | tail -1 | sed -E 's#.*/runtime-([0-9a-f]{8})\.tgz.*#\1#')
$L/m17/install.sh $c $r
cp $L/target-mention1/debug/bloom $L/m17/bloom-frozen
cp $list $L/m17/list${tag:1}.txt
set +e
for try in 1 2 3; do
  NOJEST=1 $L/m17/verify-all.sh $tag $list 2>&1 | grep -v "test patch\|patch does not apply\|patch failed" > $L/m18/write-$tag.out
  grep -q Segmentation $L/m18/write-$tag.out || break; echo "segfault in write, retry $try"
done
tail -1 $L/m18/write-$tag.out
$L/m18/full.sh $tag | head -1
python3 $L/m17/verified.py $tag ${RENDER:-$L/m17/render-823-ok.json}
