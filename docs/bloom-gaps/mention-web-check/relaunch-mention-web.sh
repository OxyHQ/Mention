#!/bin/zsh
# Builds Mention's web app from its .bloom (DOM renderer, no React) and serves it on http://localhost:4320
# usage: relaunch-mention-web.sh [--no-build]
# The scratch copy (mention-web-check/prepare.py) holds the pure modules + the web host `MentionWeb` and the patch for
# what the DOM renderer does not draw yet; the compiler is web-app6's (`claude/web-app6`) built into mention-web-target.
set -e
source /tmp/bmig/webenv.sh 2>/dev/null || true
export CARGO_HOME=/Users/nate/Developer/OxyHQ/.android-build/bloom-toolchain/cargo RUSTUP_HOME=/Users/nate/Developer/OxyHQ/.android-build/bloom-toolchain/rustup
export PATH=/Users/nate/Developer/OxyHQ/.android-build/bloom-toolchain/node24/bin:$CARGO_HOME/bin:$PATH
export NODE_PATH=/Users/nate/Developer/OxyHQ/Bloom/.worktrees/sheet-optical-scope/node_modules
export CARGO_TARGET_DIR=/Users/nate/Developer/OxyHQ/.android-build/bloom-toolchain/mention-web-target
CHECK=/Users/nate/Developer/OxyHQ/.android-build/mention-web-check
if [ "$1" != "--no-build" ]; then
  (cd /Users/nate/Developer/OxyHQ/Bloom/.worktrees/web-app5/packages/bloom-language-compiler && cargo build -p bloomc --locked --offline 2>&1 | tail -1)
  python3 -I $CHECK/prepare.py
  (cd $CHECK/app && $CARGO_TARGET_DIR/debug/bloom build web --renderer dom 2>&1 | grep -v '^warning' | tail -3)
fi
lsof -ti tcp:4320 | xargs kill 2>/dev/null || true
nohup bun /Users/nate/Developer/OxyHQ/.android-build/dom-web-probe/serve-mention.mjs $CHECK/app/.bloom/dist/web 4320 > /tmp/serve-4320.log 2>&1 &
sleep 1; cat /tmp/serve-4320.log
