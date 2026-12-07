#!/usr/bin/env bash
# Builds the Bloom web app (`MentionWebApp`) into packages/frontend/.bloom/dist/web and checks the result:
#
#   deploy/web/build.sh
#
# BLOOM_CMD is the compiler: `bloom` by default, or any command that runs it, e.g. a pinned release from npm
# (deploy-web.yml): BLOOM_CMD='bunx --package @oxy.so/bloom-language-compiler@<version> bloomc'.
# `--release` builds the production page: it reads https://api.mention.org (a debug build reads the backend's
# localhost port). The app is the package's first app target (`Package.bloom`), whose `NavigationStack` gives
# the DOM its route table; with any other target every page fails at start.
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$root/packages/frontend"
# shellcheck disable=SC2086 # BLOOM_CMD is a command line, split on purpose.
${BLOOM_CMD:-bloom} build web --renderer dom --release --view Mention/MentionWebApp

dist="$root/packages/frontend/.bloom/dist/web"
for file in index.html entry.js bloom.css; do
  [ -f "$dist/$file" ] || { echo "build.sh: $dist/$file was not written" >&2; exit 1; }
done
grep -a -q 'https://api.mention.org' "$dist/entry.js" || { echo "build.sh: the page does not read https://api.mention.org" >&2; exit 1; }
if grep -a -q 'localhost:4110' "$dist"/*.js; then
  echo "build.sh: the bundle reads the backend's localhost port; it was not built with --release" >&2
  exit 1
fi
# No React in a page that claims to have none.
if grep -a -q -E 'react-dom|react-native|react/jsx|jsx-runtime|jsxDEV|__REACT_' "$dist"/*.js; then
  echo "build.sh: the bundle names React" >&2
  exit 1
fi
echo "build.sh: $(find "$dist" -type f | wc -l | tr -d ' ') files, $(du -sh "$dist" | cut -f1), in $dist"
