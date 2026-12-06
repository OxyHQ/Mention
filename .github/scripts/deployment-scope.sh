#!/usr/bin/env bash
set -euo pipefail

target="${1:-}"
sha="${DEPLOY_SHA:-HEAD}"

case "$target" in
  backend | frontend | mcp | web) ;;
  *)
    echo "usage: deployment-scope.sh <backend|frontend|mcp|web>" >&2
    exit 2
    ;;
esac

git cat-file -e "${sha}^{commit}"

# A deployment is state, not a per-commit event. Compare the candidate against
# the revision this target last shipped, so a commit that only repairs CI still
# releases whatever an earlier failed run left undeployed. The marker is moved
# by record-deployment.sh, and only after the deploy job succeeds.
deployed_ref="refs/tags/deployed/$target"
if base="$(git rev-parse --verify --quiet "${deployed_ref}^{commit}")"; then
  echo "Comparing $sha against the last deployed $target revision $base"
  changed_output="$(git diff --name-only "$base".."$sha" | sort -u)"
else
  echo "::warning::$deployed_ref is missing; scoping $target from the single commit $sha instead."
  changed_output="$(
    git diff-tree \
      --root \
      --no-commit-id \
      --name-only \
      -r \
      -m \
      "$sha" |
      sort -u
  )"
fi
mapfile -t changed_paths <<<"$changed_output"

deploy=false
for path in "${changed_paths[@]}"; do
  case "$target:$path" in
    backend:packages/backend/* | \
    backend:packages/shared-types/* | \
    backend:.github/scripts/deploy-ecs-image.sh | \
    backend:.github/scripts/tag-ecr-image.sh | \
    backend:.github/scripts/audit-runtime-image.sh | \
    backend:.github/scripts/require-current-main.sh | \
    backend:.github/scripts/release-provenance.sh | \
    backend:.github/scripts/merge-queue-verified.sh | \
    backend:.github/scripts/smoke-mention.sh | \
    mcp:packages/mcp/* | \
    mcp:packages/shared-types/* | \
    mcp:.github/scripts/deploy-ecs-image.sh | \
    mcp:.github/scripts/tag-ecr-image.sh | \
    mcp:.github/scripts/audit-runtime-image.sh | \
    mcp:.github/scripts/require-current-main.sh | \
    mcp:.github/scripts/release-provenance.sh | \
    mcp:.github/scripts/merge-queue-verified.sh | \
    mcp:.github/scripts/smoke-mcp.sh | \
    mcp:.github/scripts/mcp-expected-scopes.json | \
    frontend:packages/frontend/* | \
    frontend:packages/shared-types/* | \
    frontend:.github/scripts/require-current-main.sh | \
    frontend:.github/scripts/release-provenance.sh | \
    frontend:.github/scripts/merge-queue-verified.sh | \
    frontend:.github/scripts/capture-live-static.sh | \
    frontend:.github/scripts/expo-static-names.sh | \
    frontend:.github/scripts/archive-retired-static.sh | \
    frontend:.github/scripts/carry-previous-static.sh | \
    frontend:.github/scripts/wait-for-frontend-assets.sh | \
    frontend:.github/scripts/smoke-frontend.sh | \
    frontend:.github/scripts/validate-frontend-static-output.mjs | \
    web:packages/frontend/Sources/* | \
    web:packages/frontend/Resources/* | \
    web:packages/frontend/Package.bloom | \
    web:packages/shared-types/* | \
    web:deploy/web/* | \
    web:.github/workflows/deploy-web.yml | \
    web:.github/scripts/require-current-main.sh | \
    web:.github/scripts/deployment-scope.sh)
      deploy=true
      break
      ;;
    backend:package.json | backend:bun.lock | backend:bunfig.toml | backend:tsconfig.json | backend:.dockerignore | backend:patches/* | \
    mcp:package.json | mcp:bun.lock | mcp:bunfig.toml | mcp:tsconfig.json | mcp:.dockerignore | mcp:patches/* | \
    frontend:package.json | frontend:bun.lock | frontend:bunfig.toml | frontend:tsconfig.json | frontend:patches/*)
      deploy=true
      break
      ;;
  esac
done

echo "target=$target deploy=$deploy"
if [[ -n "${GITHUB_OUTPUT:-}" ]]; then
  echo "deploy=$deploy" >>"$GITHUB_OUTPUT"
fi
