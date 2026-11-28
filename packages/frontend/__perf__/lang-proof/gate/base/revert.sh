#!/bin/bash
# revert.sh: puts the Mention harness (bloom-lang-postitem) back to base.patch/base.sha (uncommitted pins and imports).
# Keeps m13's own render cases (__perf__/lang-proof/corpus13/).
M=/home/nate/.local/share/bloom-lang/m13; cd /home/nate/Oxy/Mention/.worktrees/bloom-lang-postitem
git -c core.quotepath=off status --porcelain -uall | while IFS= read -r l; do st=${l:0:2}; f=${l:3}
  case "$f" in packages/frontend/__perf__/lang-proof/corpus13/*|packages/frontend/test-support/bloomStrings.setup.ts) continue;; esac
  if [ "$st" = "??" ]; then rm -f -- "$f"; echo "rm $f"; continue; fi
  want=$(awk -v f="$f" 'substr($0,42)==f {print $1}' $M/base.sha)
  have=$( [ -f "$f" ] && sha1sum < "$f" | cut -c1-40 )
  [ -n "$want" ] && [ "$want" = "$have" ] && continue
  git checkout -q -- ":(literal)$f"
  [ -n "$want" ] && git apply --include="$(printf '%s' "$f" | sed 's/[][*?]/\\&/g')" $M/base.patch; echo "restored $f"
done
git -c core.quotepath=off status --porcelain -uall | grep -v -e corpus13/ -e bloomStrings.setup | sed 's/^...//' | sort > $M/now.txt
awk '{print substr($0,42)}' $M/base.sha | sort | comm -3 - $M/now.txt | sed 's/^/DIFF /'
echo "harness: $(wc -l < $M/now.txt) dirty files (base $(wc -l < $M/base.sha))"
