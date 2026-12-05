#!/usr/bin/env bash

# The scheduled safety net for the frontend release: release main's head when
# both event-driven paths have let it fall through.
#
# A commit on main is released by exactly one of two events (see
# release-provenance.sh): the `push` run when it came through the merge queue,
# or the `workflow_run` of CI on push when it did not. Each depends on GitHub
# delivering something on time, and on 2026-12-02 neither did:
#
#   * the push path asks the filtered run index whether the SHA passed CI in a
#     merge_group run, and that index lagged by tens of minutes, so two
#     queue-merged commits were judged "not through the merge queue";
#   * the workflow_run path admits a CI completion only while its SHA is still
#     main's head (`workflow_run.head_sha == github.sha`, which binds the
#     checkout). Its events arrived 5, then 13 minutes late and then not at all,
#     so each one found main already moved and was skipped. 10 of the day's 29
#     workflow_run runs skipped this way; before the afternoon every one of
#     them was covered by the newer head's own release, but with both paths
#     failing production sat 50 minutes behind main until a manual dispatch.
#
# This runs on a schedule, checks out main's head (`github.sha`, so the
# checkout stays bound to the event like the other paths) and releases it only
# when every one of these holds:
#
#   * the head has been on main for at least RECONCILE_MIN_AGE_SECONDS (default
#     30 minutes), so the event-driven paths had their chance first;
#   * no other run of this workflow is queued or in progress (a release in
#     flight will land it, or a newer one will);
#   * the head is proven: it passed CI in the merge queue
#     (merge-queue-verified.sh, the push path's own predicate) or its CI run on
#     push concluded success. Nothing unproven is ever released.
#
# Beyond "is the head itself the marker", whether anything changed since the
# live release is not this script's question: the scope diff against the
# `deployed/frontend` marker answers it next, and the promotion's monotonic
# check never moves production backwards or re-promotes the live commit.
#
# FAIL CLOSED: an API error is a red run, never a release.
#
# Inputs: DEPLOY_SHA, GITHUB_REPOSITORY, GITHUB_RUN_ID, GH_TOKEN (needs
# `actions: read`), optional RECONCILE_MIN_AGE_SECONDS and NOW_EPOCH (tests).
# Output: `release=true|false` on $GITHUB_OUTPUT.

set -euo pipefail
shopt -s inherit_errexit

: "${DEPLOY_SHA:?DEPLOY_SHA is required}"
: "${GITHUB_REPOSITORY:?GITHUB_REPOSITORY is required}"
: "${GITHUB_RUN_ID:?GITHUB_RUN_ID is required}"
: "${GITHUB_OUTPUT:?GITHUB_OUTPUT is required; a decision nobody can read is not a decision}"

if [[ ! "$DEPLOY_SHA" =~ ^([0-9a-f]{40}|[0-9a-f]{64})$ ]]; then
  echo "::error::DEPLOY_SHA must be a full lowercase Git commit ID."
  exit 1
fi

min_age="${RECONCILE_MIN_AGE_SECONDS:-1800}"
now="${NOW_EPOCH:-$(date -u +%s)}"
ci_workflow_path='.github/workflows/ci.yml'

decide() {
  echo "release=$1" >>"$GITHUB_OUTPUT"
  echo "event=schedule release=$1"
  exit 0
}

# 0. Already live: the `deployed/frontend` marker (a lightweight tag) names it.
marker="$(gh api "repos/$GITHUB_REPOSITORY/git/ref/tags/deployed/frontend" --jq '.object.sha')"
if [[ "$marker" == "$DEPLOY_SHA" ]]; then
  echo "::notice::$DEPLOY_SHA is already the released frontend."
  decide false
fi

# 1. Age on main. The committer date of a queue merge or a direct push is when
#    it reached main.
committed="$(gh api "repos/$GITHUB_REPOSITORY/commits/$DEPLOY_SHA" --jq '.commit.committer.date')"
committed_epoch="$(date -u -d "$committed" +%s)"
age=$((now - committed_epoch))
if ((age < min_age)); then
  echo "::notice::$DEPLOY_SHA reached main ${age}s ago (under ${min_age}s): its push or workflow_run release still owns it."
  decide false
fi

# 2. Nothing else of this workflow in flight. Unfiltered list: the status
#    filter lags like every other filtered run list.
in_flight="$(
  gh api "repos/$GITHUB_REPOSITORY/actions/workflows/deploy-frontends.yml/runs?per_page=30" |
    jq -r --argjson me "$GITHUB_RUN_ID" \
      '[.workflow_runs[] | select(.id != $me and .status != "completed")] | map(.id) | join(" ")'
)"
if [[ -n "$in_flight" ]]; then
  echo "::notice::Deploy Frontends run(s) $in_flight are in flight; they release main's head or a newer one."
  decide false
fi

# 3. Proof. First the merge queue, exactly as the push path asks it.
verified_run="$(env -u GITHUB_OUTPUT bash "${MERGE_QUEUE_VERIFIED:-$(dirname "${BASH_SOURCE[0]}")/merge-queue-verified.sh}")"
if [[ -n "$verified_run" ]]; then
  echo "::notice::$DEPLOY_SHA passed CI in merge_group run $verified_run and is still not released after ${age}s: releasing it."
  decide true
fi

#    Then CI on push to main, for a commit that did not come through the queue.
#    The filtered list first, then the newest unfiltered runs, because the
#    filtered index lags.
push_run_filter='[.workflow_runs[]
  | select(.head_sha == $sha and .event == "push" and .head_branch == "main"
      and .status == "completed" and .conclusion == "success"
      and .head_repository.full_name == $repo
      and (.path == $path or (.path | startswith($path + "@"))))
  | .id][0] // empty'
push_run="$(
  gh api "repos/$GITHUB_REPOSITORY/actions/workflows/ci.yml/runs?head_sha=$DEPLOY_SHA&event=push&per_page=30" |
    jq -r --arg sha "$DEPLOY_SHA" --arg repo "$GITHUB_REPOSITORY" --arg path "$ci_workflow_path" "$push_run_filter"
)"
if [[ -z "$push_run" ]]; then
  for page in 1 2 3; do
    push_run="$(
      gh api "repos/$GITHUB_REPOSITORY/actions/runs?per_page=100&page=$page" |
        jq -r --arg sha "$DEPLOY_SHA" --arg repo "$GITHUB_REPOSITORY" --arg path "$ci_workflow_path" "$push_run_filter"
    )"
    [[ -n "$push_run" ]] && break
  done
fi
if [[ -n "$push_run" ]]; then
  echo "::notice::$DEPLOY_SHA passed CI on push (run $push_run) and is still not released after ${age}s: releasing it."
  decide true
fi

echo "::notice::$DEPLOY_SHA has no green merge_group or push CI run yet; nothing is released."
decide false
