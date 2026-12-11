#!/usr/bin/env bash
# Keeps the backend and the production Bloom Worker on one edge key (Bloom ADR 0013, "Edge identity"; docs/seo.md):
# the value the Worker presents in `X-Bloom-Edge-Key` and the backend checks (`middleware/bloomEdgeIdentity.ts`) before
# it trusts the reader's address and the edge's bot verdict.
#
#   .github/scripts/sync-bloom-edge-key.sh        (AWS credentials; CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID)
#
# A release keeps the key: the deploy role may write SSM parameters but not read them, so the key is written only when
# SSM has none (`put-parameter` without `--overwrite` refuses an existing one: ParameterAlreadyExists is "nothing to
# do"), and then the same value goes to the Worker `mention-web-production` as its secret `BLOOM_EDGE_KEY`. The value is
# made from the runner's CSPRNG (32 bytes, 64 hex characters), masked, never printed.
#
# Why not a new key per release (until 2026-12-11): the Worker took the new key at once while the old tasks drained
# with the previous one for the ECS rollout's eight minutes. They dropped the Worker's identity, every reader behind the
# Worker shared Cloudflare's address in the page limiter (300 a minute), and its HTML 429 reached Google as empty pages
# (120 posts and 40 hashtags, 13:15-13:28 Madrid, two releases back to back).
#
# A rotation (the key leaked, or the Worker lost its copy) is the parameter's owner deleting it (`aws ssm
# delete-parameter`, oxy-infra runbook 46): the next release, or deploy-backend-config.yml, writes a new key to both, and
# the old tasks refuse the Worker's identity until they drain. A Worker that cannot be updated is a warning, not a
# failure (a Cloudflare outage must not hold back a backend release); a rotation fixes it.
set -euo pipefail

name="${BLOOM_EDGE_KEY_PARAMETER:-/oxy/mention/BLOOM_EDGE_KEY}"
worker="${BLOOM_EDGE_WORKER:-mention-web-production}"
wrangler_version="${WRANGLER_VERSION:-4.130.0}"

key="$(openssl rand -hex 32)"
[[ ${#key} -eq 64 ]] || { echo "::error::sync-bloom-edge-key: the runner made no key"; exit 1; }
echo "::add-mask::${key}"

errors="$(mktemp)"
if printf '%s' "$key" | aws ssm put-parameter \
  --name "$name" \
  --type SecureString \
  --description "Mention: the Bloom edge Worker's key (X-Bloom-Edge-Key), written by CI with the Worker's copy" \
  --value file:///dev/stdin >/dev/null 2>"$errors"; then
  rm -f "$errors"
  echo "sync-bloom-edge-key: wrote a new $name."
elif grep -q 'ParameterAlreadyExists' "$errors"; then
  rm -f "$errors"
  echo "sync-bloom-edge-key: $name is kept; the Worker $worker keeps its copy."
  exit 0
else
  cat "$errors" >&2
  rm -f "$errors"
  echo "::error::sync-bloom-edge-key: could not write $name"
  exit 1
fi

scratch="$(mktemp -d)"
if (cd "$scratch" && printf '%s' "$key" |
  WRANGLER_SEND_METRICS=false npm exec --yes --package="wrangler@${wrangler_version}" -- \
    wrangler secret put BLOOM_EDGE_KEY --name "$worker" >/dev/null); then
  echo "sync-bloom-edge-key: the Worker $worker has the same key."
else
  echo "::warning::sync-bloom-edge-key: could not give $worker the key; the backend drops the Worker's identity headers until a rotation (delete the parameter; the next release writes both)."
fi
rm -rf "$scratch"
