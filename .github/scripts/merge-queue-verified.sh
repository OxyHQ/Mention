#!/usr/bin/env bash

# Answer ONE question: did this exact commit pass CI in the merge queue?
#
#     VERIFIED = this exact SHA has a CI (`.github/workflows/ci.yml`) run from
#                the `merge_group` event, in this repository, that concluded
#                `success`, and whose `CI complete` job concluded `success`.
#
# Two callers, one predicate, so they can never disagree about a commit:
#
#   * release-provenance.sh (the deploy workflows) — which release path owns
#     the commit;
#   * ci.yml on push to main — whether the commit's full suite already ran,
#     on the very tree now on main, so the push run can skip re-running it.
#
# Prints the verifying run id on stdout, or nothing when there is none. When
# $GITHUB_OUTPUT is set it also writes `verified=true|false` there.
#
# An API error EXITS NON-ZERO and prints nothing. That is not "not verified":
# each caller decides what an unanswerable question means for it, and neither
# may read it as a quiet no.
#
# Inputs: DEPLOY_SHA, GITHUB_REPOSITORY, GH_TOKEN (needs `actions: read`).

set -euo pipefail
# An API failure inside a $(...) below must still stop the script.
shopt -s inherit_errexit

: "${DEPLOY_SHA:?DEPLOY_SHA is required}"
: "${GITHUB_REPOSITORY:?GITHUB_REPOSITORY is required}"

ci_workflow_path='.github/workflows/ci.yml'
required_job='CI complete'

if [[ ! "$DEPLOY_SHA" =~ ^([0-9a-f]{40}|[0-9a-f]{64})$ ]]; then
  echo "::error::DEPLOY_SHA must be a full lowercase Git commit ID." >&2
  exit 1
fi

# Which runs may vouch: a merge_group run of ci.yml for exactly this SHA, in
# this repository. The workflow is addressed by FILE, not by the display name
# "CI", so a second workflow that happens to be called CI cannot vouch for a
# commit.
#
# `cancelled` too: the Seldon race cancels a losing lane, which makes the run
# conclude `cancelled` with CI complete green. `failure` too: a Seldon lane
# that failed on the house network is rescued by a hosted rerun (the `-rescue`
# jobs), and the failed lane makes the run conclude `failure`. The CI complete
# check below is what vouches, for any of the three.
candidate_filter='.workflow_runs[]
  | select(.head_sha == $sha
      and .event == "merge_group"
      and (.conclusion == "success" or .conclusion == "cancelled" or .conclusion == "failure")
      and .head_repository.full_name == $repo
      and (.path == $path or (.path | startswith($path + "@"))))
  | .id'

# How many pages (of 100) of the newest runs the unfiltered read scans, and how
# long to wait before asking a second time.
recent_pages="${MERGE_QUEUE_RECENT_PAGES:-3}"
retry_delay="${MERGE_QUEUE_RETRY_DELAY:-30}"

# Prints the id of the first candidate whose latest `CI complete` is green.
# The run's own conclusion is not trusted alone: `CI complete` is the job
# branch protection requires, and it is the one that asserts every other job
# ran on the path its event demands. Its latest attempt must be green.
#
# Each API answer is fetched into a variable first, so an API failure trips
# `set -e` (the function runs in the caller's shell, never in a pipeline)
# instead of reading as "not green" or "no candidates".
first_green() {
  local run_id jobs
  for run_id in "$@"; do
    jobs="$(gh api --paginate "repos/$GITHUB_REPOSITORY/actions/runs/$run_id/jobs?filter=latest&per_page=100")"
    if jq -e -s --arg job "$required_job" \
      '[.[].jobs[] | select(.name == $job and .conclusion == "success")] | length > 0' <<<"$jobs" >/dev/null; then
      echo "$run_id"
      return 0
    fi
  done
}

candidates() {
  jq -r --arg sha "$DEPLOY_SHA" --arg repo "$GITHUB_REPOSITORY" --arg path "$ci_workflow_path" "$candidate_filter"
}

# The filtered run list (`?head_sha=&event=`) is served from an index that can
# lag the runs by many minutes: on 2026-12-02 it answered empty for two
# queue-merged commits whose green merge_group runs had finished 13 and 30
# minutes earlier, so their pushes released nothing and production stayed
# behind main. The unfiltered list of the newest runs did not lag. So an
# EMPTY answer from the index is checked against the newest runs, and then
# asked once more after a short wait, before it counts as "not verified".
#
# Only an empty answer: once either list holds this SHA's merge_group run, the
# lag question is settled, and a run whose latest `CI complete` is not green
# is a definite no. It prints `-` for that, so the caller neither scans further
# nor waits to ask again.
verify() {
  local answer page ids found
  answer="$(gh api --paginate \
    "repos/$GITHUB_REPOSITORY/actions/workflows/ci.yml/runs?head_sha=$DEPLOY_SHA&event=merge_group&per_page=100")"
  ids="$(candidates <<<"$answer")"
  # shellcheck disable=SC2086 # run ids are integers
  found="$(first_green $ids)"
  [[ -n "$found" ]] && { echo "$found"; return 0; }
  [[ -n "$ids" ]] && { echo -; return 0; }
  for ((page = 1; page <= recent_pages; page++)); do
    answer="$(gh api "repos/$GITHUB_REPOSITORY/actions/runs?per_page=100&page=$page")"
    ids="$(candidates <<<"$answer")"
    # shellcheck disable=SC2086
    found="$(first_green $ids)"
    [[ -n "$found" ]] && { echo "$found"; return 0; }
    [[ -n "$ids" ]] && { echo -; return 0; }
    [[ "$(jq '.workflow_runs | length' <<<"$answer")" -lt 100 ]] && break
  done
  return 0
}

verified_run="$(verify)"
if [[ -z "$verified_run" && "$retry_delay" != 0 ]]; then
  sleep "$retry_delay"
  verified_run="$(verify)"
fi
[[ "$verified_run" == - ]] && verified_run=""

if [[ -n "$verified_run" ]]; then
  echo "Merge-queue verified: CI run $verified_run tested $DEPLOY_SHA in merge_group and '$required_job' passed." >&2
else
  echo "Not merge-queue verified: no successful merge_group CI run with a green '$required_job' exists for $DEPLOY_SHA." >&2
fi
if [[ -n "${GITHUB_OUTPUT:-}" ]]; then
  echo "verified=$([[ -n "$verified_run" ]] && echo true || echo false)" >>"$GITHUB_OUTPUT"
fi
echo "$verified_run"
