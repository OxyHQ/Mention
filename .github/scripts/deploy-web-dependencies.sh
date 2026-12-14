#!/usr/bin/env bash
# Asks deploy-web.yml to release main when the head of a repository the web app builds with moved since the last release,
# or main's Bloom pin is not the Bloom it was built with (deploy-web-dependencies.yml says why and how). Read-only but for that one dispatch. Needs GH_TOKEN and GITHUB_REPOSITORY.
#
#   deploy-web-dependencies.sh           dispatch a release when a head moved (deploy-web-dependencies.yml)
#   deploy-web-dependencies.sh --moved   only say whether one moved: exit 0 when one did, 1 when none did (deploy-web.yml's
#                                        scope, on every CI pass of main)
#
# Why both: GitHub runs this repository's schedules hours late or not at all (the 15-minute check never ran on
# 2026-12-11; the daily autobump's 04:07 runs at 15:00–19:00), so a Bloom fix reached mention.org only with Mention's next
# web change. deploy-web.yml runs on every CI pass of main, and its scope now releases when a head moved, as when a web
# path changed; the schedule stays for the hours with no push to Mention.
set -euo pipefail

workflow=.github/workflows/deploy-web.yml
repo="${GITHUB_REPOSITORY:?}"
mode="${1:-dispatch}"

# The line deploy-web.yml builds each repository from (its env, given as the same variable when this runs inside it), so
# the two never disagree.
line_of() {
  if [[ -n "${!1:-}" ]]; then
    printf '%s\n' "${!1}"
    return
  fi
  sed -n "s/^  $1: *\([A-Za-z0-9._/-]*\).*/\1/p" "$workflow" | head -n 1
}

# Bloom is the commit main pins (packages/frontend/bloom.pin, from this checkout of main): it moves only with a commit of
# Mention's, the bloom-pin pull request's merge, which releases as any web change does. The others are their lines' heads.
pin_file="${BLOOM_PIN_FILE:-packages/frontend/bloom.pin}"
bloom="$(tr -d '[:space:]' <"$pin_file" 2>/dev/null || true)"
[[ "$bloom" =~ ^[0-9a-f]{40}$ ]] || { echo "::error::$pin_file holds no Bloom commit"; exit 1; }
heads="Bloom=$bloom"
for pair in oxy:OXY_REF Gemies:GEMIES_REF Allo:ALLO_REF Clarity:CLARITY_REF; do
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
if [[ "$mode" == --moved ]]; then
  if [[ "$built" == "$heads" ]]; then
    echo "Nothing moved."
    exit 1
  fi
  echo "A repository the app builds with moved: release."
  exit 0
fi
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
