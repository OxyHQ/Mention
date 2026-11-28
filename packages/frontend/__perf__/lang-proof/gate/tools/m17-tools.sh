#!/bin/bash
# tools.sh <name> cli|run <n>|why <file> [ctx]|bless — per-helper copies of m9/build.sh, m2tools/run.sh, m4/why.sh.
# <name> "" is the lead's stack (.worktrees/bloom-lang-mention-18b, target-mention1); "a"/"b" are the forks.
N=$1; shift; cmd=$1; shift
if [ -z "$N" ] || [ "$N" = main ]; then S=/home/nate/Oxy/Bloom/.worktrees/bloom-lang-mention-18b; T=/home/nate/.local/share/bloom-lang/target-mention1
else S=/home/nate/Oxy/Bloom/.worktrees/bloom-lang-mention-10-$N; T=/home/nate/.local/share/bloom-lang/target-mention10-$N; fi
B=$T/debug/bloom; C=/home/nate/.local/share/bloom-lang/corpus-mention1; [ -n "$N" ] && [ "$N" != main ] && C=/home/nate/.local/share/bloom-lang/corpus-mention10-$N; L=/home/nate/.local/share/bloom-lang/m10; M=/home/nate/.local/share/bloom-lang/m2tools
H=/tmp/claude-1000/-home-nate-Oxy-Bloom/ddd1cca7-1c43-4a3d-9b6c-d17d5a187c12/scratchpad/heavy-run.sh
ulimit -u $(( $(ps -eLf --no-headers | wc -l) + 1024 )) 2>/dev/null || true
case $cmd in
  cli) cd $S/packages/bloom-language-compiler; CARGO_TARGET_DIR=$T $H 8 nice cargo build -j ${J:-6} -p bloomc --bin bloom > $L/cli-$N.log 2>&1 || { grep -E '^error' -A8 $L/cli-$N.log | head -40; echo CLI FAILED; exit 1; }; echo "cli $(git -C $S rev-parse --short HEAD)";;
  run) cd $C/packages/frontend; $B migrate --report -j ${J:-6} . > $M/r$1.txt 2>&1; $B migrate -j ${J:-6} . > $M/l$1.txt 2>&1; head -4 $M/r$1.txt;;
  why) X=${2:-1}; cd $C/packages/frontend; f=$1; out=${f%.tsx}; out=${out%.ts}.why$N.bloom
       $B migrate --print "$f" 2>/dev/null | tail -n +2 | awk '/^[^ \/].*: (refused|migrated|needs review)/{exit} {print}' > "$out"
       $B check --allow-ts-imports "$out" 2>&1 | awk -v c=$X '/^error\[/{e=$0; getline; split($2,a,":"); print e"  @"a[2]; n=a[2]; cmd="sed -n "(n-c)","(n+c)"p \"'"$out"'\""; while((cmd|getline l)>0) print "    | "l; close(cmd)}'
       [ -n "$KEEP" ] && echo "kept: $out" || rm -f "$out";;
  print) cd $C/packages/frontend; $B migrate --print "$1" 2>/dev/null | tail -n +2;;
  bless) cd $S/packages/bloom-language-compiler; BLOOM_BLESS=1 CARGO_TARGET_DIR=$T nice cargo test -q -j ${J:-6} -p bloom_migrate --test golden golden >/dev/null 2>&1 || true
       git checkout -- crates/migrate/tests/fixtures/synthetic/component.bloom.snap crates/migrate/tests/fixtures/synthetic/ranges.bloom.snap crates/migrate/tests/fixtures/synthetic/statements.bloom.snap; git status --short crates/migrate/tests/fixtures;;
  golden) cd $S/packages/bloom-language-compiler; CARGO_TARGET_DIR=$T nice cargo test -q -j ${J:-6} -p bloom_migrate --test golden golden 2>&1 | grep -E '^(synthetic|mention)/.*:$|test result';;
esac
