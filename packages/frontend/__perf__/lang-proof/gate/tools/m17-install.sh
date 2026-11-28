#!/bin/bash
# install.sh <compiler-sha8> <runtime-sha8>: unpacks packs-mention17's packs into both Mention harnesses' node_modules, clears Jest's cache.
set -e; P=/home/nate/.local/share/bloom-lang/packs-mention17
for h in bloom-lang-postitem lang-m13-render; do N=/home/nate/Oxy/Mention/.worktrees/$h/node_modules/@oxy.so
  for pkg in bloom-language-compiler:compiler-$1 bloom-language:runtime-$2; do d=${pkg%%:*}; t=${pkg##*:}
    rm -rf $N/$d; mkdir -p $N/$d; tar xzf $P/$t.tgz -C $N/$d --strip-components=1; done; done
rm -rf /tmp/claude-1000/-home-nate-Oxy-Bloom/ddd1cca7-1c43-4a3d-9b6c-d17d5a187c12/scratchpad/jest-m18; echo "installed compiler-$1 runtime-$2"
