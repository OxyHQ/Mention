#!/usr/bin/env bash
# Checks the Bloom app (packages/frontend) the way deploy-web.yml does, on this machine, before a push.
#
# The web deploy (and CI, and the Android build) builds the commit against the Bloom commit it pins (`packages/frontend/bloom.pin`)
# and the HEAD of OxyHQ/oxy's, OxyHQ/Allo's and OxyHQ/Clarity's `main` and OxyHQ/Gemies' `bloom` branches on GitHub, with a
# compiler built from that Bloom and no node_modules. A check run in the owner's
# checkout reads instead the shared Bloom/oxy/Gemies/Allo/Clarity checkouts (often ahead of origin, or with uncommitted
# work) and the root node_modules (whose TS declarations resolve names, like `IconComponent`, that a clean
# tree does not have). So a commit that checks here can fail the web deploy after it.
#
# This lays out the same tree as the workflow in a temporary directory:
#   <tmp>/Mention/.worktrees/app   this repository at HEAD (committed work only)
#   <tmp>/Bloom                                        Bloom at the commit HEAD pins (packages/frontend/bloom.pin)
#   <tmp>/oxy, <tmp>/Gemies, <tmp>/Allo, <tmp>/Clarity  oxy, Allo and Clarity at origin/main, Gemies at origin/bloom, freshly
#                                                      fetched
#   <tmp>/Mention/.worktrees/oxy -> ../../oxy
# builds the compiler of that Bloom commit (cached per commit, see below) and runs `bloom check --platform web`
# and `bloom test` in the app; with `--android`, also `bloom build android --check-only` (the Android project
# generated and its Kotlin compiled, as android-kotlin-bloom.yml does: `bloom check --platform android` runs no
# kotlinc, and a push that passed it broke the APK). The temporary tree is removed on exit.
#
#   scripts/check-bloom-against-origin.sh                    by hand (fails when a tool or the network is missing)
#   scripts/check-bloom-against-origin.sh --hook             from the pre-push hook (fails the same way: it never skips)
#   scripts/check-bloom-against-origin.sh --wait-for <n>     first waits until OxyHQ/Bloom#<n> is merged into main, then
#                                                            fails unless the pin contains it (BLOOM_WAIT_FOR=<n> git push
#                                                            does the same from the hook)
#
# Bloom is the pin, not origin/main: the check predicts what CI and the deploy build, and both build the pin. Bloom's main
# reaches the app only through the pull request that moves the pin (bloom-pin.yml, OxyHQ/oxy bloom-pin.yml), whose
# own CI is the forward check; Bloom checks the apps against its own changes (its compile-apps.sh and CI). Checking origin/main
# here would stop a push for a Bloom change the app has not taken yet, and pass one the deploy does not build.
#   scripts/check-bloom-against-origin.sh [--hook] --android  and the Android app's Kotlin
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
# (<root>/.android-build/android-check/Mention/{Mention/.worktrees/app,Bloom,oxy,Gemies,Allo,Clarity}, worktrees moved to this commit and origin/bloom, their
# generated .bloom/ and Gradle's build kept, so it is incremental), with a fixed Gradle heap ($ANDROID_CHECK_GRADLE_HEAP, default
# 4g) and the Kotlin daemon's arguments from the generated project (Bloom's), which every repo's check shares, so one warm Gradle and Kotlin daemon serves them all.
#
# The compiler cache: $BLOOM_ORIGIN_CHECK_CACHE, by default <the folder holding Mention, Bloom and oxy>/
# .android-build/bloom-origin-check, with a Bloom worktree it builds in (`build/`, registered in Bloom's
# `git worktree list`), its cargo target (`target/`) and the binaries of the last three Bloom commits (`bin/`).
# cargo and rustc come from PATH, else the owner's Bloom toolchain (<root>/.android-build/bloom-toolchain: cargo, rustup, node24).

set -euo pipefail
# A hook inherits GIT_DIR and friends, which would point every `git -C <other repo>` below at this one.
while read -r var; do unset "$var"; done < <(env | sed -n 's/^\(GIT_[A-Z_]*\)=.*/\1/p')

hook=false
android=false
wait_for="${BLOOM_WAIT_FOR:-}"
while [[ $# -gt 0 ]]; do
  case "$1" in
    --hook) hook=true ;;
    --android) android=true ;;
    --wait-for) wait_for="${2:?--wait-for needs a Bloom pull request number}"; shift ;;
    --wait-for=*) wait_for="${1#--wait-for=}" ;;
    *) echo "check-bloom-against-origin: unknown argument $1" >&2; exit 2 ;;
  esac
  shift
done

say() { echo "check-bloom-against-origin: $*" >&2; }
# A check that cannot run FAILS, from the hook too, with what is missing: it never skips. A skip (cargo not on PATH, 2026-12-12)
# passed a push whose Android Kotlin did not compile, and main's build broke. The toolchain is resolved below first.
cannot_run() {
  say "$1."
  say "the push is stopped: this check cannot run here, and it never skips (fix the toolchain or the checkout, then push again)."
  exit 1
}

# Locks (the compiler cache's, the machine's Android compile): a directory made with mkdir, which is atomic, holding the pid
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
  for lock in ${held_locks[@]+"${held_locks[@]}"}; do lock_release "$lock"; done
  [[ -n "$tmp" ]] || return 0
  for wt in "$tmp/Mention/.worktrees/app:$repo" "$tmp/Bloom:$root/Bloom" "$tmp/oxy:$root/oxy" "$tmp/Gemies:$root/Gemies" "$tmp/Allo:$root/Allo" "$tmp/Clarity:$root/Clarity"; do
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

repo="$(git rev-parse --show-toplevel)"
main_repo="$(cd "$(git -C "$repo" rev-parse --path-format=absolute --git-common-dir)/.." && pwd)"
root="${OXYHQ_ROOT:-$(dirname "$main_repo")}"
# The owner's toolchain under <root>/.android-build (Bloom's: cargo, rustup, Node 24; bun's own install), so a push from a shell
# that never exported it still runs every check instead of stopping at a missing cargo.
toolchain="$root/.android-build/bloom-toolchain"
if ! command -v cargo >/dev/null 2>&1 && [[ -x "$toolchain/cargo/bin/cargo" ]]; then
  export CARGO_HOME="$toolchain/cargo" RUSTUP_HOME="$toolchain/rustup" PATH="$toolchain/cargo/bin:$PATH"
fi
[[ ! -d "$toolchain/node24/bin" ]] || command -v node >/dev/null 2>&1 || export PATH="$toolchain/node24/bin:$PATH"
command -v bun >/dev/null 2>&1 || [[ ! -x "$HOME/.bun/bin/bun" ]] || export PATH="$HOME/.bun/bin:$PATH"
cache="${BLOOM_ORIGIN_CHECK_CACHE:-$root/.android-build/bloom-origin-check}"

[[ -f "$repo/packages/frontend/bloom.json" ]] || { say "no Bloom app at this commit; nothing to check."; finished=true; exit 0; }
for r in Bloom oxy Gemies Allo Clarity; do
  git -C "$root/$r" rev-parse --git-dir >/dev/null 2>&1 || cannot_run "no $r checkout at $root/$r"
done
command -v cargo >/dev/null 2>&1 || cannot_run "cargo is not on PATH, nor at $toolchain/cargo/bin (export the Bloom toolchain's CARGO_HOME, RUSTUP_HOME and PATH)"
command -v bun >/dev/null 2>&1 || cannot_run "bun is not on PATH, nor at $HOME/.bun/bin"

# A change that needs a Bloom pull request still in the merge queue waits for it to land on Bloom's main
# (`BLOOM_WAIT_FOR=<number> git push`, or --wait-for <number>): polled with gh until it is merged, failing when it is
# closed or after $BLOOM_WAIT_TIMEOUT minutes (default 60). Never skipped, even from the hook: the push asked for it. Then the
# pin must contain its merge (checked below): the change moves packages/frontend/bloom.pin to Bloom's main in the same commit.
if [[ -n "$wait_for" ]]; then
  [[ "$wait_for" =~ ^[0-9]+$ ]] || { say "--wait-for takes a Bloom pull request number, not '$wait_for'."; exit 2; }
  command -v gh >/dev/null 2>&1 || { say "gh is not on PATH; cannot wait for OxyHQ/Bloom#$wait_for."; exit 1; }
  deadline=$((SECONDS + ${BLOOM_WAIT_TIMEOUT:-60} * 60))
  say "waiting for OxyHQ/Bloom#$wait_for to be merged into main…"
  while :; do
    state="$(gh pr view "$wait_for" --repo OxyHQ/Bloom --json state --jq .state 2>/dev/null || echo UNKNOWN)"
    case "$state" in
      MERGED)
        say "OxyHQ/Bloom#$wait_for is merged."
        wait_merge="$(gh pr view "$wait_for" --repo OxyHQ/Bloom --json mergeCommit --jq .mergeCommit.oid)"
        break
        ;;
      CLOSED) say "OxyHQ/Bloom#$wait_for was closed without merging."; exit 1 ;;
    esac
    if ((SECONDS >= deadline)); then
      say "OxyHQ/Bloom#$wait_for is not merged after ${BLOOM_WAIT_TIMEOUT:-60} minutes ($state); push again once it lands."
      exit 1
    fi
    sleep 30
  done
fi

# Each repository's line: Bloom's, Allo's and Clarity's are `main` (Bloom's only branch since its first official release; Allo's
# since its launch, oxy's since oxy#2560), Gemies' `bloom`. Bloom's is fetched for the pin's commit, which is on it.
line_of() { case $1 in Gemies) echo bloom ;; *) echo main ;; esac; }
for r in Bloom oxy Gemies Allo Clarity; do
  git -C "$root/$r" fetch --quiet origin "$(line_of "$r")" || cannot_run "cannot fetch $r's origin/$(line_of "$r")"
done
# The Bloom commit HEAD pins, as CI and the deploy read it.
pin_file=packages/frontend/bloom.pin
bloom_sha="$(git -C "$repo" show "HEAD:$pin_file" 2>/dev/null | tr -d '[:space:]' || true)"
[[ "$bloom_sha" =~ ^[0-9a-f]{40}$ ]] || cannot_run "HEAD's $pin_file holds no Bloom commit (40 hex digits)"
git -C "$root/Bloom" cat-file -e "$bloom_sha^{commit}" 2>/dev/null || git -C "$root/Bloom" fetch --quiet origin "$bloom_sha" ||
  cannot_run "Bloom has no commit $bloom_sha ($pin_file)"
if [[ -n "${wait_merge:-}" ]] && ! git -C "$root/Bloom" merge-base --is-ancestor "$wait_merge" "$bloom_sha"; then
  say "$pin_file pins Bloom ${bloom_sha:0:9}, which does not contain OxyHQ/Bloom#$wait_for (${wait_merge:0:9})."
  say "move the pin in this change: git -C $root/Bloom rev-parse origin/main >$pin_file, commit, and push again."
  exit 1
fi

# The compiler of Bloom's origin/main, built once per Bloom commit. One build at a time (the cache's lock).
bin="$cache/bin/$bloom_sha"
if [[ ! -x "$bin/bloom" ]]; then
  mkdir -p "$cache"
  lock_take "$cache/lock" "building the compiler of Bloom ${bloom_sha:0:9} for Mention's check"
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
  lock_release "$cache/lock"
fi

head_sha="$(git -C "$repo" rev-parse HEAD)"
oxy_sha="$(git -C "$root/oxy" rev-parse "origin/$(line_of oxy)")"
gemies_sha="$(git -C "$root/Gemies" rev-parse "origin/$(line_of Gemies)")"
allo_sha="$(git -C "$root/Allo" rev-parse "origin/$(line_of Allo)")"
clarity_sha="$(git -C "$root/Clarity" rev-parse "origin/$(line_of Clarity)")"
tmp="$(mktemp -d "${TMPDIR:-/tmp}/bloom-origin-check.XXXXXX")"
mkdir -p "$tmp/Mention/.worktrees"
git -C "$repo" worktree add --quiet --detach "$tmp/Mention/.worktrees/app" "$head_sha"
git -C "$root/Bloom" worktree add --quiet --detach "$tmp/Bloom" "$bloom_sha"
git -C "$root/oxy" worktree add --quiet --detach "$tmp/oxy" "$oxy_sha"
git -C "$root/Gemies" worktree add --quiet --detach "$tmp/Gemies" "$gemies_sha"
git -C "$root/Allo" worktree add --quiet --detach "$tmp/Allo" "$allo_sha"
git -C "$root/Clarity" worktree add --quiet --detach "$tmp/Clarity" "$clarity_sha"
ln -s ../../oxy "$tmp/Mention/.worktrees/oxy"

say "Mention ${head_sha:0:9} against Bloom ${bloom_sha:0:9} (the pin), oxy ${oxy_sha:0:9} (origin/main), Gemies ${gemies_sha:0:9} (origin/bloom), Allo ${allo_sha:0:9} (origin/main), Clarity ${clarity_sha:0:9} (origin/main)"
cd "$tmp/Mention/.worktrees/app/packages/frontend"
"$bin/bloom" check --platform web
"$bin/bloom" test
say "the app checks and passes its tests against its Bloom pin and origin."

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
    kept_worktree "$root/Bloom" "$kept/Bloom" "$bloom_sha"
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
    "$bin/bloom" build android --check-only
    lock_release "$android_lock"
    say "the Android app's Kotlin compiles against origin ($(($(date +%s) - started)) s)."
  fi
fi
finished=true
