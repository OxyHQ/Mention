#!/usr/bin/env bash
# Builds the Bloom web app (`App`, the root layout of app/) into packages/frontend/.bloom/dist/web and checks the result:
#
#   deploy/web/build.sh
#
# BLOOM_CMD is the compiler: `bloom` by default, or any command that runs it, e.g. a pinned release from npm
# (deploy-web.yml): BLOOM_CMD='bunx --package @oxy.so/bloom-language-compiler@<version> bloomc'.
# `--release` builds the production page: it reads https://api.mention.org (a debug build reads the backend's
# localhost port). The app is the package's app (`bloom.json`, its routes app/), whose root view `App` draws
# `app/_layout.web.bloom`; its `NavigationStack` gives the DOM its route table.
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$root/packages/frontend"
# shellcheck disable=SC2086 # BLOOM_CMD is a command line, split on purpose.
${BLOOM_CMD:-bloom} build web --renderer dom --release

dist="$root/packages/frontend/.bloom/dist/web"
for file in index.html entry.js bloom.css; do
  [ -f "$dist/$file" ] || { echo "build.sh: $dist/$file was not written" >&2; exit 1; }
done
# The Worker Bloom writes beside the build (bloom.json's `web`, Bloom ADR 0013), which `wrangler.toml` runs.
worker="$root/packages/frontend/.bloom/dist/web-worker/index.js"
[ -f "$worker" ] || { echo "build.sh: $worker was not written (a compiler without Bloom ADR 0013's Worker?)" >&2; exit 1; }
grep -q 'https://api.mention.org' "$worker" || { echo "build.sh: the Worker does not ask https://api.mention.org for the pages" >&2; exit 1; }
# The API's address is in whichever of the build's scripts holds the module that names it (the entry, or a chunk of it).
grep -a -q 'https://api.mention.org' "$dist"/*.js || { echo "build.sh: the page does not read https://api.mention.org" >&2; exit 1; }
if grep -a -q 'localhost:4110' "$dist"/*.js; then
  echo "build.sh: the bundle reads the backend's localhost port; it was not built with --release" >&2
  exit 1
fi
# No React in a page that claims to have none.
if grep -a -q -E 'react-dom|react-native|react/jsx|jsx-runtime|jsxDEV|__REACT_' "$dist"/*.js; then
  echo "build.sh: the bundle names React" >&2
  exit 1
fi
# What each first load asks for before it draws, within its budget (`check-first-load.mjs` says why).
node "$root/deploy/web/check-first-load.mjs" "$dist" "$root/packages/frontend/.bloom/build-dom/preload.json"
echo "build.sh: $(find "$dist" -type f | wc -l | tr -d ' ') files, $(du -sh "$dist" | cut -f1), in $dist"
