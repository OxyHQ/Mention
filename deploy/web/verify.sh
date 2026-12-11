#!/usr/bin/env bash
# Checks a deployed Bloom web app with curl alone: the page's head tags, every icon, the manifest and the card picture,
# the headers that keep a beta out of search results and cache hashed chunks, a deep link, and a missing chunk.
#
#   deploy/web/verify.sh beta.example.org            # as the host resolves
#   RESOLVE_IP=1.2.3.4 deploy/web/verify.sh beta.example.org   # before a local resolver knows a new host
#
# Exits 1 when an own file is not 200, an icon is not an image, or a header is missing. A zone's bot protection that
# answers a challenge (403) to a path shows here as a failure of that path: it is the zone's, not the app's.
set -uo pipefail
host="${1:?usage: verify.sh <host>}"
ip="${RESOLVE_IP:-}"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
failed=0
c() {
  if [[ -n "$ip" ]]; then curl --resolve "$host:443:$ip" --max-time 30 -s "$@"; else curl --max-time 30 -s "$@"; fi
}
bad() { echo "  FAIL $*"; failed=1; }

echo "== $host /"
headers="$(c -I "https://$host/")"
echo "$headers" | grep -i -E '^HTTP|content-type|x-robots|cache-control' | tr -d '\r'
echo "$headers" | grep -q -i 'x-robots-tag: noindex' || echo "  (no noindex: expected only once the app is on its normal domain)"
c "https://$host/" -o "$tmp/index.html"
grep -q '<title>' "$tmp/index.html" || bad "no <title>"
echo "== head tags"
grep -o -E '<(title|meta (name|property)="(description|theme-color|application-name|og:[a-z:]+|twitter:[a-z:]+|apple-mobile-web-app-title)"|link rel="(manifest|icon|apple-touch-icon|canonical|preload)")[^>]*>' "$tmp/index.html" | cut -c1-170

echo "== files the page and its manifest name"
{
  grep -o -E '(href|content)="(https?://[^"]*|/[^"]*)\.(ico|png|jpg|webmanifest)"' "$tmp/index.html" | sed -E 's/^(href|content)="//; s/"$//'
  c "https://$host/manifest.webmanifest" | grep -o -E '"src":"[^"]*"' | sed -E 's/"src":"//; s/"$//'
} | sort -u >"$tmp/urls"
while read -r url; do
  case "$url" in
    http*) full="$url" ; own=0 ;;
    *) full="https://$host$url" ; own=1 ;;
  esac
  if [[ $own = 1 ]]; then out="$(c -o "$tmp/file" -w '%{http_code} %{content_type} %{size_download}B' "$full")"; else out="$(curl --max-time 30 -s -o "$tmp/file" -w '%{http_code} %{content_type} %{size_download}B' "$full")"; fi
  echo "$url -> $out | $(file -b "$tmp/file" | cut -c1-70)"
  [[ "$out" == 200* ]] || bad "$url"
  case "$url" in *.png | *.jpg | *.ico) file -b "$tmp/file" | grep -q -i -E 'image|icon' || bad "$url is not an image" ;; esac
done <"$tmp/urls"
manifest="$(c -o /dev/null -w '%{http_code} %{content_type}' "https://$host/manifest.webmanifest")"
echo "/manifest.webmanifest -> $manifest"
[[ "$manifest" == 200* ]] || bad "/manifest.webmanifest"

echo "== chunk, deep link, missing chunk"
chunk="$(c "https://$host/entry.js" | grep -o -E 'chunk-[a-z0-9]+\.js' | head -n 1)"
echo "$chunk: $(c -I "https://$host/$chunk" | grep -i cache-control | tr -d '\r')"
c -I "https://$host/$chunk" | grep -q -i 'immutable' || bad "a hashed chunk is not immutable"
deep="$(c -o /dev/null -w '%{http_code} %{content_type}' -H 'Accept: text/html' -H 'Sec-Fetch-Mode: navigate' "https://$host/@someone")"
echo "/@someone -> $deep"
# A profile nobody has is the backend's real 404, still the app's page.
[[ "$deep" == "200 text/html"* || "$deep" == "404 text/html"* ]] || bad "a deep link does not answer the app's page"
missing="$(c -o /dev/null -w '%{http_code}' "https://$host/chunk-notthere.js")"
echo "missing chunk -> $missing"
[[ "$missing" == 404 ]] || bad "a missing chunk is not 404"
echo "== App Links"
links="$(c -o "$tmp/assetlinks" -w '%{http_code} %{content_type}' "https://$host/.well-known/assetlinks.json")"
echo "/.well-known/assetlinks.json -> $links"
[[ "$links" == "200 application/json"* ]] || bad "assetlinks.json is not 200 JSON"
grep -q '"org.mention.app"' "$tmp/assetlinks" || bad "assetlinks.json does not name org.mention.app"
exit "$failed"
