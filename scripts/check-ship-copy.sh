#!/usr/bin/env bash
# scripts/ship.sh is Bloom's, byte for byte (Bloom's scripts/ship.sh is the canonical copy; it names no repository, it reads the remote's).
# Mention's copy was taken before Bloom fixed it and crashed the same way (`upstream…: unbound variable` outside a UTF-8 locale).
# A change to ship.sh is made in Bloom first and copied here. Usage: scripts/check-ship-copy.sh (CI's lint job runs it).
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
canonical="$(mktemp "${TMPDIR:-/tmp}/ship-canonical.XXXXXX")"
trap 'rm -f "$canonical"' EXIT
curl -fsSL --retry 3 https://raw.githubusercontent.com/OxyHQ/Bloom/main/scripts/ship.sh -o "$canonical"
if ! cmp -s "$canonical" "$here/ship.sh"; then
  echo "scripts/ship.sh differs from Bloom's (OxyHQ/Bloom main scripts/ship.sh); copy Bloom's here:" >&2
  diff -u "$canonical" "$here/ship.sh" >&2 || true
  exit 1
fi
echo "scripts/ship.sh is Bloom's"
