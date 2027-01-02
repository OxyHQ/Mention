#!/usr/bin/env bash
# Read-only smoke check. Supplying the export directory also verifies that
# the production page actually references the release just uploaded.
set -euo pipefail
host="${1:?usage: verify.sh <host> [dist]}"
dist="${2:-}"
work="$(mktemp -d)"
trap 'find "$work" -type f -delete; rmdir "$work"' EXIT
resolve=(--proto '=https')
if [[ -n "${RESOLVE_IP:-}" ]]; then resolve+=(--resolve "$host:443:$RESOLVE_IP"); fi
ua='Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36'
fail() { echo "::error::$*" >&2; exit 1; }
get() {
  local path="$1" expected="$2" status delay
  # An edge can return a new shell before its static assets have propagated.
  # Retry only that split rollout, never an expected 404 or a bad response.
  for delay in 0 2 4 8 16; do
    if (( delay )); then
      echo "$path has not propagated yet, checking again in ${delay}s"
      sleep "$delay"
    fi
    status="$(curl "${resolve[@]}" --silent --show-error --compressed --max-time 30 --retry 2 \
      --user-agent "$ua" --header "Accept: ${3:-*/*}" --output "$work/body" --dump-header "$work/headers" \
      --write-out '%{http_code}' "https://$host$path")" || fail "Could not read https://$host$path"
    [[ "$expected" == 200 && "$status" == 404 && ( "$path" == /_expo/static/* || "$path" == /allo-engine.js ) ]] || break
  done
  if [[ "$status" == 403 ]] && grep -qi '^cf-mitigated: challenge' "$work/headers"; then
    echo "::notice::Cloudflare challenged $path before reaching the Worker. Verify it in a browser."
    return 1
  fi
  [[ "$status" == "$expected" ]] || fail "$path returned $status, expected $expected"
  echo "$path returned $status"
}
entry() {
  grep -Eo '/_expo/static/js/web/entry-[a-f0-9]{32}\.js' "$1" | head -n 1
}
expected=''
if [[ -n "$dist" ]]; then
  expected="$(entry "$dist/index.html")" || fail 'The build has no Expo entry'
fi
observed=''
for path in / /explore; do
  if ! get "$path" 200 'text/html'; then continue; fi
  actual="$(entry "$work/body")" || fail "$path did not serve the Expo app"
  # During rollout two successful requests can reach different Worker versions.
  # Only retry a valid, older shell. Never accept that shell as the new release.
  target="${expected:-$observed}"
  if [[ -n "$target" && "$actual" != "$target" ]]; then
    for wait_seconds in 2 4 8 16; do
      echo "$path returned $actual, waiting ${wait_seconds}s for $target"
      sleep "$wait_seconds"
      get "$path" 200 'text/html' || fail "Could not confirm $path after a version mismatch"
      actual="$(entry "$work/body")" || fail "$path did not serve the Expo app"
      if [[ "$actual" == "$target" ]]; then break; fi
    done
    [[ "$actual" == "$target" ]] || fail "$path still served $actual, expected $target"
  fi
  observed="$actual"
  grep -qi '^content-type: text/html' "$work/headers" || fail "$path is not HTML"
  grep -qi '^cache-control: .*no-\(cache\|store\)' "$work/headers" || fail "$path can retain a stale shell"
  grep -qi '^content-security-policy: .*script-src .*sha256-' "$work/headers" || fail "$path has no script hashes"
  grep -qi '^x-bloom-edge-cache:' "$work/headers" || fail "$path has no origin document"
  grep -q 'data-mention-seo="true"' "$work/body" || fail "$path has no server SEO metadata"
done
if [[ -z "$observed" ]]; then
  echo "::warning::No page passed the zone challenge. Worker content could not be verified from this runner."
fi
if [[ -n "$dist" ]]; then
  grep -Eo '/_expo/static/[^" ]+\.(js|css)' "$dist/index.html" | sort -u >"$work/scripts"
else
  printf '%s\n' "$observed" >"$work/scripts"
fi
while read -r path; do
  [[ -n "$path" ]] || continue
  if ! get "$path" 200; then continue; fi
  grep -qi '^cache-control: .*immutable' "$work/headers" || fail "$path lacks immutable caching"
  case "$path" in
    *.js) grep -qi '^content-type: .*javascript' "$work/headers" || fail "$path is not JavaScript" ;;
    *.css) grep -qi '^content-type: text/css' "$work/headers" || fail "$path is not CSS" ;;
  esac
done <"$work/scripts"
# The dedicated SDK worker is loaded only after sign-in. Check its actual bytes
# separately so a successful public shell cannot hide a broken private route.
if [[ -n "$dist" && -f "$dist/allo-engine.js" ]]; then
  for delay in 0 2 4 8 16; do
    if (( delay )); then sleep "$delay"; fi
    if ! get /allo-engine.js 200; then fail "Could not verify the Allo worker"; fi
    if cmp -s "$work/body" "$dist/allo-engine.js"; then break; fi
  done
  cmp -s "$work/body" "$dist/allo-engine.js" || fail 'Allo worker does not match the SDK'
  grep -qi '^content-type: .*javascript' "$work/headers" || fail 'Allo worker is not JavaScript'
  grep -qi '^cache-control: .*no-store' "$work/headers" || fail 'Allo worker must not be cached'
fi
for path in /_expo/static/js/web/missing-00000000000000000000000000000000.js /chunk-notthere.js; do
  if ! get "$path" 404; then continue; fi
  grep -qi '^cache-control: .*no-store' "$work/headers" || fail "$path can cache a missing file"
  if grep -qi '^content-type: text/html' "$work/headers"; then fail "$path returned a shell"; fi
done
if get /.well-known/assetlinks.json 200; then
  grep -qi '^content-type: application/json' "$work/headers" || fail 'App Links are not JSON'
  grep -q '"org.mention.app"' "$work/body" || fail 'App Links missing org.mention.app'
fi
if get /manifest.json 200; then
  grep -q '"share_target"' "$work/body" || fail 'Missing share target'
fi
for path in /favicon.ico /icons/mention-192.png /icons/mention-512.png /og-image.jpg /watch-og.png; do
  if ! get "$path" 200; then continue; fi
  grep -qi '^content-type: image/' "$work/headers" || fail "$path is not an image"
done
