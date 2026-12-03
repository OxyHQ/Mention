#!/usr/bin/env bash
set -euo pipefail

script="$(cd "$(dirname "$0")" && pwd)/capture-live-static.sh"
work="$(mktemp -d)"
server_pid=""
trap '[[ -n "$server_pid" ]] && kill "$server_pid" 2>/dev/null || true; rm -rf "$work"' EXIT

fail() { echo "FAIL: $1" >&2; exit 1; }

site="$work/site"
font_dir="assets/__node_modules/@oxy.so/bloom/lib/module/fonts/assets"
mkdir -p "$site/_expo/static/js/web" "$site/_expo/static/css" "$site/$font_dir" "$site/assets/images"
cat >"$site/index.html" <<'HTML'
<html><link rel="preload" href="/assets/__node_modules/@oxy.so/bloom/lib/module/fonts/assets/Inter.eeee.woff2"><link href="/_expo/static/css/global-aaaa.css"><script src="/_expo/static/js/web/entry-aaaa.js"></script></html>
HTML
echo "body{}" >"$site/_expo/static/css/global-aaaa.css"
echo "inter" >"$site/$font_dir/Inter.eeee.woff2"
# A stylesheet names a font only it loads; a script names an image.
echo '@font-face{src:url(/assets/__node_modules/@oxy.so/bloom/lib/module/fonts/assets/Mono.ffff.woff2)}' >"$site/_expo/static/css/lazy-ffff.css"
echo "mono" >"$site/$font_dir/Mono.ffff.woff2"
echo "png" >"$site/assets/images/logo.9999.png"
# The entry names a lazy chunk by its full path; the lazy chunk names another;
# the entry also names one the live release does not serve.
echo 'load("_expo/static/js/web/lazy-bbbb.js");load("_expo/static/js/web/gone-cccc.js");css("_expo/static/css/lazy-ffff.css");img("/assets/images/logo.9999.png");img("/assets/images/gone.8888.png")' >"$site/_expo/static/js/web/entry-aaaa.js"
echo 'load("_expo/static/js/web/deep-dddd.js")' >"$site/_expo/static/js/web/lazy-bbbb.js"
echo "deep" >"$site/_expo/static/js/web/deep-dddd.js"
# expo-router names a route's chunk after its file. The lazy chunk names these;
# the live release serves all but the last. `[name]` unglobbed would ask curl
# for `n-eeee.js`, so it is only captured if the literal name is fetched.
routes=('[name]-eeee.js' '[statId]-ffff.js' '[...slug]-1111.js' '+not-found-2222.js' '(app)-3333.js')
for file in "${routes[@]}"; do
  echo "$file" >"$site/_expo/static/js/web/$file"
  printf 'load("/_expo/static/js/web/%s");' "$file" >>"$site/_expo/static/js/web/lazy-bbbb.js"
done
printf 'load("/_expo/static/js/web/[gone]-4444.js")' >>"$site/_expo/static/js/web/lazy-bbbb.js"

port=18765
python3 -m http.server "$port" --bind 127.0.0.1 --directory "$site" >/dev/null 2>&1 &
server_pid=$!
for _ in $(seq 1 50); do curl -s "http://127.0.0.1:$port/" >/dev/null && break; sleep 0.1; done

summary="$(bash "$script" "http://127.0.0.1:$port" "$work/out")"
for file in css/global-aaaa.css css/lazy-ffff.css js/web/entry-aaaa.js js/web/lazy-bbbb.js js/web/deep-dddd.js; do
  [[ -f "$work/out/_expo/static/$file" ]] || fail "$file was not captured (the name graph must be followed transitively)"
done
for file in "$font_dir/Inter.eeee.woff2" "$font_dir/Mono.ffff.woff2" assets/images/logo.9999.png; do
  [[ -f "$work/out/$file" ]] || fail "$file was not captured (assets named by the document, a stylesheet or a script)"
done
[[ ! -e "$work/out/_expo/static/js/web/gone-cccc.js" ]] || fail "a name the origin does not serve was captured"
for file in "${routes[@]}"; do
  cmp -s "$site/_expo/static/js/web/$file" "$work/out/_expo/static/js/web/$file" || fail "route chunk $file was not captured"
done
[[ ! -e "$work/out/_expo/static/js/web/[gone]-4444.js" ]] || fail "a route chunk the origin does not serve was captured"
# gone-cccc.js, gone.8888.png and [gone]-4444.js: each seen as a name, none served.
[[ "$summary" == *"(3 named but not served)"* ]] || fail "unexpected summary: $summary"
[[ ! -e "$work/out/assets/images/gone.8888.png" ]] || fail "an asset the origin does not serve was captured"
# The tail of a longer asset path is not a name of its own.
[[ ! -e "$work/out/assets/Inter.eeee.woff2" ]] || fail "a substring of an asset path was taken for a name"
[[ ! -e "$work/out/index.html" ]] || fail "the document was captured"

# An unreachable origin is a notice, not a failure, and leaves nothing behind.
kill "$server_pid"
wait "$server_pid" 2>/dev/null || true
server_pid=""
bash "$script" "http://127.0.0.1:$port" "$work/none" >/dev/null || fail "an unreachable origin failed the deploy"
[[ -z "$(ls -A "$work/none")" ]] || fail "an unreachable origin left files behind"

echo "capture-live-static: all cases passed"
