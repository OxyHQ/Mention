#!/usr/bin/env bash
# The commit of each repository the app reads by path (bloom.json's oxy, Gemies, Allo and Clarity packages), from the app's
# pins: `packages/frontend/pins/<Repo>.pin`, one commit each (oxy docs/engineering/build-and-deploy.md#the-sdk-pins). CI, the
# web deploy, the Android release and the pre-push check all build against these commits, never a branch head: an SDK change in
# another repository reaches Mention only through a pull request that moves its pin (oxy's dep-pin.yml), whose CI runs first.
# Why: Mention built against Allo's `main` as it moved, and AlloSDK making a parameter required broke Mention's main.
#
#   sdk-pins.sh [<app checkout>]     prints `Repo=<sha>` per line (the GITHUB_OUTPUT form); fails on a missing or malformed pin
set -euo pipefail

app="${1:-.}"
for repo in oxy Gemies Allo Clarity; do
  file="$app/packages/frontend/pins/$repo.pin"
  [[ -f "$file" ]] || { echo "::error::$file is missing: the app pins every repository it reads by path" >&2; exit 1; }
  sha="$(tr -d '[:space:]' <"$file")"
  [[ "$sha" =~ ^[0-9a-f]{40}$ ]] || { echo "::error::$file holds no commit (40 hex characters)" >&2; exit 1; }
  echo "$repo=$sha"
done
