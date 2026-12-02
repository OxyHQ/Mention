#!/usr/bin/env bash
# Offline cases for live-frontend-sha.sh, with wrangler stubbed and a local
# origin for the deployed/frontend marker.
set -euo pipefail

script="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/live-frontend-sha.sh"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
failures=0
git_quiet() { git -c init.defaultBranch=main -c user.name=t -c user.email=t@example.invalid "$@" >/dev/null 2>&1; }
git_quiet init --bare "$work/origin.git"
git_quiet clone "$work/origin.git" "$work/checkout"
git_quiet -C "$work/checkout" commit --allow-empty -m first
marker="$(git -C "$work/checkout" rev-parse HEAD)"
git_quiet -C "$work/checkout" push origin HEAD:refs/heads/main
tagged=0123456789abcdef0123456789abcdef01234567

cat >"$work/wrangler" <<'STUB'
#!/usr/bin/env bash
case "$1 $2" in
  "deployments status") cat "$FIXTURES/status.json" ;;
  "versions view") cat "$FIXTURES/version.json" ;;
  *) echo "unexpected: $*" >&2; exit 2 ;;
esac
STUB
chmod +x "$work/wrangler"

fixture() {
  mkdir -p "$work/$1"
  printf '%s' "$2" >"$work/$1/status.json"
  printf '%s' "$3" >"$work/$1/version.json"
}
one='{"versions":[{"version_id":"v1","percentage":100}]}'
fixture tagged "$one" "{\"annotations\":{\"workers/tag\":\"$tagged\"}}"
fixture untagged "$one" '{"annotations":{"workers/triggered_by":"version_upload"}}'
fixture split '{"versions":[{"version_id":"v1","percentage":90},{"version_id":"v2","percentage":10}]}' '{}'
fixture bad-tag "$one" '{"annotations":{"workers/tag":"release-12"}}'

run() {
  local out="$work/output" status=0
  : >"$out"
  (cd "$work/checkout" && env -i PATH="$PATH" HOME="$work" GITHUB_OUTPUT="$out" FIXTURES="$work/$1" WRANGLER="$work/wrangler" bash "$script") >/dev/null 2>&1 || status=$?
  echo "$status $(tr '\n' ' ' <"$out")"
}
expect() {
  if [[ "$3" != "$2" ]]; then echo "FAIL $1: want '$2', got '$3'" >&2; failures=$((failures + 1)); fi
}

expect tagged "0 live=$tagged source=worker " "$(run tagged)"
expect untagged-without-marker '1 ' "$(run untagged)"
git_quiet -C "$work/checkout" push origin "$marker:refs/tags/deployed/frontend"
expect untagged-uses-marker "0 live=$marker source=marker " "$(run untagged)"
expect a-tag-that-is-no-commit-uses-marker "0 live=$marker source=marker " "$(run bad-tag)"
expect split-is-an-error '1 ' "$(run split)"

if [[ $failures -gt 0 ]]; then
  echo "$failures live-frontend-sha case(s) failed" >&2
  exit 1
fi
echo "live-frontend-sha: all cases passed"
