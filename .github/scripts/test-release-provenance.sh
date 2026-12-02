#!/usr/bin/env bash

# Offline cases for release-provenance.sh, with `gh` replaced by a stub that
# answers from fixtures. The cases that matter are the exclusivity table (each
# commit is released by exactly one path) and the refusals: an API failure must
# be red, never read as "not verified", and a merge_group run that is green but
# whose `CI complete` is not must not vouch for anything.

set -euo pipefail

script="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/release-provenance.sh"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
failures=0
sha=0123456789abcdef0123456789abcdef01234567

mkdir -p "$work/bin"
cat >"$work/bin/gh" <<'STUB'
#!/usr/bin/env bash
# Answers `gh api [--paginate] <path>` from $FIXTURES.
path="${@: -1}"
case "$path" in
  *"/actions/workflows/ci.yml/runs?"*) file="$FIXTURES/runs.json" ;;
  *"/actions/runs/"*"/jobs?"*) id="${path#*/actions/runs/}"; file="$FIXTURES/jobs-${id%%/*}.json" ;;
  *"/actions/runs?"*)
    # The unfiltered list of the newest runs; page 1 only.
    [[ -f "$FIXTURES/fail-recent" ]] && { echo "HTTP 502" >&2; exit 1; }
    case "$path" in *"page=1") ;; *) echo '{"workflow_runs":[]}'; exit 0 ;; esac
    file="$FIXTURES/recent.json"
    [[ -f "$file" ]] || { echo '{"workflow_runs":[]}'; exit 0; } ;;
  *) echo "unexpected gh call: $*" >&2; exit 2 ;;
esac
[[ -f "$FIXTURES/fail" ]] && { echo "HTTP 502" >&2; exit 1; }
cat "$file"
STUB
chmod +x "$work/bin/gh"

fixture() {
  # fixture <name> <runs-json> [<run-id> <jobs-json>]...
  local dir="$work/$1"
  mkdir -p "$dir"
  printf '%s' "$2" >"$dir/runs.json"
  shift 2
  while [[ $# -gt 0 ]]; do
    printf '%s' "$2" >"$dir/jobs-$1.json"
    shift 2
  done
}

run_json() {
  local id="$1" event="$2" conclusion="$3" repo="${4:-OxyHQ/Mention}" path="${5:-.github/workflows/ci.yml}" head="${6:-$sha}"
  printf '{"id":%s,"event":"%s","conclusion":"%s","head_sha":"%s","path":"%s","head_repository":{"full_name":"%s"}}' \
    "$id" "$event" "$conclusion" "$head" "$path" "$repo"
}
jobs_json() { printf '{"jobs":[{"name":"Test backend","conclusion":"success"},{"name":"CI complete","conclusion":"%s"}]}' "$1"; }

fixture verified "{\"workflow_runs\":[$(run_json 11 merge_group success)]}" 11 "$(jobs_json success)"
fixture none '{"workflow_runs":[]}'
# A Seldon-raced queue run concludes `cancelled` (a race loser) and a rescued
# one `failure` (a Seldon lane rerun hosted): their green CI complete vouches.
# A rescued run with a red gate, or one still running, never does.
fixture rescued-run "{\"workflow_runs\":[$(run_json 12 merge_group failure)]}" 12 "$(jobs_json success)"
fixture raced-run "{\"workflow_runs\":[$(run_json 19 merge_group cancelled)]}" 19 "$(jobs_json success)"
fixture rescued-red-gate "{\"workflow_runs\":[$(run_json 20 merge_group failure)]}" 20 "$(jobs_json failure)"
fixture unfinished-run "{\"workflow_runs\":[$(run_json 21 merge_group '')]}" 21 "$(jobs_json success)"
fixture red-gate "{\"workflow_runs\":[$(run_json 13 merge_group success)]}" 13 "$(jobs_json failure)"
fixture other-sha "{\"workflow_runs\":[$(run_json 14 merge_group success OxyHQ/Mention .github/workflows/ci.yml fedcba9876543210fedcba9876543210fedcba98)]}" 14 "$(jobs_json success)"
fixture other-workflow "{\"workflow_runs\":[$(run_json 15 merge_group success OxyHQ/Mention .github/workflows/evil.yml)]}" 15 "$(jobs_json success)"
fixture fork "{\"workflow_runs\":[$(run_json 16 merge_group success someone/Mention)]}" 16 "$(jobs_json success)"
fixture pull-request "{\"workflow_runs\":[$(run_json 17 pull_request success)]}" 17 "$(jobs_json success)"
fixture api-down '{"workflow_runs":[]}'
touch "$work/api-down/fail"
# The run list answers, the jobs call fails: must still be red.
fixture jobs-down "{\"workflow_runs\":[$(run_json 18 merge_group success)]}"
# The filtered index lags (answers empty) while the newest-runs list already
# holds the green merge_group run: verified (2026-12-02, two releases lost).
fixture stale-index '{"workflow_runs":[]}' 22 "$(jobs_json success)"
printf '{"workflow_runs":[%s,%s]}' "$(run_json 23 push success)" "$(run_json 22 merge_group success)" >"$work/stale-index/recent.json"
# The newest runs hold only another commit's queue run: not verified.
fixture stale-index-other-sha '{"workflow_runs":[]}' 24 "$(jobs_json success)"
printf '{"workflow_runs":[%s]}' "$(run_json 24 merge_group success OxyHQ/Mention .github/workflows/ci.yml fedcba9876543210fedcba9876543210fedcba98)" >"$work/stale-index-other-sha/recent.json"
# The index answers empty and the newest-runs read fails: red, not "no".
fixture recent-down '{"workflow_runs":[]}'
touch "$work/recent-down/fail-recent"
# The index lists the queue run and its CI complete is red: a definite no.
# The newest-runs list must not be read (it fails here, so reading it would
# turn a clean "not verified" into an error).
fixture red-gate-no-scan "{\"workflow_runs\":[$(run_json 25 merge_group failure)]}" 25 "$(jobs_json failure)"
touch "$work/red-gate-no-scan/fail-recent"

# Prints "<exit> <outputs>".
run() {
  local name="$1"
  shift
  local output_file="$work/output"
  : >"$output_file"
  local status=0
  env -i PATH="$work/bin:$PATH" FIXTURES="$work/$name" GITHUB_OUTPUT="$output_file" \
    GITHUB_REPOSITORY=OxyHQ/Mention DEPLOY_SHA="$sha" MERGE_QUEUE_RETRY_DELAY=0 "$@" bash "$script" >/dev/null 2>&1 || status=$?
  echo "$status $(tr '\n' ' ' <"$output_file")"
}

expect() {
  local case_name="$1" want="$2" got="$3"
  if [[ "$got" != "$want" ]]; then
    echo "FAIL $case_name: want '$want', got '$got'" >&2
    failures=$((failures + 1))
  fi
}

push=(GITHUB_EVENT_NAME=push)
fallback=(GITHUB_EVENT_NAME=workflow_run WORKFLOW_RUN_CONCLUSION=success)

# The exclusivity table: exactly one path releases each commit.
expect 'verified-push-releases' '0 release=true ' "$(run verified "${push[@]}")"
expect 'verified-fallback-skips' '0 release=false ' "$(run verified "${fallback[@]}")"
expect 'unverified-push-skips' '0 release=false ' "$(run none "${push[@]}")"
expect 'unverified-fallback-releases' '0 release=true ' "$(run none "${fallback[@]}")"

# Nothing but a green merge_group run of ci.yml, for this SHA, in this repo,
# with a green `CI complete`, counts as verified.
expect 'rescued-run-releases' '0 release=true ' "$(run rescued-run "${push[@]}")"
expect 'raced-run-releases' '0 release=true ' "$(run raced-run "${push[@]}")"
for name in rescued-red-gate unfinished-run red-gate other-sha other-workflow fork pull-request; do
  expect "$name-does-not-verify" '0 release=false ' "$(run "$name" "${push[@]}")"
done

# API failures are red, never a quiet "not verified".
expect 'api-down-push-fails' '1 ' "$(run api-down "${push[@]}")"
expect 'api-down-fallback-fails' '1 ' "$(run api-down "${fallback[@]}")"
expect 'jobs-down-fails' '1 ' "$(run jobs-down "${push[@]}")"

# Refusals.
expect 'fallback-for-failed-ci' '1 ' "$(run none GITHUB_EVENT_NAME=workflow_run WORKFLOW_RUN_CONCLUSION=failure)"
expect 'unknown-event' '1 ' "$(run verified GITHUB_EVENT_NAME=workflow_dispatch)"
expect 'short-sha' '1 ' "$(run verified "${push[@]}" DEPLOY_SHA="${sha:0:12}")"

# The shared predicate on its own, as CI's push fast path calls it: the run id
# on stdout, `verified=` on $GITHUB_OUTPUT, and an API failure is a non-zero
# exit — never an empty "not verified" that would skip the suite.
predicate="$(dirname "$script")/merge-queue-verified.sh"
run_predicate() {
  local name="$1" output_file="$work/output" status=0 stdout
  : >"$output_file"
  stdout="$(env -i PATH="$work/bin:$PATH" FIXTURES="$work/$name" GITHUB_OUTPUT="$output_file" \
    GITHUB_REPOSITORY=OxyHQ/Mention DEPLOY_SHA="$sha" MERGE_QUEUE_RETRY_DELAY=0 bash "$predicate" 2>/dev/null)" || status=$?
  echo "$status [$stdout] $(tr '\n' ' ' <"$output_file")"
}
expect 'predicate-verified' '0 [11] verified=true ' "$(run_predicate verified)"
expect 'predicate-none' '0 [] verified=false ' "$(run_predicate none)"
expect 'predicate-red-gate' '0 [] verified=false ' "$(run_predicate red-gate)"
expect 'predicate-api-down' '1 [] ' "$(run_predicate api-down)"
expect 'predicate-jobs-down' '1 [] ' "$(run_predicate jobs-down)"

# A lagging filtered index is checked against the newest runs.
expect 'stale-index-push-releases' '0 release=true ' "$(run stale-index "${push[@]}")"
expect 'stale-index-fallback-skips' '0 release=false ' "$(run stale-index "${fallback[@]}")"
expect 'predicate-stale-index' '0 [22] verified=true ' "$(run_predicate stale-index)"
expect 'predicate-stale-index-other-sha' '0 [] verified=false ' "$(run_predicate stale-index-other-sha)"
expect 'predicate-recent-down' '1 [] ' "$(run_predicate recent-down)"
expect 'recent-down-push-fails' '1 ' "$(run recent-down "${push[@]}")"
expect 'predicate-red-gate-no-scan' '0 [] verified=false ' "$(run_predicate red-gate-no-scan)"

if [[ "$failures" -gt 0 ]]; then
  echo "$failures release-provenance case(s) failed" >&2
  exit 1
fi
echo "release-provenance: all cases passed"
