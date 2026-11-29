#!/usr/bin/env bash
# Prints one SHA-256 for a directory tree: the hash of every regular file's
# path and content, in byte order of the paths. Two trees print the same
# digest only when they hold the same files with the same bytes.
#
# The browser gate's candidate is named by this digest when ci.yml's
# e2e-build uploads it; every e2e shard recomputes it on what it downloaded
# before it tests, and deploy-frontends.yml recomputes it on what it is about
# to promote. So the promoted export is, byte for byte, the one the gate
# tested, or the release stops.
set -euo pipefail

dir="${1:?usage: tree-digest.sh <dir>}"
if [[ ! -d "$dir" ]]; then
  echo "::error::tree-digest.sh: $dir is not a directory." >&2
  exit 1
fi
cd "$dir"
if [[ -n "$(find . ! -type f ! -type d -print -quit)" ]]; then
  echo "::error::tree-digest.sh: $dir holds something that is neither a file nor a directory (a link?); refusing to vouch for it." >&2
  exit 1
fi
count="$(find . -type f | wc -l)"
if [[ "$count" -eq 0 ]]; then
  echo "::error::tree-digest.sh: $dir holds no files." >&2
  exit 1
fi
find . -type f -print0 | LC_ALL=C sort -z | xargs -0 sha256sum | sha256sum | cut -d' ' -f1
