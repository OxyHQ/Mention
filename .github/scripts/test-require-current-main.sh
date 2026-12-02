#!/usr/bin/env bash

# Offline cases for require-current-main.sh, against throwaway local repos.
#
# The skip mode exists so a deploy that main overtook ends neutral instead of
# red. The cases that matter are the ones where that must NOT happen: a skip
# mode with nowhere to report the skip, and a checked-out tree that is not the
# candidate, both still fail — and the default mode, which the one-shot `run-*`
# workflows depend on, still fails on a stale SHA.

set -euo pipefail

script="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/require-current-main.sh"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
failures=0

git_quiet() { git -c init.defaultBranch=main -c user.name=t -c user.email=t@example.invalid "$@" >/dev/null 2>&1; }

git_quiet init --bare "$work/origin.git"
git_quiet clone "$work/origin.git" "$work/checkout"
git_quiet -C "$work/checkout" commit --allow-empty -m first
git_quiet -C "$work/checkout" push origin HEAD:refs/heads/main
first="$(git -C "$work/checkout" rev-parse HEAD)"

# Run the guard in the checkout. Prints "<exit> <outputs>" where outputs is the
# GITHUB_OUTPUT content with newlines folded into spaces.
run() {
  local output_file="$work/output"
  : >"$output_file"
  local status=0
  (cd "$work/checkout" && env -i PATH="$PATH" HOME="$work" GITHUB_OUTPUT="$output_file" "$@" bash "$script") \
    >/dev/null 2>&1 || status=$?
  echo "$status $(tr '\n' ' ' <"$output_file")"
}

run_without_output() {
  local status=0
  (cd "$work/checkout" && env -i PATH="$PATH" HOME="$work" "$@" bash "$script") >/dev/null 2>&1 || status=$?
  echo "$status"
}

expect() {
  local case_name="$1" want="$2" got="$3"
  if [[ "$got" != "$want" ]]; then
    echo "FAIL $case_name: want '$want', got '$got'" >&2
    failures=$((failures + 1))
  fi
}

# Current head: both modes pass and say so.
expect 'current-default' '0 current=true ' "$(run DEPLOY_SHA="$first")"
expect 'current-skip' '0 current=true ' "$(run DEPLOY_SHA="$first" STALE_RELEASE=skip)"

# Main moves on from somewhere else.
git_quiet clone "$work/origin.git" "$work/other"
git_quiet -C "$work/other" commit --allow-empty -m second
git_quiet -C "$work/other" push origin HEAD:refs/heads/main

# Stale: the default still fails (the run-* workflows rely on it) ...
expect 'stale-default-fails' '1 ' "$(run DEPLOY_SHA="$first")"
# ... skip mode ends clean, and says `current=false` so later steps skip.
expect 'stale-skip-is-neutral' '0 current=false ' "$(run DEPLOY_SHA="$first" STALE_RELEASE=skip)"
# ... but never without somewhere to say it.
expect 'stale-skip-without-output-fails' '1' "$(run_without_output DEPLOY_SHA="$first" STALE_RELEASE=skip)"

# A checkout that is not the candidate is an integrity fault in either mode.
second="$(git -C "$work/other" rev-parse HEAD)"
expect 'wrong-checkout-default' '1 ' "$(run DEPLOY_SHA="$second")"
expect 'wrong-checkout-skip' '1 ' "$(run DEPLOY_SHA="$second" STALE_RELEASE=skip)"

# Inputs the guard must refuse outright.
expect 'short-sha' '1 ' "$(run DEPLOY_SHA="${first:0:12}" STALE_RELEASE=skip)"
expect 'unknown-mode' '1 ' "$(run DEPLOY_SHA="$first" STALE_RELEASE=maybe)"

# ── on-main and monotonic ──────────────────────────────────────────────────
# main is now first <- second. A third commit off first, never on main.
git_quiet -C "$work/checkout" fetch origin
git_quiet -C "$work/checkout" checkout -q "$first"
expect 'on-main-ancestor-is-current' '0 current=true ' "$(run DEPLOY_SHA="$first" STALE_RELEASE=on-main)"
expect 'on-main-without-output-fails' '1' "$(run_without_output DEPLOY_SHA="$first" STALE_RELEASE=on-main)"
git_quiet -C "$work/checkout" commit --allow-empty -m 'not on main'
offmain="$(git -C "$work/checkout" rev-parse HEAD)"
expect 'on-main-off-main-is-neutral' '0 current=false ' "$(run DEPLOY_SHA="$offmain" STALE_RELEASE=on-main)"
expect 'monotonic-off-main-is-neutral' '0 current=false ' "$(run DEPLOY_SHA="$offmain" STALE_RELEASE=monotonic LIVE_SHA="$first")"
# Main moves on again: first <- second <- third.
git_quiet -C "$work/other" commit --allow-empty -m third
git_quiet -C "$work/other" push origin HEAD:refs/heads/main
third="$(git -C "$work/other" rev-parse HEAD)"
git_quiet -C "$work/checkout" fetch origin
git_quiet -C "$work/checkout" checkout -q "$second"
# second, behind main's head, while first is live: forward, so current.
expect 'monotonic-forward-behind-head' '0 current=true ' "$(run DEPLOY_SHA="$second" STALE_RELEASE=monotonic LIVE_SHA="$first")"
# second while third is live: backwards, so skipped.
expect 'monotonic-never-backwards' '0 current=false ' "$(run DEPLOY_SHA="$second" STALE_RELEASE=monotonic LIVE_SHA="$third")"
# second while second is live: nothing to do.
expect 'monotonic-already-live' '0 current=false ' "$(run DEPLOY_SHA="$second" STALE_RELEASE=monotonic LIVE_SHA="$second")"
# live off main (a hotfix never merged): not an ancestor, so skipped.
expect 'monotonic-live-off-main' '0 current=false ' "$(run DEPLOY_SHA="$second" STALE_RELEASE=monotonic LIVE_SHA="$offmain")"
# No live commit: an error, not a guess.
expect 'monotonic-without-live-fails' '1 ' "$(run DEPLOY_SHA="$second" STALE_RELEASE=monotonic)"
expect 'monotonic-short-live-fails' '1 ' "$(run DEPLOY_SHA="$second" STALE_RELEASE=monotonic LIVE_SHA="${first:0:12}")"
# The integrity check still holds.
expect 'monotonic-wrong-checkout' '1 ' "$(run DEPLOY_SHA="$third" STALE_RELEASE=monotonic LIVE_SHA="$first")"
# A shallow checkout (as the release jobs make) is deepened and answers the same.
git_quiet clone --depth 1 "file://$work/origin.git" "$work/shallow"
git_quiet -C "$work/shallow" fetch --depth 1 origin "$second"
git_quiet -C "$work/shallow" checkout -q "$second"
shallow_out="$work/shallow-output"
: >"$shallow_out"
(cd "$work/shallow" && env -i PATH="$PATH" HOME="$work" GITHUB_OUTPUT="$shallow_out" DEPLOY_SHA="$second" STALE_RELEASE=monotonic LIVE_SHA="$first" bash "$script") >/dev/null 2>&1 || true
expect 'shallow-monotonic-forward' 'current=true ' "$(tr '\n' ' ' <"$shallow_out")"
# The old modes are untouched: second is stale for skip and fail.
expect 'skip-still-strict' '0 current=false ' "$(run DEPLOY_SHA="$second" STALE_RELEASE=skip)"
expect 'fail-still-strict' '1 ' "$(run DEPLOY_SHA="$second")"

if [[ "$failures" -gt 0 ]]; then
  echo "$failures require-current-main case(s) failed" >&2
  exit 1
fi
echo "require-current-main: all cases passed"
