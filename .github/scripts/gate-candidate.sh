#!/usr/bin/env bash
# Which export, if any, the frontend release may promote instead of building
# its own: the one the merge queue's browser gate tested for this exact SHA.
#
# A commit the queue verified (merge-queue-verified.sh: a merge_group run of
# ci.yml for DEPLOY_SHA whose `CI complete` passed) has, in that run, the
# candidate e2e-build exported and the e2e shards tested, as the artifact
# `mention-e2e-candidate-<sha>-<tree digest>`. Exactly one such unexpired
# artifact is promotable; none (expired, or a run from before the gate was
# split) or more than one (two different exports in one run: which did the
# passing shards test?) means build it here as before. That fallback is the
# path every release took until now, so it is never less safe.
#
# Writes to $GITHUB_OUTPUT: promote=true|false, and with true: run, name,
# digest. An API failure exits non-zero: red, never read as "nothing there".
set -euo pipefail

: "${DEPLOY_SHA:?DEPLOY_SHA is required}"
: "${GITHUB_REPOSITORY:?GITHUB_REPOSITORY is required}"
: "${GITHUB_OUTPUT:?GITHUB_OUTPUT is required}"
if [[ ! "$DEPLOY_SHA" =~ ^[0-9a-f]{40}$ ]]; then
  echo "::error::DEPLOY_SHA must be a full lowercase Git commit ID." >&2
  exit 1
fi

run="$(env -u GITHUB_OUTPUT bash "$(dirname "${BASH_SOURCE[0]}")/merge-queue-verified.sh")"
if [[ -z "$run" ]]; then
  echo "::notice::$DEPLOY_SHA has no green merge-queue run; the release builds its own export."
  echo "promote=false" >>"$GITHUB_OUTPUT"
  exit 0
fi

names="$(
  gh api --paginate "repos/$GITHUB_REPOSITORY/actions/runs/$run/artifacts?per_page=100" |
    jq -r --arg prefix "mention-e2e-candidate-$DEPLOY_SHA-" \
      '.artifacts[] | select((.expired | not) and (.name | startswith($prefix))) | .name' |
    sort -u
)"
names="$(grep -E "^mention-e2e-candidate-$DEPLOY_SHA-[0-9a-f]{64}$" <<<"$names" || true)"
count="$(grep -c . <<<"$names" || true)"
if [[ "$count" -eq 0 ]]; then
  echo "::notice::merge-queue run $run kept no browser-gate candidate for $DEPLOY_SHA (expired, or from before the gate exported one); the release builds its own export."
  echo "promote=false" >>"$GITHUB_OUTPUT"
  exit 0
fi
if [[ "$count" -gt 1 ]]; then
  echo "::warning::merge-queue run $run holds $count different candidates for $DEPLOY_SHA, so which one its passing shards tested is not provable; the release builds its own export."
  echo "promote=false" >>"$GITHUB_OUTPUT"
  exit 0
fi
echo "Promoting $names from merge-queue run $run, the export its browser gate tested."
{
  echo "promote=true"
  echo "run=$run"
  echo "name=$names"
  echo "digest=${names##*-}"
} >>"$GITHUB_OUTPUT"
