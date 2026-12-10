#!/usr/bin/env bash
# Checks the Bloom app (packages/frontend) the way deploy-web-beta.yml does, on this machine, before a push.
#
# The beta builds the pushed commit against the HEAD of OxyHQ/Bloom's, OxyHQ/oxy's and OxyHQ/Gemies' `bloom`
# branches on GitHub, with a compiler built from that Bloom and no node_modules. A check run in the owner's
# checkout reads instead the shared Bloom/oxy/Gemies checkouts (often ahead of origin, or with uncommitted
# work) and the root node_modules (whose TS declarations resolve names, like `IconComponent`, that a clean
# tree does not have). So a commit that checks here can fail the beta on every push after it.
#
# This lays out the same tree as the workflow in a temporary directory:
#   <tmp>/Mention/.worktrees/app   this repository at HEAD (committed work only)
#   <tmp>/Bloom, <tmp>/oxy, <tmp>/Gemies   each at origin/bloom, freshly fetched
#   <tmp>/Mention/.worktrees/oxy -> ../../oxy
# builds the compiler of that Bloom commit (cached per commit, see below) and runs `bloom check --platform web`
# and `bloom test` in the app; with `--android`, also `bloom build android --check-only` (the Android project
# generated and its Kotlin compiled, as android-kotlin-bloom.yml does: `bloom check --platform android` runs no
# kotlinc, and a push that passed it broke the APK). The temporary tree is removed on exit.
#
#   scripts/check-bloom-against-origin.sh                    by hand (fails when a tool or the network is missing)
#   scripts/check-bloom-against-origin.sh --hook             from the pre-push hook (skips with a warning instead)
#   scripts/check-bloom-against-origin.sh [--hook] --android  and the Android app's Kotlin
#
# The Android toolchain: JAVA_HOME, ANDROID_HOME and Gradle 9.4.1 (BLOOM_GRADLE, GRADLE_HOME, or `gradle` on PATH),
# by default the owner's under <root>/.android-build (jdk, sdk, gradle). Without it the Android step is skipped
# with a warning, even by hand (CI's android-kotlin-bloom.yml still compiles it).
#
# The compiler cache: $BLOOM_ORIGIN_CHECK_CACHE, by default <the folder holding Mention, Bloom and oxy>/
# .android-build/bloom-origin-check, with a Bloom worktree it builds in (`build/`, registered in Bloom's
# `git worktree list`), its cargo target (`target/`) and the binaries of the last three Bloom commits (`bin/`).
# cargo and rustc come from PATH (the owner's Bloom toolchain: CARGO_HOME, RUSTUP_HOME and its cargo/bin).

set -euo pipefail
# A hook inherits GIT_DIR and friends, which would point every `git -C <other repo>` below at this one.
while read -r var; do unset "$var"; done < <(env | sed -n 's/^\(GIT_[A-Z_]*\)=.*/\1/p')

hook=false
android=false
for arg in "$@"; do
  case "$arg" in
    --hook) hook=true ;;
    --android) android=true ;;
    *) echo "check-bloom-against-origin: unknown argument $arg" >&2; exit 2 ;;
  esac
done

say() { echo "check-bloom-against-origin: $*" >&2; }
skip_or_fail() {
  if $hook; then
    say "$1; skipped (CI's beta still checks it)."
    exit 0
  fi
  say "$1."
  exit 1
}

repo="$(git rev-parse --show-toplevel)"
main_repo="$(cd "$(git -C "$repo" rev-parse --path-format=absolute --git-common-dir)/.." && pwd)"
root="${OXYHQ_ROOT:-$(dirname "$main_repo")}"
cache="${BLOOM_ORIGIN_CHECK_CACHE:-$root/.android-build/bloom-origin-check}"

[[ -f "$repo/packages/frontend/bloom.json" ]] || { say "no Bloom app at this commit; nothing to check."; exit 0; }
for r in Bloom oxy Gemies; do
  git -C "$root/$r" rev-parse --git-dir >/dev/null 2>&1 || skip_or_fail "no $r checkout at $root/$r"
done
command -v cargo >/dev/null 2>&1 || skip_or_fail "cargo is not on PATH (export the Bloom toolchain's CARGO_HOME, RUSTUP_HOME and PATH)"
command -v bun >/dev/null 2>&1 || skip_or_fail "bun is not on PATH"

for r in Bloom oxy Gemies; do
  git -C "$root/$r" fetch --quiet origin bloom || skip_or_fail "cannot fetch $r's origin/bloom"
done
bloom_sha="$(git -C "$root/Bloom" rev-parse origin/bloom)"

# The compiler of origin/bloom, built once per Bloom commit. One build at a time (a mkdir lock).
bin="$cache/bin/$bloom_sha"
if [[ ! -x "$bin/bloom" ]]; then
  mkdir -p "$cache"
  lock="$cache/lock"
  for _ in $(seq 1 360); do mkdir "$lock" 2>/dev/null && break; sleep 5; done
  [[ -d "$lock" ]] || skip_or_fail "the compiler cache stayed locked ($lock)"
  trap 'rmdir "$lock" 2>/dev/null || true' EXIT
  if [[ ! -x "$bin/bloom" ]]; then
    if [[ -e "$cache/build/.git" ]]; then
      git -C "$cache/build" checkout --quiet --detach --force "$bloom_sha"
    else
      git -C "$root/Bloom" worktree add --quiet --detach "$cache/build" "$bloom_sha"
    fi
    say "building the compiler of Bloom ${bloom_sha:0:9} (cached afterwards)…"
    (cd "$cache/build" && CARGO_TARGET_DIR="$cache/target" cargo build -p bloomc --bins --locked --release --quiet)
    mkdir -p "$bin"
    install -m 755 "$cache/target/release/bloom" "$cache/target/release/bloomc" "$bin/"
    # Keep the last three commits' binaries.
    ls -1t "$cache/bin" | tail -n +4 | while read -r old; do rm -rf "${cache:?}/bin/$old"; done
  fi
  rmdir "$lock" 2>/dev/null || true
  trap - EXIT
fi

tmp="$(mktemp -d "${TMPDIR:-/tmp}/bloom-origin-check.XXXXXX")"
cleanup() {
  for wt in "$tmp/Mention/.worktrees/app:$repo" "$tmp/Bloom:$root/Bloom" "$tmp/oxy:$root/oxy" "$tmp/Gemies:$root/Gemies"; do
    git -C "${wt#*:}" worktree remove --force "${wt%%:*}" >/dev/null 2>&1 || true
  done
  rm -rf "$tmp"
}
trap cleanup EXIT

mkdir -p "$tmp/Mention/.worktrees"
git -C "$repo" worktree add --quiet --detach "$tmp/Mention/.worktrees/app" HEAD
for r in Bloom oxy Gemies; do
  git -C "$root/$r" worktree add --quiet --detach "$tmp/$r" origin/bloom
done
ln -s ../../oxy "$tmp/Mention/.worktrees/oxy"

say "Mention $(git -C "$repo" rev-parse --short HEAD) against origin/bloom of Bloom ${bloom_sha:0:9}, oxy $(git -C "$tmp/oxy" rev-parse --short HEAD), Gemies $(git -C "$tmp/Gemies" rev-parse --short HEAD)"
cd "$tmp/Mention/.worktrees/app/packages/frontend"
"$bin/bloom" check --platform web
"$bin/bloom" test
say "the app checks and passes its tests against origin."

# The Android app's Kotlin, where the toolchain is (the owner's under .android-build unless the environment names one).
if $android; then
  tools="$root/.android-build"
  [[ -n "${JAVA_HOME:-}" || ! -x "$tools/jdk/Contents/Home/bin/java" ]] || export JAVA_HOME="$tools/jdk/Contents/Home"
  [[ -n "${ANDROID_HOME:-}" || ! -d "$tools/sdk" ]] || export ANDROID_HOME="$tools/sdk" ANDROID_SDK_ROOT="$tools/sdk"
  [[ -n "${GRADLE_USER_HOME:-}" || ! -d "$tools/gradle" ]] || export GRADLE_USER_HOME="$tools/gradle"
  if [[ -z "${BLOOM_GRADLE:-}" && -z "${GRADLE_HOME:-}" ]] && ! command -v gradle >/dev/null 2>&1; then
    gradle_bin="$(ls -d "${GRADLE_USER_HOME:-$HOME/.gradle}"/wrapper/dists/gradle-9.4.1-bin/*/gradle-9.4.1/bin/gradle 2>/dev/null | head -1 || true)"
    [[ -z "$gradle_bin" ]] || export BLOOM_GRADLE="$gradle_bin"
  fi
  if [[ -z "${JAVA_HOME:-}" ]] && ! command -v java >/dev/null 2>&1; then
    say "no JDK (JAVA_HOME); the Android Kotlin check is skipped (CI's android-kotlin-bloom.yml still runs it)."
  elif [[ -z "${ANDROID_HOME:-}" || ! -d "${ANDROID_HOME}" ]]; then
    say "no Android SDK (ANDROID_HOME); the Android Kotlin check is skipped (CI's android-kotlin-bloom.yml still runs it)."
  elif [[ -z "${BLOOM_GRADLE:-}" && -z "${GRADLE_HOME:-}" ]] && ! command -v gradle >/dev/null 2>&1; then
    say "no Gradle 9.4.1 (BLOOM_GRADLE, GRADLE_HOME or gradle on PATH); the Android Kotlin check is skipped."
  else
    started=$(date +%s)
    "$bin/bloom" build android --check-only
    say "the Android app's Kotlin compiles against origin ($(($(date +%s) - started)) s)."
  fi
fi
