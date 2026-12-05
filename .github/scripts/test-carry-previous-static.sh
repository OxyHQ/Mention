#!/usr/bin/env bash
set -euo pipefail

script="$(cd "$(dirname "$0")" && pwd)/carry-previous-static.sh"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

fail() { echo "FAIL: $1" >&2; exit 1; }

font_dir="assets/__node_modules/@oxy.so/bloom/lib/module/fonts/assets"
mkdir -p "$work/dist/_expo/static/js/web" "$work/prev/_expo/static/js/web" "$work/dist/$font_dir" "$work/prev/$font_dir"
echo new-entry >"$work/dist/_expo/static/js/web/entry-bbbbbbbb.js"
echo new-common >"$work/dist/_expo/static/js/web/__common-bbbbbbbb.js"
echo new-font >"$work/dist/$font_dir/Inter.bbbbbbbb.woff2"
echo old-common >"$work/prev/_expo/static/js/web/__common-aaaaaaaa.js"
echo old-entry >"$work/prev/_expo/static/js/web/entry-aaaaaaaa.js"
echo old-font >"$work/prev/$font_dir/Inter.aaaaaaaa.woff2"
# Same name in both: the new release's copy wins.
echo stale >"$work/prev/_expo/static/js/web/__common-bbbbbbbb.js"
echo stale >"$work/prev/$font_dir/Inter.bbbbbbbb.woff2"
# Anything outside the two hashed trees is not carried.
echo "<html>old</html>" >"$work/prev/index.html"
echo "<html>new</html>" >"$work/dist/index.html"

bash "$script" "$work/dist" "$work/prev" >/dev/null

[[ -f "$work/dist/_expo/static/js/web/__common-aaaaaaaa.js" ]] || fail "the previous chunk was not carried"
[[ -f "$work/dist/_expo/static/js/web/entry-aaaaaaaa.js" ]] || fail "the previous entry was not carried"
[[ "$(cat "$work/dist/_expo/static/js/web/__common-bbbbbbbb.js")" == "new-common" ]] || fail "a carried file overwrote the new release's"
[[ "$(cat "$work/dist/$font_dir/Inter.aaaaaaaa.woff2")" == "old-font" ]] || fail "the previous release's font was not carried"
[[ "$(cat "$work/dist/$font_dir/Inter.bbbbbbbb.woff2")" == "new-font" ]] || fail "a carried asset overwrote the new release's"
[[ "$(cat "$work/dist/index.html")" == "<html>new</html>" ]] || fail "the document was touched"
[[ ! -e "$work/dist/_expo/static/index.html" && ! -e "$work/dist/assets/index.html" ]] || fail "a file outside the hashed trees was carried"

# Idempotent: a second run changes nothing.
bash "$script" "$work/dist" "$work/prev" >/dev/null
[[ "$(find "$work/dist/_expo/static" "$work/dist/assets" -type f | wc -l)" == "6" ]] || fail "a second run changed the file count"

# No previous release: a notice, not a failure.
bash "$script" "$work/dist" "$work/missing" >/dev/null || fail "a missing previous release failed the deploy"

# No static dir in the build: refuse.
mkdir -p "$work/empty"
if bash "$script" "$work/empty" "$work/prev" >/dev/null 2>&1; then fail "carried into a build with no static dir"; fi

echo "carry-previous-static: all cases passed"
