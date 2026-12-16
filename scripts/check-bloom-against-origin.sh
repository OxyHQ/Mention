#!/usr/bin/env bash
# Checks the Bloom app (packages/frontend) the way deploy-web.yml does, on this machine, before a push.
#
# Check a clean Mention HEAD against its frozen release of the Bloom compiler, UI and platform
# runtimes, plus the SDKs at the commits its pins name (packages/frontend/pins/). Only the isolated frontend toolchain is installed, so
# declarations in the developer's workspace cannot change the result.
#
#   scripts/check-bloom-against-origin.sh [--hook] [--android]
#
# The root scripts (`bun run typecheck`, `bun run test`, and so `check`) call it for the app's part:
#   --only check | --only test        run only `bloom check --platform web` (typecheck:frontend) or `bloom test` (test:frontend)
#   --working-tree                    check the working tree (uncommitted and untracked files included) instead of HEAD: a
#                                     snapshot commit is written to the object store (no ref, index or file of yours changes)
#   --in-place, or BLOOM_CHECK_IN_PLACE=1
#                                     the tree is already laid out beside this checkout and the frontend toolchain installed
#                                     (CI's web job, which checks those out itself): run `bloom` here, fetch and install nothing
#
# The temporary tree mirrors deploy-web.yml. The Android check generates and compiles phone and TV Kotlin
# in a kept tree under a lock. Missing tools or an installation error fail either mode.
#
# The Android toolchain: JAVA_HOME, ANDROID_HOME and Gradle 9.4.1 (BLOOM_GRADLE, GRADLE_HOME, or `gradle` on PATH),
# by default the owner's under <root>/.android-build (jdk, sdk, gradle). Without it the check fails, from the hook too:
# it never skips (a skipped Android check let a push break main's Android build, 2026-12-12).
#
# The Android step runs one at a time on this machine: every repo's check (Gemies', Mention's, Bloom's compile-apps.sh) takes
# the same lock, $ANDROID_CHECK_LOCK (default <root>/.android-build/android-check.lock: a mkdir directory holding its holder's
# pid). Concurrent Kotlin compiles in one shared daemon ran out of memory (GC overhead limit exceeded) and blocked pushes for
# an hour. A queued push waits its turn; a holder that died is reaped; after $ANDROID_CHECK_LOCK_WAIT minutes (default 45) the
# check FAILS with who holds the lock, it never skips. The compile builds in a tree kept per repo
# (<root>/.android-build/android-check/Mention/{Mention/.worktrees/app,oxy,Gemies,Allo,Clarity}, worktrees moved to this commit and the pins, their
# generated .bloom/ and Gradle's build kept, so it is incremental), with a fixed Gradle heap ($ANDROID_CHECK_GRADLE_HEAP, default
# 4g) and the Kotlin daemon's arguments from the generated project (Bloom's), which every repo's check shares, so one warm Gradle and Kotlin daemon serves them all.
#
set -euo pipefail
# A hook inherits GIT_DIR and friends, which would point every `git -C <other repo>` below at this one.
while read -r var; do unset "$var"; done < <(env | sed -n 's/^\(GIT_[A-Z_]*\)=.*/\1/p')

hook=false
android=false
only=all
working_tree=false
in_place="${BLOOM_CHECK_IN_PLACE:-}"
[[ "$in_place" == 1 ]] && in_place=true || in_place=false
while [[ $# -gt 0 ]]; do
  case "$1" in
    --hook) hook=true ;;
    --android) android=true ;;
    --only) only="${2:?--only needs check or test}"; shift ;;
    --only=*) only="${1#--only=}" ;;
    --working-tree) working_tree=true ;;
    --in-place) in_place=true ;;
    *) echo "check-bloom-against-origin: unknown argument $1" >&2; exit 2 ;;
  esac
  shift
done
case "$only" in all | check | test) ;; *) echo "check-bloom-against-origin: --only takes check or test, not '$only'" >&2; exit 2 ;; esac

say() { echo "check-bloom-against-origin: $*" >&2; }
cannot_run() {
  say "$1."
  if $hook; then
    say "the push is stopped: this check cannot run here, and it never skips (fix the toolchain or the checkout, then push again)."
  else
    say "this check cannot run here, and it never skips (fix the toolchain or the checkout, then run it again)."
  fi
  exit 1
}

# The machine's Android compile lock is a directory made with mkdir, which is atomic, holding the pid
# and start time of its holder and what it does. A holder no longer running is reaped (one waiter at a time, under
# <lock>.reap); a lock without a pid is reaped after 30 min. Waiting longer than $ANDROID_CHECK_LOCK_WAIT minutes fails.
held_locks=()
started_of() { ps -o lstart= -p "$1" 2>/dev/null || true; }
lock_stale() {
  local pid
  pid="$(cat "$1/pid" 2>/dev/null || true)"
  if [[ -z "$pid" ]]; then
    [[ -n "$(find "$1" -maxdepth 0 -mmin +30 2>/dev/null)" ]]
  else
    [[ "$(started_of "$pid")" != "$(cat "$1/started" 2>/dev/null || true)" ]]
  fi
}
lock_take() { # lock_take <dir> <what this run does>
  local lock="$1" wait_min="${ANDROID_CHECK_LOCK_WAIT:-45}" start=$SECONDS next=0 pid what
  mkdir -p "$(dirname "$lock")"
  until mkdir "$lock" 2>/dev/null; do
    if lock_stale "$lock"; then
      [[ -z "$(find "$lock.reap" -maxdepth 0 -mmin +1 2>/dev/null)" ]] || rmdir "$lock.reap" 2>/dev/null || true
      if mkdir "$lock.reap" 2>/dev/null; then
        if lock_stale "$lock"; then
          say "reaping $lock, left by pid $(cat "$lock/pid" 2>/dev/null || echo '?') ($(cat "$lock/what" 2>/dev/null || echo '?'))"
          rm -rf "$lock"
        fi
        rmdir "$lock.reap" 2>/dev/null || true
      fi
      continue
    fi
    pid="$(cat "$lock/pid" 2>/dev/null || echo '?')"
    what="$(cat "$lock/what" 2>/dev/null || echo '?')"
    if (( SECONDS - start >= wait_min * 60 )); then
      say "FAILED: $lock is still held after ${wait_min} min, by pid $pid ($what). Nothing was checked, so the push stops; push again when it is free (if pid $pid is hung, stop it). ANDROID_CHECK_LOCK_WAIT sets the wait in minutes."
      exit 1
    fi
    if (( SECONDS >= next )); then
      say "waiting for $lock: pid $pid holds it ($what); $((SECONDS - start)) s so far, up to ${wait_min} min."
      next=$((SECONDS + 60))
    fi
    sleep 2
  done
  echo $$ >"$lock/pid"
  started_of $$ >"$lock/started"
  echo "$2" >"$lock/what"
  held_locks+=("$lock")
}
lock_release() { [[ "$(cat "$1/pid" 2>/dev/null || true)" != "$$" ]] || rm -rf "$1"; }

tmp=""
cleanup() {
  cd / # out of the temporary tree before it is removed (a later command would start in a deleted directory)
  for lock in ${held_locks[@]+"${held_locks[@]}"}; do lock_release "$lock"; done
  [[ -n "$tmp" ]] || return 0
  for wt in "$tmp/Mention/.worktrees/app:$repo" "$tmp/oxy:$root/oxy" "$tmp/Gemies:$root/Gemies" "$tmp/Allo:$root/Allo" "$tmp/Clarity:$root/Clarity"; do
    git -C "${wt#*:}" worktree remove --force "${wt%%:*}" >/dev/null 2>&1 || true
  done
  rm -rf "$tmp"
}
# bash 3.2 (macOS's) exits 0 on an unbound variable when an EXIT trap is set: only a run that reaches its end passes.
finished=false
trap 'cleanup; [[ $finished == true ]] || exit 1' EXIT

# A worktree of <repo> at <dir>, kept across checks and moved to <rev>; its untracked files go, except the generated
# .bloom/ (the Gradle project and its build, which make the next compile incremental).
kept_worktree() { # kept_worktree <repo> <dir> <rev>
  if [[ -e "$2/.git" ]] && git -C "$2" rev-parse --git-dir >/dev/null 2>&1; then
    git -C "$2" checkout --quiet --detach --force "$3"
  else
    rm -rf "${2:?}"
    git -C "$1" worktree prune
    mkdir -p "$(dirname "$2")"
    git -C "$1" worktree add --quiet --detach "$2" "$3"
  fi
  git -C "$2" clean -qffdx -e .bloom
}

# `bloom check --platform web` and/or `bloom test` (--only), with the app's toolchain, in packages/frontend.
run_bloom() {
  [[ "$only" == test ]] || bun run bloom check --platform web
  [[ "$only" == check ]] || bun run bloom test
}
what_ran() {
  case "$only" in check) echo "checks" ;; test) echo "passes its tests" ;; *) echo "checks and passes its tests" ;; esac
}

repo="$(git rev-parse --show-toplevel)"
# CI's web job lays out the tree (oxy, Gemies, Allo, Clarity beside it) and installs the frontend toolchain itself, then
# runs the root scripts with BLOOM_CHECK_IN_PLACE=1: the app is checked where it is, nothing is fetched or installed.
if $in_place; then
  $android && { say "--android cannot run --in-place."; exit 2; }
  [[ -f "$repo/packages/frontend/bloom.json" ]] || { say "no Bloom app in $repo; nothing to check."; finished=true; exit 0; }
  [[ -d "$repo/packages/frontend/toolchain/node_modules" ]] || cannot_run "--in-place needs the frontend toolchain installed (bun install --cwd packages/frontend/toolchain), and it is not"
  cd "$repo/packages/frontend"
  run_bloom
  say "the app $(what_ran) in place."
  finished=true
  exit 0
fi
main_repo="$(cd "$(git -C "$repo" rev-parse --path-format=absolute --git-common-dir)/.." && pwd)"
root="${OXYHQ_ROOT:-$(dirname "$main_repo")}"
# The published CLI uses Node and Bun. The shared development machine also keeps Node under .android-build.
node_bin="$root/.android-build/bloom-toolchain/node24/bin"
[[ ! -d "$node_bin" ]] || command -v node >/dev/null 2>&1 || export PATH="$node_bin:$PATH"
command -v bun >/dev/null 2>&1 || [[ ! -x "$HOME/.bun/bin/bun" ]] || export PATH="$HOME/.bun/bin:$PATH"
[[ -f "$repo/packages/frontend/bloom.json" ]] || { say "no Bloom app at this commit; nothing to check."; finished=true; exit 0; }
for r in oxy Gemies Allo Clarity; do
  git -C "$root/$r" rev-parse --git-dir >/dev/null 2>&1 || cannot_run "no $r checkout at $root/$r"
done
command -v node >/dev/null 2>&1 || cannot_run "node is not on PATH"
command -v bun >/dev/null 2>&1 || cannot_run "bun is not on PATH, nor at $HOME/.bun/bin"

# What is checked: HEAD (what a push sends), or with --working-tree a snapshot of the working tree, tracked changes and
# untracked files that are not ignored, as a commit on HEAD written through a temporary index (the real one is untouched).
head_sha="$(git -C "$repo" rev-parse HEAD)"
what=HEAD
if $working_tree; then
  snapshot_index="$(mktemp)"
  cp "$(git -C "$repo" rev-parse --path-format=absolute --git-path index)" "$snapshot_index"
  GIT_INDEX_FILE="$snapshot_index" git -C "$repo" add -A
  snapshot_tree="$(GIT_INDEX_FILE="$snapshot_index" git -C "$repo" write-tree)"
  rm -f "$snapshot_index"
  if [[ "$snapshot_tree" != "$(git -C "$repo" rev-parse 'HEAD^{tree}')" ]]; then
    head_sha="$(git -C "$repo" commit-tree "$snapshot_tree" -p HEAD -m 'check-bloom-against-origin: the working tree')"
    what="the working tree"
  fi
fi
# The commits CI, the web deploy and the Android release build with: the app's pins (packages/frontend/pins/, read from the
# commit being checked by .github/scripts/sdk-pins.sh), never a branch head.
pins="$(git -C "$repo" show "$head_sha:.github/scripts/sdk-pins.sh")" || cannot_run "no .github/scripts/sdk-pins.sh in $what"
pin_dir="$(mktemp -d "${TMPDIR:-/tmp}/bloom-origin-pins.XXXXXX")"
mkdir -p "$pin_dir/packages/frontend/pins"
for r in oxy Gemies Allo Clarity; do
  git -C "$repo" show "$head_sha:packages/frontend/pins/$r.pin" >"$pin_dir/packages/frontend/pins/$r.pin" 2>/dev/null || cannot_run "no packages/frontend/pins/$r.pin in $what"
done
declare -A pinned
while IFS='=' read -r r sha; do pinned[$r]=$sha; done < <(bash -c "$pins" sdk-pins "$pin_dir") || cannot_run "the pins do not read"
rm -rf "$pin_dir"
for r in oxy Gemies Allo Clarity; do
  sha="${pinned[$r]:-}"
  [[ -n "$sha" ]] || cannot_run "no pin for $r"
  git -C "$root/$r" cat-file -e "$sha^{commit}" 2>/dev/null || git -C "$root/$r" fetch --quiet origin "$sha" || cannot_run "cannot fetch $r's pinned $sha"
done
oxy_sha="${pinned[oxy]}"
gemies_sha="${pinned[Gemies]}"
allo_sha="${pinned[Allo]}"
clarity_sha="${pinned[Clarity]}"
tmp="$(mktemp -d "${TMPDIR:-/tmp}/bloom-origin-check.XXXXXX")"
mkdir -p "$tmp/Mention/.worktrees"
git -C "$repo" worktree add --quiet --detach "$tmp/Mention/.worktrees/app" "$head_sha"
git -C "$root/oxy" worktree add --quiet --detach "$tmp/oxy" "$oxy_sha"
git -C "$root/Gemies" worktree add --quiet --detach "$tmp/Gemies" "$gemies_sha"
git -C "$root/Allo" worktree add --quiet --detach "$tmp/Allo" "$allo_sha"
git -C "$root/Clarity" worktree add --quiet --detach "$tmp/Clarity" "$clarity_sha"
ln -s ../../oxy "$tmp/Mention/.worktrees/oxy"

say "Mention ${head_sha:0:9} ($what) against its locked Bloom release and its pins: oxy ${oxy_sha:0:9}, Gemies ${gemies_sha:0:9}, Allo ${allo_sha:0:9}, Clarity ${clarity_sha:0:9}"
cd "$tmp/Mention/.worktrees/app/packages/frontend"
bun install --cwd toolchain --frozen-lockfile --ignore-scripts
run_bloom
say "the app $(what_ran) against its Bloom release and its pinned SDKs."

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
    cannot_run "no JDK (JAVA_HOME, nor $tools/jdk) for the Android Kotlin check"
  elif [[ -z "${ANDROID_HOME:-}" || ! -d "${ANDROID_HOME}" ]]; then
    cannot_run "no Android SDK (ANDROID_HOME, nor $tools/sdk) for the Android Kotlin check"
  elif [[ -z "${BLOOM_GRADLE:-}" && -z "${GRADLE_HOME:-}" ]] && ! command -v gradle >/dev/null 2>&1; then
    cannot_run "no Gradle 9.4.1 (BLOOM_GRADLE, GRADLE_HOME, gradle on PATH, nor $tools/gradle's wrapper) for the Android Kotlin check"
  else
    # One Android compile on this machine at a time, in this repo's kept tree, with the heap every repo's check shares.
    android_lock="${ANDROID_CHECK_LOCK:-$tools/android-check.lock}"
    lock_take "$android_lock" "Mention ${head_sha:0:9}: bloom build android --check-only"
    started=$(date +%s)
    kept="$tools/android-check/Mention"
    kept_worktree "$repo" "$kept/Mention/.worktrees/app" "$head_sha"
    kept_worktree "$root/oxy" "$kept/oxy" "$oxy_sha"
    kept_worktree "$root/Gemies" "$kept/Gemies" "$gemies_sha"
    kept_worktree "$root/Allo" "$kept/Allo" "$allo_sha"
    kept_worktree "$root/Clarity" "$kept/Clarity" "$clarity_sha"
    ln -sfn ../../oxy "$kept/Mention/.worktrees/oxy"
    # The Kotlin daemon takes the generated project's arguments (gradle.properties, written by Bloom's compiler: its heap and the
    # 8 MB thread stack Compose's compiler needs), one source for every repo's check. A project property set here replaced them whole
    # and dropped -Xss8m, so Linux's 1 MB default stack overflowed in Compose's compiler (2026-12-14).
    export GRADLE_OPTS="${GRADLE_OPTS:+$GRADLE_OPTS }-Dorg.gradle.jvmargs=-Xmx${ANDROID_CHECK_GRADLE_HEAP:-4g}"
    cd "$kept/Mention/.worktrees/app/packages/frontend"
    bun install --cwd toolchain --frozen-lockfile --ignore-scripts
    bun run bloom build android --check-only
    bun run bloom build android --tv --check-only
    lock_release "$android_lock"
    say "the Android phone and TV apps compile against the pins ($(($(date +%s) - started)) s)."
  fi
fi
finished=true
