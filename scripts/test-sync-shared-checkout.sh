#!/usr/bin/env bash
# scripts/sync-shared-checkout.sh fails loudly: a clean sync says OK and lands on upstream; an upstream branch deleted on the
# remote (still the checkout's configured upstream, still in its remote-tracking refs) and a hunk that conflicts with
# upstream each exit non-zero with "sync-shared-checkout: FAILED".
# Run: bash scripts/test-sync-shared-checkout.sh
set -euo pipefail

sync="$(cd "$(dirname "$0")" && pwd)/sync-shared-checkout.sh"
tmp=$(mktemp -d "${TMPDIR:-/tmp}/test-sync-shared-checkout.XXXXXX")
trap 'rm -rf "${tmp}"' EXIT
export BLOOM_SYNC_BACKUP_DIR="${tmp}/backup" GIT_AUTHOR_NAME=test GIT_AUTHOR_EMAIL=test@example.com GIT_COMMITTER_NAME=test GIT_COMMITTER_EMAIL=test@example.com
failures=0
check() {
  if ! eval "$1"; then
    echo "FAIL: $2" >&2
    failures=$((failures + 1))
  fi
}

git init -q --bare -b main "${tmp}/origin.git"
git clone -q "${tmp}/origin.git" "${tmp}/author" 2>/dev/null
(
  cd "${tmp}/author"
  printf 'a\nb\nc\n' >file.txt
  git add file.txt
  git commit -q -m one
  git push -q origin main
  git push -q origin main:old-line
)
git clone -q "${tmp}/origin.git" "${tmp}/shared"

# A clean sync: upstream moved, nothing edited here.
(cd "${tmp}/author" && printf 'a\nb\nc\nd\n' >file.txt && git commit -q -am two && git push -q origin main)
out=$(cd "${tmp}/shared" && bash "${sync}" 2>&1) && status=0 || status=$?
check '[ "${status}" -eq 0 ]' "a clean sync exits 0 (${status}): ${out}"
check 'grep -q "sync-shared-checkout: OK" <<<"${out}"' "a clean sync says OK: ${out}"
check '[ "$(git -C "${tmp}/shared" rev-parse HEAD)" = "$(git -C "${tmp}/author" rev-parse HEAD)" ]' 'a clean sync lands on upstream'

# A hunk that conflicts with upstream.
printf 'a\nB here\nc\nd\n' >"${tmp}/shared/file.txt"
(cd "${tmp}/author" && printf 'a\nB upstream\nc\nd\n' >file.txt && git commit -q -am three && git push -q origin main)
out=$(cd "${tmp}/shared" && bash "${sync}" 2>&1) && status=0 || status=$?
check '[ "${status}" -ne 0 ]' "a conflicting hunk fails the sync: ${out}"
check 'grep -q "sync-shared-checkout: FAILED: 1 file(s) left" <<<"${out}"' "a conflicting hunk is reported: ${out}"
check 'grep -q "B here" "${tmp}/shared/file.txt"' 'the conflicting edit is kept'
git -C "${tmp}/shared" checkout -q -- file.txt

# An upstream deleted on the remote: the checkout still tracks it, and still has origin/old-line.
git -C "${tmp}/shared" checkout -q -b old-line --track origin/old-line
git -C "${tmp}/author" push -q origin --delete old-line
out=$(cd "${tmp}/shared" && bash "${sync}" 2>&1) && status=0 || status=$?
check '[ "${status}" -ne 0 ]' "a deleted upstream fails the sync: ${out}"
check 'grep -q "sync-shared-checkout: FAILED: origin/old-line does not exist" <<<"${out}"' "a deleted upstream is named: ${out}"
# Run again, the remote-tracking ref already pruned: the configured upstream is gone.
out=$(cd "${tmp}/shared" && bash "${sync}" 2>&1) && status=0 || status=$?
check '[ "${status}" -ne 0 ]' "a gone configured upstream fails the sync: ${out}"
check 'grep -q "upstream (old-line) is gone" <<<"${out}"' "a gone configured upstream is named: ${out}"
# Naming the line syncs.
out=$(cd "${tmp}/shared" && bash "${sync}" origin/main 2>&1) && status=0 || status=$?
check '[ "${status}" -eq 0 ]' "an explicit origin/main syncs: ${out}"

if [ "${failures}" -gt 0 ]; then
  exit 1
fi
echo "sync-shared-checkout: loud on every failure (clean, conflicting hunk, deleted upstream, gone upstream)."
