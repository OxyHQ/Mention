#!/usr/bin/env bash

# Offline cases for release-reconcile.sh, with `gh` and the merge-queue
# predicate replaced by stubs that answer from fixtures. What matters: the
# scheduled net releases main's head only when it is old enough, unreleased,
# alone and proven, and an API failure is red, never a release.

set -euo pipefail

script="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/release-reconcile.sh"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
failures=0
sha=0123456789abcdef0123456789abcdef01234567
other=fedcba9876543210fedcba9876543210fedcba98
# The head landed at 2026-12-02T17:17:38Z; "now" is 50 minutes later.
landed=2026-12-02T17:17:38Z
now=$(date -u -d "$landed + 50 minutes" +%s)

mkdir -p "$work/bin"
cat >"$work/bin/gh" <<'STUB'
#!/usr/bin/env bash
# Answers `gh api <path> [--jq <filter>]` from $FIXTURES.
args=("$@"); path="" jq_filter=""
for ((i = 1; i < ${#args[@]}; i++)); do
  case "${args[i]}" in
    --jq) jq_filter="${args[i + 1]}"; i=$((i + 1)) ;;
    -*) ;;
    *) [[ -z "$path" ]] && path="${args[i]}" ;;
  esac
done
case "$path" in
  *"/git/ref/tags/deployed/frontend") file="$FIXTURES/marker.json" ;;
  *"/commits/"*) file="$FIXTURES/commit.json" ;;
  *"/actions/workflows/deploy-frontends.yml/runs?"*) file="$FIXTURES/deploys.json" ;;
  *"/actions/workflows/ci.yml/runs?"*) file="$FIXTURES/ci-filtered.json" ;;
  *"/actions/runs?"*"page=1") file="$FIXTURES/runs-1.json" ;;
  *"/actions/runs?"*) file="$FIXTURES/runs-later.json" ;;
  *) echo "unexpected gh call: $*" >&2; exit 2 ;;
esac
[[ -f "$FIXTURES/fail-${file##*/}" ]] && { echo "HTTP 502" >&2; exit 1; }
[[ -f "$file" ]] || file="$FIXTURES/../defaults/${file##*/}"
if [[ -n "$jq_filter" ]]; then jq -r "$jq_filter" "$file"; else cat "$file"; fi
STUB
chmod +x "$work/bin/gh"

# The merge-queue predicate: prints $VERIFIED_RUN, or fails when asked to.
cat >"$work/bin/verified.sh" <<'STUB'
#!/usr/bin/env bash
[[ -f "$FIXTURES/fail-verified" ]] && exit 1
[[ -f "$FIXTURES/verified" ]] && cat "$FIXTURES/verified"
exit 0
STUB

ci_run() {
  local id="$1" event="$2" conclusion="$3" head="${4:-$sha}" branch="${5:-main}" repo="${6:-OxyHQ/Mention}" path="${7:-.github/workflows/ci.yml}"
  printf '{"id":%s,"event":"%s","status":"completed","conclusion":"%s","head_sha":"%s","head_branch":"%s","path":"%s","head_repository":{"full_name":"%s"}}' \
    "$id" "$event" "$conclusion" "$head" "$branch" "$path" "$repo"
}
runs() { local IFS=,; printf '{"workflow_runs":[%s]}' "$*"; }

mkdir -p "$work/defaults"
printf '{"object":{"sha":"%s"}}' "$other" >"$work/defaults/marker.json"
printf '{"commit":{"committer":{"date":"%s"}}}' "$landed" >"$work/defaults/commit.json"
runs '{"id":900,"status":"completed"}' '{"id":7,"status":"in_progress"}' >"$work/defaults/deploys.json"
runs >"$work/defaults/ci-filtered.json"
runs >"$work/defaults/runs-1.json"
runs >"$work/defaults/runs-later.json"

case_dir() { mkdir -p "$work/$1"; echo "$work/$1"; }

d=$(case_dir queue-verified); echo 4242 >"$d/verified"
d=$(case_dir push-ci-filtered); runs "$(ci_run 31 push success)" >"$d/ci-filtered.json"
# The filtered index lags: only the unfiltered newest runs know the push run.
d=$(case_dir push-ci-unfiltered); runs "$(ci_run 32 pull_request success)" "$(ci_run 33 push success)" >"$d/runs-later.json"
d=$(case_dir unproven); runs "$(ci_run 34 push failure)" "$(ci_run 35 push success "$other")" "$(ci_run 36 push success "$sha" feature)" "$(ci_run 37 push success "$sha" main someone/Mention)" "$(ci_run 38 push success "$sha" main OxyHQ/Mention .github/workflows/evil.yml)" >"$d/runs-1.json"
d=$(case_dir already-live); printf '{"object":{"sha":"%s"}}' "$sha" >"$d/marker.json"; echo 4242 >"$d/verified"
d=$(case_dir too-young); printf '{"commit":{"committer":{"date":"%s"}}}' "$(date -u -d "@$((now - 600))" +%FT%TZ)" >"$d/commit.json"; echo 4242 >"$d/verified"
d=$(case_dir in-flight); runs '{"id":900,"status":"completed"}' '{"id":901,"status":"queued"}' >"$d/deploys.json"; echo 4242 >"$d/verified"
d=$(case_dir marker-down); touch "$d/fail-marker.json"; echo 4242 >"$d/verified"
d=$(case_dir commit-down); touch "$d/fail-commit.json"; echo 4242 >"$d/verified"
d=$(case_dir deploys-down); touch "$d/fail-deploys.json"; echo 4242 >"$d/verified"
d=$(case_dir verified-down); touch "$d/fail-verified"
d=$(case_dir runs-down); touch "$d/fail-runs-1.json"

# Prints "<exit> <outputs>". This run's own id is 7 (in progress, ignored).
run() {
  local name="$1" output_file="$work/output" status=0
  shift
  : >"$output_file"
  env -i PATH="$work/bin:$PATH" FIXTURES="$work/$name" GITHUB_OUTPUT="$output_file" \
    GITHUB_REPOSITORY=OxyHQ/Mention GITHUB_RUN_ID=7 DEPLOY_SHA="$sha" NOW_EPOCH="$now" \
    MERGE_QUEUE_VERIFIED="$work/bin/verified.sh" "$@" bash "$script" >/dev/null 2>&1 || status=$?
  echo "$status $(tr '\n' ' ' <"$output_file")"
}

expect() {
  local case_name="$1" want="$2" got="$3"
  if [[ "$got" != "$want" ]]; then
    echo "FAIL $case_name: want '$want', got '$got'" >&2
    failures=$((failures + 1))
  fi
}

# Proven, old enough, unreleased, alone: released.
expect 'queue-verified-releases' '0 release=true ' "$(run queue-verified)"
expect 'push-ci-filtered-releases' '0 release=true ' "$(run push-ci-filtered)"
expect 'push-ci-unfiltered-releases' '0 release=true ' "$(run push-ci-unfiltered)"

# Everything else releases nothing.
expect 'unproven-skips' '0 release=false ' "$(run unproven)"
expect 'already-live-skips' '0 release=false ' "$(run already-live)"
expect 'too-young-skips' '0 release=false ' "$(run too-young)"
expect 'in-flight-skips' '0 release=false ' "$(run in-flight)"
expect 'min-age-is-configurable' '0 release=false ' "$(run queue-verified RECONCILE_MIN_AGE_SECONDS=3600)"

# API failures are red, never a release and never a quiet skip.
for name in marker-down commit-down deploys-down verified-down runs-down; do
  expect "$name-fails" '1 ' "$(run "$name")"
done

# Refusals.
expect 'short-sha' '1 ' "$(run queue-verified DEPLOY_SHA="${sha:0:12}")"

if [[ "$failures" -gt 0 ]]; then
  echo "$failures release-reconcile case(s) failed" >&2
  exit 1
fi
echo "release-reconcile: all cases passed"
