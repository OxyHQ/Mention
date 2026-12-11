#!/usr/bin/env bash
# Asks deploy-web.yml to release main when the head of a repository the web app builds with moved since the last release
# (deploy-web-dependencies.yml says why and how). Read-only but for that one dispatch. Needs GH_TOKEN and GITHUB_REPOSITORY.
set -euo pipefail

workflow=.github/workflows/deploy-web.yml
repo="${GITHUB_REPOSITORY:?}"

# The line deploy-web.yml builds each repository from (its env), so the two never disagree.
line_of() {
  sed -n "s/^  $1: *\([A-Za-z0-9._/-]*\).*/\1/p" "$workflow" | head -n 1
}

heads=""
for pair in Bloom:BLOOM_REF oxy:OXY_REF Gemies:GEMIES_REF Allo:ALLO_REF; do
  name="${pair%%:*}"
  line="$(line_of "${pair#*:}")"
  [[ -n "$line" ]] || { echo "::error::$workflow names no ${pair#*:}"; exit 1; }
  sha="$(gh api "repos/OxyHQ/$name/commits/$line" --jq .sha)"
  heads="${heads:+$heads }$name=$sha"
done
echo "Heads now: $heads"

built=""
if tag="$(gh api "repos/$repo/git/ref/tags/deployed/web-deps" --jq '.object.sha' 2>/dev/null)"; then
  built="$(gh api "repos/$repo/git/tags/$tag" --jq .message | head -n 1)"
fi
echo "Last release built with: ${built:-nothing recorded}"
if [[ "$built" == "$heads" ]]; then
  echo "Nothing moved."
  exit 0
fi

running="$(gh run list -R "$repo" --workflow deploy-web.yml -L 20 --json status --jq '[.[] | select(.status != "completed")] | length')"
if [[ "$running" != 0 ]]; then
  echo "A release is queued or running; the next check sees what it built."
  exit 0
fi

main="$(gh api "repos/$repo/commits/main" --jq .sha)"
ci="$(gh run list -R "$repo" --workflow ci.yml --branch main --event push --commit "$main" --status success -L 1 --json databaseId --jq '.[0].databaseId // empty')"
if [[ -z "$ci" ]]; then
  echo "main's CI has not passed for $main yet; the next check asks again."
  exit 0
fi

echo "Releasing main $main (CI run $ci) with the new heads."
gh workflow run deploy-web.yml -R "$repo" --ref main -f expected_sha="$main" -f ci_run_id="$ci" -f dependencies=true
