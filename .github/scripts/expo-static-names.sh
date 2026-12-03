# shellcheck shell=bash
# Sourced by capture-live-static.sh and wait-for-frontend-assets.sh.

# Print every `_expo/static/….js|css` path a file names, one per line.
#
# expo-router names a route's chunk after its file, so a basename may carry
# `[name]`, `[...slug]`, `+not-found` or `(group)`. Those are allowed in the
# basename only: directories stay plain, so a match cannot run from one name
# into the next. curl reads `[…]` as a glob: fetch these with `--globoff`.
expo_static_names() {
  grep -oE '_expo/static/([A-Za-z0-9_.~@-]+/)*[][A-Za-z0-9_.~@()+-]+\.(js|css)' "$1" || true
}
