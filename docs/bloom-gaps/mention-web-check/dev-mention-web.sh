#!/bin/zsh
# Mention's web with `bloom dev web` (live reload + inspector) on http://localhost:4320.
# The compiler is scratch/mention-shell of Bloom (web-app6 + claude/dom-gaps-mention + origin/main + G13), built into mention-shell-target.
# usage: dev-mention-web.sh [--dev] [--no-build]
#   default: the static DOM build on 4320 (a rebuild per run). --dev: `bloom dev web` (live reload); today it compiles but the page
#   dies on a duplicate `import { RiLink }` (see docs/bloom-gaps/g15-dom-web.md, "bloom dev web").
set -e
export CARGO_HOME=/Users/nate/Developer/OxyHQ/.android-build/bloom-toolchain/cargo RUSTUP_HOME=/Users/nate/Developer/OxyHQ/.android-build/bloom-toolchain/rustup
export PATH=/Users/nate/Developer/OxyHQ/.android-build/bloom-toolchain/node24/bin:$CARGO_HOME/bin:$PATH
export NODE_PATH=/Users/nate/Developer/OxyHQ/Bloom/.worktrees/sheet-optical-scope/node_modules
export CARGO_TARGET_DIR=/Users/nate/Developer/OxyHQ/.android-build/bloom-toolchain/mention-shell-target
CHECK=/Users/nate/Developer/OxyHQ/.android-build/mention-web-check
PROBE=/Users/nate/Developer/OxyHQ/.android-build/dom-web-probe
MODE=static; NOBUILD=0
for a in "$@"; do [ "$a" = "--dev" ] && MODE=dev; [ "$a" = "--no-build" ] && NOBUILD=1; done
if [ "$NOBUILD" = 0 ]; then
  (cd /Users/nate/Developer/OxyHQ/Bloom/.worktrees/mention-shell/packages/bloom-language-compiler && touch crates/lang/src/dom_runtime.rs && cargo build -p bloomc --locked --offline 2>&1 | tail -1)
  python3 -I $CHECK/prepare.py
fi
for p in 4320 4322; do lsof -ti tcp:$p | xargs kill 2>/dev/null || true; done
nohup bun $PROBE/cors-proxy-mention.mjs 4322 > /tmp/cors-4322.log 2>&1 &
cd $CHECK/app
if [ "$MODE" = dev ]; then
  nohup $CARGO_TARGET_DIR/debug/bloom dev web --port 4320 --view Mention/MentionWebApp > /tmp/dev-4320.log 2>&1 &
  sleep 8; tail -5 /tmp/dev-4320.log
else
  [ "$NOBUILD" = 0 ] && $CARGO_TARGET_DIR/debug/bloom build web --renderer dom --view Mention/MentionWebApp 2>&1 | grep -v '^warning' | tail -3
  nohup bun $PROBE/serve.mjs $CHECK/app/.bloom/dist/web 4320 > /tmp/serve-4320.log 2>&1 &
  sleep 1; cat /tmp/serve-4320.log
fi
