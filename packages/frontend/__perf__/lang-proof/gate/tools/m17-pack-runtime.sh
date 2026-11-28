#!/bin/bash
# pack-runtime.sh: the stack's @oxy.so/bloom-language source (src, spec, codemod table) as packs-mention17/runtime-<sha8>.tgz, version 2.1.0-local, no scripts.
set -e
S=/home/nate/Oxy/Bloom/.worktrees/bloom-lang-mention-18b/packages/bloom-language; P=/home/nate/.local/share/bloom-lang/packs-mention17
T=$(mktemp -d); mkdir -p $T/package/spec $T/package/codemod
cp -r $S/src $T/package/; cp $S/LICENSE $T/package/; cp $S/spec/language.json $S/spec/entries.generated.json $T/package/spec/; cp $S/codemod/classnames.generated.json $T/package/codemod/
find $T/package/src -type d -name __tests__ -prune -exec rm -rf {} +
python3 - $S/package.json $T/package/package.json <<'PY'
import json,sys
d=json.load(open(sys.argv[1])); d['version']='2.1.0-local'; d.pop('scripts',None)
open(sys.argv[2],'w').write(json.dumps(d,indent=2))
PY
(cd $T && tar czf out.tgz package); h=$(sha256sum $T/out.tgz | cut -c1-8); mv $T/out.tgz $P/runtime-$h.tgz; rm -rf $T; echo "$P/runtime-$h.tgz ($(git -C $S rev-parse --short HEAD))"
