# shellcheck shell=bash
# Sourced by capture-live-static.sh and wait-for-frontend-assets.sh.

# Print every `_expo/static/….js|css` path a file names, one per line.
#
# expo-router names a route's chunk after its file, so a basename may carry
# `[name]`, `[...slug]`, `+not-found` or `(group)`. Those are allowed in the
# basename only: directories stay plain, so a match cannot run from one name
# into the next.
expo_static_names() {
  grep -oE '_expo/static/([A-Za-z0-9_.~@-]+/)*[][A-Za-z0-9_.~@()+-]+\.(js|css)' "$1" || true
}

# Fetch one URL of <origin> and print `<status> <content-type>`.
#
# The shell Worker's asset server answers a literal `[`, `]`, `+` or `@` in a
# path with a 307 to its percent-encoded form (`[name]-….js`, `@oxy.so/…`). That
# one redirect is followed here, and only within <origin>: `--location` would
# carry the access key header to wherever a redirect points. `--globoff`, since
# curl reads `[…]` in a URL as a glob.
#
# Usage: fetch_static <origin> <url> [curl options…]
fetch_static() {
  local origin="$1" url="$2" meta status next type
  shift 2
  local request=(curl --globoff --max-redirs 0 "$@" --write-out '%{http_code}|%{redirect_url}|%{content_type}')
  meta="$("${request[@]}" "$url")" || return
  IFS='|' read -r status next type <<<"$meta"
  if [[ "$status" == 307 && "$next" == "$origin/"* ]]; then
    meta="$("${request[@]}" "$next")" || return
    IFS='|' read -r status next type <<<"$meta"
  fi
  printf '%s %s' "$status" "$type"
}
