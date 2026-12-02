#!/usr/bin/env bash

# Refuse to release a commit that is no longer the head of main.
#
# Two outcomes are possible when the candidate is stale, and which one a caller
# gets is its own choice:
#
#   * default: exit 1. The one-shot operations (`run-*.yml`) rely on this — for
#     them a stale SHA means an operator asked for something that has moved, and
#     a red run is the right answer.
#
#   * STALE_RELEASE=skip: exit 0 with `current=false` on $GITHUB_OUTPUT and a
#     notice. The three deploy workflows use this, because for them a stale
#     candidate is not a failure at all — main moved while the release was in
#     flight, and the release for the NEWER head carries this one's changes
#     (deployment-scope.sh diffs against the `deployed/<target>` marker, not the
#     previous commit). Measured before this mode existed: 8 of the last 27
#     frontend deploys and ~6 of 20 backend deploys ended red on exactly this,
#     every one of them a correct refusal, and the red hid the real failures
#     among them. The caller gates every later step on `current == 'true'`.
#
# What never changes between the two: a stale SHA is NEVER deployed, and a
# checked-out tree that is not DEPLOY_SHA is always a hard failure — that is an
# integrity fault, not a race. Skip mode also refuses to run without
# $GITHUB_OUTPUT: a skip nobody can read would let the caller carry on as though
# the candidate were current.
#
# Two more modes (2026-11-29), for the frontend release, whose candidate and
# preview gate take longer than the gap between merges. Under `skip` a release
# only ever promoted the exact head of main, so with merges every 8-10 minutes
# and a ~25-minute release, every release went stale before its promotion and
# production stopped updating (the shell Worker ran 05:02 UTC's export until
# the evening). Both still require the checkout to be DEPLOY_SHA, and both
# write `current=` and end neutral when they refuse, like `skip`:
#
#   * STALE_RELEASE=on-main: current when DEPLOY_SHA is main's head OR an
#     ancestor of it. For the stages before the promotion (scope, build, the
#     preview), which may as well carry on while main moves.
#
#   * STALE_RELEASE=monotonic, with LIVE_SHA (the commit production serves):
#     current only when DEPLOY_SHA is on main AND LIVE_SHA is a strict ancestor
#     of it. So production only ever moves forward: an older candidate that
#     reaches the release lane after a newer one promoted is skipped, never
#     promoted over it, and the commit already live is not promoted again. An
#     empty LIVE_SHA is an error: a release that cannot say what is live cannot
#     prove it is moving forward.
#
# On `current=true` the output is written in every mode, so a caller can gate on
# it either way.

set -euo pipefail

: "${DEPLOY_SHA:?DEPLOY_SHA is required}"
stale_release="${STALE_RELEASE:-fail}"

case "$stale_release" in
  fail) ;;
  skip | on-main | monotonic)
    if [[ -z "${GITHUB_OUTPUT:-}" ]]; then
      echo "::error::STALE_RELEASE=skip needs GITHUB_OUTPUT; a skip nobody can read is not a skip."
      exit 1
    fi
    ;;
  *)
    echo "::error::STALE_RELEASE must be 'fail', 'skip', 'on-main' or 'monotonic', not '$stale_release'."
    exit 1
    ;;
esac

if [[ ! "$DEPLOY_SHA" =~ ^([0-9a-f]{40}|[0-9a-f]{64})$ ]]; then
  echo "::error::DEPLOY_SHA must be a full lowercase Git commit ID."
  exit 1
fi

live_sha="${LIVE_SHA:-}"
if [[ "$stale_release" == monotonic && ! "$live_sha" =~ ^([0-9a-f]{40}|[0-9a-f]{64})$ ]]; then
  echo "::error::STALE_RELEASE=monotonic needs LIVE_SHA, the full commit production serves; without it the release cannot prove it moves forward."
  exit 1
fi

git fetch \
  --force \
  --no-tags \
  --prune \
  origin \
  '+refs/heads/main:refs/remotes/origin/main'

checked_out_sha="$(git rev-parse --verify 'HEAD^{commit}')"
origin_main_sha="$(git rev-parse --verify 'refs/remotes/origin/main^{commit}')"

if [[ "$checked_out_sha" != "$DEPLOY_SHA" ]]; then
  echo "::error::The checked-out commit does not match DEPLOY_SHA; refusing a production release."
  exit 1
fi

if [[ "$stale_release" == on-main || "$stale_release" == monotonic ]]; then
  # Ancestry needs history. A shallow checkout is deepened, not unshallowed:
  # a caller may still run its own `git fetch --unshallow` afterwards (the
  # scope job does), which refuses a repository that is already complete. 500
  # commits is far more than a release ever trails main by; past it, the
  # commit reads as not on main and is skipped, never released.
  if [[ "$(git rev-parse --is-shallow-repository)" == true ]]; then
    git fetch --no-tags --deepen=500 origin '+refs/heads/main:refs/remotes/origin/main'
  fi
  if ! git merge-base --is-ancestor "$DEPLOY_SHA" "$origin_main_sha"; then
    echo "current=false" >>"$GITHUB_OUTPUT"
    echo "::notice::Skipped: $DEPLOY_SHA is not on origin/main ($origin_main_sha). Nothing was deployed."
    exit 0
  fi
  if [[ "$stale_release" == monotonic ]]; then
    if ! git cat-file -e "${live_sha}^{commit}" 2>/dev/null; then
      git fetch --no-tags origin "$live_sha"
    fi
    if [[ "$live_sha" == "$DEPLOY_SHA" ]]; then
      echo "current=false" >>"$GITHUB_OUTPUT"
      echo "::notice::Skipped: $DEPLOY_SHA is already what production serves."
      exit 0
    fi
    if ! git merge-base --is-ancestor "$live_sha" "$DEPLOY_SHA"; then
      echo "current=false" >>"$GITHUB_OUTPUT"
      echo "::notice::Skipped: production serves $live_sha, which is not an ancestor of $DEPLOY_SHA; promoting it would move production backwards. Nothing was deployed."
      exit 0
    fi
  fi
  echo "current=true" >>"$GITHUB_OUTPUT"
  if [[ "$origin_main_sha" == "$DEPLOY_SHA" ]]; then
    echo "Production candidate $DEPLOY_SHA is the current origin/main head."
  else
    echo "Production candidate $DEPLOY_SHA is on origin/main ($origin_main_sha has moved past it)${live_sha:+ and newer than the live $live_sha}; releasing it, and the release of $origin_main_sha follows."
  fi
  exit 0
fi

if [[ "$origin_main_sha" != "$DEPLOY_SHA" ]]; then
  if [[ "$stale_release" == skip ]]; then
    echo "current=false" >>"$GITHUB_OUTPUT"
    echo "::notice::Skipped a stale release: $DEPLOY_SHA is no longer the head of origin/main ($origin_main_sha). Nothing was deployed; the release of $origin_main_sha carries this commit's changes."
    exit 0
  fi
  echo "::error::Stale production release blocked: DEPLOY_SHA is no longer the exact head of origin/main."
  exit 1
fi

if [[ -n "${GITHUB_OUTPUT:-}" ]]; then
  echo "current=true" >>"$GITHUB_OUTPUT"
fi
echo "Production candidate $DEPLOY_SHA is the current origin/main head."
