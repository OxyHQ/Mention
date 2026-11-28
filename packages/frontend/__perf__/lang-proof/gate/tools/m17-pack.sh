#!/bin/bash
# pack.sh: release addon from the mention-10 stack worktree, a local compiler pack to packs-mention17 (compiler-<sha8>.tgz).
set -e
S=/home/nate/Oxy/Bloom/.worktrees/bloom-lang-mention-18b
H=/tmp/claude-1000/-home-nate-Oxy-Bloom/ddd1cca7-1c43-4a3d-9b6c-d17d5a187c12/scratchpad/heavy-run.sh
L=/home/nate/.local/share/bloom-lang/m17; P=/home/nate/.local/share/bloom-lang/packs-mention17
ulimit -u $(( $(ps -eLf --no-headers | wc -l) + 1024 )) 2>/dev/null || true
cd $S/packages/bloom-language-compiler
CARGO_TARGET_DIR=/home/nate/.local/share/bloom-lang/target-mention3-pack $H 12 nice ./scripts/build-addon.sh -j 6 > $L/pack.log 2>&1 || { grep -E '^error' -A5 $L/pack.log | head -30; echo PACK FAILED; exit 1; }
rm -rf $P/stage; mkdir -p $P/stage
node scripts/pack-local.mjs $P/stage | tail -1
rm -f bloom-language-compiler.node bloomc
f=$(ls $P/stage/*.tgz); h=$(sha256sum $f | cut -c1-8); mv $f $P/compiler-$h.tgz; rmdir $P/stage; echo "$P/compiler-$h.tgz ($(git -C $S rev-parse --short HEAD))"
