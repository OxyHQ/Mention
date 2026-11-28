#!/bin/bash
# repin-gate.sh: Mention re-pin gates in .worktrees/bloom-repin-22 (typecheck, frontend + shared suites, lint, web build).
W=/home/nate/Oxy/Mention/.worktrees/bloom-repin-22; L=/home/nate/.local/share/bloom-lang/m18; cd $W
ulimit -u $(( $(ps -eLf --no-headers | wc -l) + 1024 )) 2>/dev/null || true
run() { local name=$1; shift; local t0=$(date +%s); nice "$@" > $L/repin-$name.log 2>&1; echo "$name: exit $? ($(( $(date +%s) - t0 ))s)"; }
run typecheck bun run typecheck:frontend
run test-frontend bun run --cwd packages/frontend test --watchAll=false --maxWorkers=4
run test-shared bun run test:shared-types
run test-mcp bun run test:mcp
run lint bun run lint
run build-web bun run build:frontend
