#!/usr/bin/env bash
# Wait until an origin serves every chunk a document names, steadily.
#
# The two-step promotion (deploy-frontends.yml) first deploys a BRIDGE version:
# the live document with this release's hashed files beside the live ones. Only
# once every edge serves this release's chunks may the new document go live:
# a Worker version takes seconds to reach every Cloudflare location, and a
# document that arrives before its chunks boots blank (12-02 14:05:37Z,
# `/feeds/new`, 11 s after #2325's version went live: its own `__common` and
# `_layout` answered 404 from a location still on the previous version).
#
# "Steadily" is the point: one good answer proves only one location. Every
# name must answer 200 with a non-HTML type on ROUNDS consecutive rounds,
# INTERVAL seconds apart; any miss restarts the count. Gives up after TIMEOUT
# seconds with a non-zero exit, which stops the promotion with the bridge
# live: the previous document with both releases' files, a strict superset
# of what was live before.
#
# Usage: wait-for-frontend-assets.sh <origin> <index.html>
#   WEB_SHELL_ACCESS_KEY, when set, is sent as the shell Worker's access header.
#   ROUNDS (default 5), INTERVAL (default 3), TIMEOUT (default 180).
set -uo pipefail

# shellcheck source=expo-static-names.sh
source "$(dirname "${BASH_SOURCE[0]}")/expo-static-names.sh"

origin="${1:?usage: wait-for-frontend-assets.sh <origin> <index.html>}"
document="${2:?usage: wait-for-frontend-assets.sh <origin> <index.html>}"
key="${WEB_SHELL_ACCESS_KEY:-}"
rounds="${ROUNDS:-5}"
interval="${INTERVAL:-3}"
timeout="${TIMEOUT:-180}"

mapfile -t names < <(expo_static_names "$document" | sort -u)
if [[ "${#names[@]}" -eq 0 ]]; then
  echo "::error::$document names no _expo/static file; nothing to wait for is not a proof."
  exit 1
fi

auth=()
if [[ -n "$key" ]]; then
  auth=(--header "X-Mention-Shell-Key: $key")
fi

serves_all() {
  local name meta
  for name in "${names[@]}"; do
    meta="$(curl --globoff --silent --max-time 15 --max-redirs 0 "${auth[@]}" --output /dev/null \
      --write-out '%{http_code} %{content_type}' "$origin/$name")" || meta=""
    if [[ "$meta" != 200* || "$meta" == *text/html* ]]; then
      echo "  $name: ${meta:-no answer}"
      return 1
    fi
  done
}

deadline=$((SECONDS + timeout))
streak=0
while ((SECONDS < deadline)); do
  if serves_all; then
    streak=$((streak + 1))
    if ((streak >= rounds)); then
      echo "$origin served all ${#names[@]} file(s) on $rounds consecutive rounds."
      exit 0
    fi
  else
    streak=0
  fi
  sleep "$interval"
done
echo "::error::$origin did not serve all ${#names[@]} file(s) of the new document on $rounds consecutive rounds within ${timeout}s."
exit 1
