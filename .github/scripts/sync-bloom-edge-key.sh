#!/usr/bin/env bash
# Gives the backend and the production Bloom Worker one fresh edge key (Bloom ADR 0013, "Edge identity"; docs/seo.md):
# the value the Worker presents in `X-Bloom-Edge-Key` and the backend checks (`middleware/bloomEdgeIdentity.ts`) before
# it trusts the reader's address and the edge's bot verdict.
#
#   .github/scripts/sync-bloom-edge-key.sh        (AWS credentials; CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID)
#
# The deploy role may write SSM parameters but not read them, so the key is not read back: every run makes a new one
# (32 bytes from the runner's CSPRNG, 64 hex characters), writes it to SSM `/oxy/mention/BLOOM_EDGE_KEY` (SecureString,
# overwrite) and puts the same value on the Worker `mention-web-production` as its secret `BLOOM_EDGE_KEY`. The value is
# masked in the log and never printed. deploy-aws.yml and deploy-backend-config.yml run it before they register the
# task definition that reads the parameter, so the new tasks start with the Worker's key. While the old tasks drain they
# hold the previous key and drop the Worker's identity headers, which only means the edge's identity is not trusted for
# those requests; a Worker that cannot be updated leaves the same state until the next deploy (a warning, not a failure:
# a Cloudflare outage must not hold back a backend release).
set -euo pipefail

name="${BLOOM_EDGE_KEY_PARAMETER:-/oxy/mention/BLOOM_EDGE_KEY}"
worker="${BLOOM_EDGE_WORKER:-mention-web-production}"
wrangler_version="${WRANGLER_VERSION:-4.130.0}"

key="$(openssl rand -hex 32)"
[[ ${#key} -eq 64 ]] || { echo "::error::sync-bloom-edge-key: the runner made no key"; exit 1; }
echo "::add-mask::${key}"

printf '%s' "$key" | aws ssm put-parameter \
  --name "$name" \
  --type SecureString \
  --overwrite \
  --description "Mention: the Bloom edge Worker's key (X-Bloom-Edge-Key), written by CI with the Worker's copy" \
  --value file:///dev/stdin >/dev/null
echo "sync-bloom-edge-key: wrote a new $name."

scratch="$(mktemp -d)"
if (cd "$scratch" && printf '%s' "$key" |
  WRANGLER_SEND_METRICS=false npm exec --yes --package="wrangler@${wrangler_version}" -- \
    wrangler secret put BLOOM_EDGE_KEY --name "$worker" >/dev/null); then
  echo "sync-bloom-edge-key: the Worker $worker has the same key."
else
  echo "::warning::sync-bloom-edge-key: could not give $worker the key; the backend drops the Worker's identity headers until the next deploy."
fi
rm -rf "$scratch"
