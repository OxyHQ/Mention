#!/usr/bin/env bash
# Makes sure SSM holds the Bloom edge Worker's key, `/oxy/mention/BLOOM_EDGE_KEY` (Bloom ADR 0013, "Edge identity";
# docs/seo.md): the value the Worker presents in `X-Bloom-Edge-Key` and the backend checks
# (`middleware/bloomEdgeIdentity.ts`) before it trusts the reader's address and the edge's bot verdict.
#
#   .github/scripts/ensure-bloom-edge-key.sh        (with AWS credentials for the account)
#
# Create-only: when the parameter exists nothing is read or written, so a value rotated by its owner
# (oxy-infra runbook 46) is never overwritten and GitHub never becomes its source of truth. When it is missing,
# 32 random bytes from the runner's CSPRNG (openssl), as 64 hex characters, are written as a SecureString
# straight from the pipe: the value is never in a variable, an argument, a file or the log. Two deploys racing
# to create it are fine: the loser sees ParameterAlreadyExists and uses the winner's.
#
# deploy-aws.yml and deploy-backend-config.yml run it before they register a task definition that names the
# parameter (ECS refuses to start a task whose secret is missing); deploy-web.yml runs it before it hands the
# value to the production Worker.
set -euo pipefail

name="${BLOOM_EDGE_KEY_PARAMETER:-/oxy/mention/BLOOM_EDGE_KEY}"

if err="$(aws ssm get-parameter --name "$name" --query 'Parameter.Name' --output text 2>&1 >/dev/null)"; then
  echo "ensure-bloom-edge-key: $name exists; left as it is."
  exit 0
fi
if ! grep -q 'ParameterNotFound' <<<"$err"; then
  echo "::error::ensure-bloom-edge-key: could not look up $name: $err" >&2
  exit 1
fi

if err="$(
  openssl rand -hex 32 | tr -d '\n' |
    aws ssm put-parameter \
      --name "$name" \
      --type SecureString \
      --description "Mention: the Bloom edge Worker's key (X-Bloom-Edge-Key), created by CI" \
      --value file:///dev/stdin 2>&1 >/dev/null
)"; then
  echo "ensure-bloom-edge-key: created $name (64 hex characters from the runner's CSPRNG)."
elif grep -q 'ParameterAlreadyExists' <<<"$err"; then
  echo "ensure-bloom-edge-key: $name was created by another run meanwhile; left as it is."
else
  echo "::error::ensure-bloom-edge-key: could not create $name: $err" >&2
  exit 1
fi
