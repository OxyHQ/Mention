#!/usr/bin/env bash
# The commit the shell Worker serves right now, for the monotonic release
# guard (require-current-main.sh, STALE_RELEASE=monotonic).
#
# Every promotion since 2026-11-29 deploys with `--tag <DEPLOY_SHA>`, and a
# Worker version keeps its tag through a `wrangler rollback`, so the tag of the
# version taking 100% of traffic IS what production serves, read from
# Cloudflare inside the release lane. A version with no tag (every one before
# that day) falls back to the `deployed/frontend` marker, which only a green
# release moves. A split deployment (a gradual rollout, which this repo never
# makes) or nothing at all to go on is an error: the release cannot prove it
# moves forward, so it does not move.
#
# Needs CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID. Writes live=<sha> and
# source=worker|marker to $GITHUB_OUTPUT. WRANGLER may override the command
# (the tests stub it).
set -euo pipefail

: "${GITHUB_OUTPUT:?GITHUB_OUTPUT is required}"
worker="${WORKER_NAME:-mention-frontend}"
wrangler=(${WRANGLER:-bunx wrangler@${WRANGLER_VERSION:?WRANGLER_VERSION is required}})
sha_re='^[0-9a-f]{40}$'

status="$("${wrangler[@]}" deployments status --name "$worker" --json)"
versions="$(jq -r '[.versions[] | select(.percentage == 100) | .version_id] | join(" ")' <<<"$status")"
total="$(jq -r '.versions | length' <<<"$status")"
if [[ "$total" -ne 1 || -z "$versions" ]]; then
  echo "::error::$worker's live deployment is split across $total versions; the release cannot tell which commit production serves."
  exit 1
fi
tag="$("${wrangler[@]}" versions view "$versions" --name "$worker" --json | jq -r '.annotations["workers/tag"] // ""')"
if [[ "$tag" =~ $sha_re ]]; then
  echo "Production serves $tag (version $versions's tag)."
  { echo "live=$tag"; echo "source=worker"; } >>"$GITHUB_OUTPUT"
  exit 0
fi

git fetch --force --no-tags origin '+refs/tags/deployed/frontend:refs/tags/deployed/frontend' >/dev/null 2>&1 || true
marker="$(git rev-parse --verify --quiet 'refs/tags/deployed/frontend^{commit}' || true)"
if [[ "$marker" =~ $sha_re ]]; then
  echo "::notice::$worker's live version $versions carries no commit tag (deployed before releases tagged it); using the deployed/frontend marker, $marker."
  { echo "live=$marker"; echo "source=marker"; } >>"$GITHUB_OUTPUT"
  exit 0
fi
echo "::error::Neither $worker's live version nor the deployed/frontend marker names a commit; the release cannot prove it moves forward."
exit 1
