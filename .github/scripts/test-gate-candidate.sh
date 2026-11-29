#!/usr/bin/env bash

# Offline cases for gate-candidate.sh and tree-digest.sh, with `gh` replaced
# by a stub that answers from fixtures.

set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
failures=0
sha=0123456789abcdef0123456789abcdef01234567
d1=$(printf 'a%.0s' {1..64})
d2=$(printf 'b%.0s' {1..64})

expect() {
  if [[ "$3" != "$2" ]]; then
    echo "FAIL $1: want '$2', got '$3'" >&2
    failures=$((failures + 1))
  fi
}

# ── tree-digest.sh ─────────────────────────────────────────────────────────
mkdir -p "$work/a/_expo/js" "$work/b/_expo/js"
for t in a b; do
  echo '<html>' >"$work/$t/index.html"
  echo 'chunk' >"$work/$t/_expo/js/entry-1.js"
  echo '/* 200' >"$work/$t/_redirects"
done
same_a="$(bash "$here/tree-digest.sh" "$work/a")"
same_b="$(bash "$here/tree-digest.sh" "$work/b")"
expect 'identical trees agree' "$same_a" "$same_b"
[[ "$same_a" =~ ^[0-9a-f]{64}$ ]] || { echo "FAIL digest shape: $same_a" >&2; failures=$((failures + 1)); }
echo 'chunk!' >"$work/b/_expo/js/entry-1.js"
expect 'one changed byte differs' differ "$([[ "$(bash "$here/tree-digest.sh" "$work/b")" != "$same_a" ]] && echo differ)"
echo 'chunk' >"$work/b/_expo/js/entry-1.js"
mv "$work/b/_expo/js/entry-1.js" "$work/b/_expo/js/entry-2.js"
expect 'a renamed file differs' differ "$([[ "$(bash "$here/tree-digest.sh" "$work/b")" != "$same_a" ]] && echo differ)"
mv "$work/b/_expo/js/entry-2.js" "$work/b/_expo/js/entry-1.js"
rm "$work/b/_redirects"
expect 'a missing file differs' differ "$([[ "$(bash "$here/tree-digest.sh" "$work/b")" != "$same_a" ]] && echo differ)"
echo '/* 200' >"$work/b/_redirects"
echo extra >"$work/b/extra.txt"
expect 'an extra file differs' differ "$([[ "$(bash "$here/tree-digest.sh" "$work/b")" != "$same_a" ]] && echo differ)"
rm "$work/b/extra.txt"
expect 'restored, it agrees again' "$same_a" "$(bash "$here/tree-digest.sh" "$work/b")"
ln -s index.html "$work/b/link.html"
expect 'a link is refused' 1 "$(bash "$here/tree-digest.sh" "$work/b" >/dev/null 2>&1; echo $?)"
mkdir -p "$work/empty"
expect 'an empty tree is refused' 1 "$(bash "$here/tree-digest.sh" "$work/empty" >/dev/null 2>&1; echo $?)"
expect 'a missing tree is refused' 1 "$(bash "$here/tree-digest.sh" "$work/nowhere" >/dev/null 2>&1; echo $?)"

# ── gate-candidate.sh ──────────────────────────────────────────────────────
mkdir -p "$work/bin"
cat >"$work/bin/gh" <<'STUB'
#!/usr/bin/env bash
path="${@: -1}"
[[ -f "$FIXTURES/fail-$(basename "${path%%\?*}")" ]] && { echo "HTTP 502" >&2; exit 1; }
case "$path" in
  *"/actions/workflows/ci.yml/runs?"*) cat "$FIXTURES/runs.json" ;;
  *"/actions/runs/"*"/jobs?"*) cat "$FIXTURES/jobs.json" ;;
  *"/actions/runs/"*"/artifacts?"*) cat "$FIXTURES/artifacts.json" ;;
  *) echo "unexpected gh call: $*" >&2; exit 2 ;;
esac
STUB
chmod +x "$work/bin/gh"

runs="{\"workflow_runs\":[{\"id\":31,\"event\":\"merge_group\",\"conclusion\":\"success\",\"head_sha\":\"$sha\",\"path\":\".github/workflows/ci.yml\",\"head_repository\":{\"full_name\":\"OxyHQ/Mention\"}}]}"
green='{"jobs":[{"name":"CI complete","conclusion":"success"}]}'
red='{"jobs":[{"name":"CI complete","conclusion":"failure"}]}'
art() { printf '{"name":"%s","expired":%s}' "$1" "${2:-false}"; }
fixture() {
  local dir="$work/$1"
  mkdir -p "$dir"
  printf '%s' "$runs" >"$dir/runs.json"
  printf '%s' "$2" >"$dir/jobs.json"
  printf '{"artifacts":[%s]}' "$3" >"$dir/artifacts.json"
}
fixture one "$green" "$(art "mention-e2e-candidate-$sha-$d1"),$(art "mention-e2e-report-$sha-1-1")"
fixture none "$green" "$(art "mention-e2e-report-$sha-1-1")"
fixture expired "$green" "$(art "mention-e2e-candidate-$sha-$d1" true)"
fixture two "$green" "$(art "mention-e2e-candidate-$sha-$d1"),$(art "mention-e2e-candidate-$sha-$d2")"
fixture other-sha "$green" "$(art "mention-e2e-candidate-fedcba9876543210fedcba9876543210fedcba98-$d1")"
fixture bad-name "$green" "$(art "mention-e2e-candidate-$sha-$d1-extra")"
fixture red-gate "$red" "$(art "mention-e2e-candidate-$sha-$d1")"
fixture artifacts-down "$green" ''
touch "$work/artifacts-down/fail-artifacts"

run() {
  local output_file="$work/output" status=0
  : >"$output_file"
  env -i PATH="$work/bin:$PATH" FIXTURES="$work/$1" GITHUB_OUTPUT="$output_file" \
    GITHUB_REPOSITORY=OxyHQ/Mention DEPLOY_SHA="$sha" bash "$here/gate-candidate.sh" >/dev/null 2>&1 || status=$?
  echo "$status $(tr '\n' ' ' <"$output_file")"
}
expect one "0 promote=true run=31 name=mention-e2e-candidate-$sha-$d1 digest=$d1 " "$(run one)"
expect none '0 promote=false ' "$(run none)"
expect expired '0 promote=false ' "$(run expired)"
expect two-candidates '0 promote=false ' "$(run two)"
expect other-sha '0 promote=false ' "$(run other-sha)"
expect bad-name '0 promote=false ' "$(run bad-name)"
expect red-gate-is-not-verified '0 promote=false ' "$(run red-gate)"
[[ "$(run artifacts-down)" == 0* ]] && { echo "FAIL artifacts-down: an API failure must be red" >&2; failures=$((failures + 1)); }

if [[ $failures -gt 0 ]]; then
  echo "test-gate-candidate: $failures failure(s)" >&2
  exit 1
fi
echo "tree-digest and gate-candidate: all cases passed"
