#!/usr/bin/env bash
#
# Ships the commits of this worktree to main through the merge queue: main is never pushed to directly
# (its ruleset requires the queue and CI complete). From a clean worktree whose HEAD is on top of
# origin/main:
#
#   scripts/ship.sh                 push a short-lived branch, open its pull request, enqueue it, and return
#   scripts/ship.sh --wait          … and wait until the queue merged it (or dropped it), then delete the branch
#   scripts/ship.sh --title "…"     the pull request's title (default: the last commit's subject)
#   scripts/ship.sh --branch name   the branch (default: ship/<first 8 of HEAD>-<slug of the title>)
#
# 1. Refuses a dirty tree or a HEAD that adds nothing to origin/main; rebases onto a newer origin/main
#    (stops, changing nothing, when that conflicts).
# 2. Pushes HEAD to the branch: the pre-push hook runs its gates as for any push (never skip it).
# 3. Opens the pull request against main (the commits' messages are its body) and turns auto-merge on:
#    GitHub enqueues it once its checks pass, and the queue merges it with the PRs around it (squash).
# 4. With --wait, polls until it is merged (exit 0, the merge commit printed), closed or dequeued (exit 1),
#    or SHIP_TIMEOUT minutes pass (default 90; exit 2, it stays enqueued). The branch is deleted after the
#    merge (the repository deletes merged head branches too).
#
# In Bloom, the printed pull request number is what an app's push waits for when it needs this change on main:
#   BLOOM_WAIT_FOR=<number> git push      (Gemies/Mention scripts/check-bloom-against-origin.sh --wait-for)
# After the merge there is nothing to sync: Bloom's mirror updater (scripts/update-mirrors.sh) fast-forwards the shared checkouts.
#
# ONE file for every repository that ships this way: Bloom's scripts/ship.sh is the canonical copy, and another repository's is the
# same bytes (its own check fails when it differs: Mention's scripts/check-ship-copy.sh). The repository is the remote's
# (SHIP_REPO overrides it), so nothing in here names one.
set -euo pipefail
# A UTF-8 locale whatever the caller's: the messages and titles hold non-ASCII text (…, accents), and under another locale bash reads the bytes
# after a bare `$name` as part of its name (`upstream…: unbound variable`) and `tr` splits a title's letters. A variable before text is braced too.
locales="$(locale -a 2>/dev/null || true)"
for utf8 in C.UTF-8 en_US.UTF-8 C.utf8 en_US.utf8; do
  if grep -qx "$utf8" <<<"$locales"; then
    export LC_ALL="$utf8"
    break
  fi
done
case "${LC_ALL:-}" in
  *[Uu][Tt][Ff]-8 | *[Uu][Tt][Ff]8) ;;
  *) echo "ship: no UTF-8 locale on this machine (locale -a)" >&2; exit 2 ;;
esac

wait=false
title=""
branch=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --wait) wait=true ;;
    --title) title="${2:?--title needs a value}"; shift ;;
    --branch) branch="${2:?--branch needs a value}"; shift ;;
    -h | --help) sed -n '2,24p' "$0"; exit 0 ;;
    *) echo "ship: unknown argument $1" >&2; exit 2 ;;
  esac
  shift
done

say() { echo "ship: $*" >&2; }
remote="${SHIP_REMOTE:-origin}"
# owner/name from the remote's URL (https://github.com/OxyHQ/Bloom.git, git@github.com:OxyHQ/Bloom.git).
origin_url="$(git remote get-url "$remote" 2>/dev/null || true)"
origin_repo="$(sed -E 's#^(https?://[^/]+/|[^@]+@[^:]+:)##; s#\.git$##' <<<"$origin_url")"
repo="${SHIP_REPO:-$origin_repo}"
[[ "$repo" == */* ]] || { say "cannot tell the repository from $remote (${origin_url:-no URL}); set SHIP_REPO=owner/name"; exit 2; }
base="${SHIP_BASE:-main}"

command -v gh >/dev/null 2>&1 || { say "gh is not on PATH"; exit 2; }
root="$(git rev-parse --show-toplevel)"
cd "$root"
if [[ -n "$(git status --porcelain --untracked-files=no)" ]]; then
  say "the worktree has uncommitted changes; commit them (git add <paths> && git commit … -- <paths>) first."
  exit 2
fi

git fetch --quiet "$remote" "$base"
upstream="$remote/$base"
if [[ -z "$(git rev-list "$upstream..HEAD")" ]]; then
  say "HEAD adds nothing to $upstream; nothing to ship."
  exit 2
fi
if ! git merge-base --is-ancestor "$upstream" HEAD; then
  say "rebasing onto ${upstream}…"
  if ! git rebase --quiet "$upstream"; then
    git rebase --abort || true
    say "the rebase onto $upstream conflicts; resolve it by hand (nothing was changed)."
    exit 1
  fi
fi

[[ -n "$title" ]] || title="$(git log -1 --format=%s HEAD)"
if [[ -z "$branch" ]]; then
  slug="$(printf '%s' "$title" | tr '[:upper:]' '[:lower:]' | tr -c 'a-z0-9' '-' | tr -s '-' | cut -c1-40 | sed 's/^-//; s/-$//')"
  branch="ship/$(git rev-parse --short=8 HEAD)-${slug:-change}"
fi

say "pushing $(git rev-list --count "$upstream..HEAD") commit(s) to $branch (the pre-push hook runs)…"
# The ship branch is this worktree's alone: a second run after an amend replaces it.
git push --quiet --force "$remote" "HEAD:refs/heads/$branch"

body="$(mktemp "${TMPDIR:-/tmp}/ship-body.XXXXXX")"
trap 'rm -f "$body" "$body.log" "$body.err"' EXIT
# The commits' messages, or only their subjects past 20 commits; GitHub takes at most 65536 characters.
if (($(git rev-list --count --no-merges "$upstream..HEAD") > 20)); then
  git log --reverse --no-merges --format='- %s' "$upstream..HEAD" >"$body.log"
else
  git log --reverse --no-merges --format='### %s%n%n%b' "$upstream..HEAD" >"$body.log"
fi
{
  head -c 60000 "$body.log"
  printf '\n\nShipped with scripts/ship.sh: auto-merge through the merge queue.\n'
} >"$body"
rm -f "$body.log"
# A second run on the same branch (after a fix) reuses its open pull request.
number="$(gh pr list --repo "$repo" --head "$branch" --state open --json number --jq '.[0].number // empty' 2>/dev/null)"
if [[ -n "$number" ]]; then
  url="https://github.com/$repo/pull/$number"
else
  if ! url="$(gh pr create --repo "$repo" --base "$base" --head "$branch" --title "$title" --body-file "$body" 2>"$body.err")"; then
    cat "$body.err" >&2
    say "could not open the pull request; $branch is pushed."
    exit 1
  fi
  number="${url##*/}"
fi
gh pr merge "$number" --repo "$repo" --auto >/dev/null 2>&1 || gh pr merge "$number" --repo "$repo" --auto --squash >/dev/null
say "pull request #$number ($url): auto-merge on, it joins the queue once its checks pass."
echo "$number"

$wait || exit 0

deadline=$((SECONDS + ${SHIP_TIMEOUT:-90} * 60))
while :; do
  state="$(gh pr view "$number" --repo "$repo" --json state,mergeCommit,autoMergeRequest \
    --jq '"\(.state) \(.mergeCommit.oid // "") \(if .autoMergeRequest then "auto" else "noauto" end)"')"
  read -r pr_state merge_commit auto <<<"$state"
  case "$pr_state" in
    MERGED)
      say "#$number merged as ${merge_commit:0:10}."
      git push --quiet "$remote" --delete "$branch" 2>/dev/null || true
      exit 0
      ;;
    CLOSED)
      say "#$number was closed without merging."
      exit 1
      ;;
  esac
  queued="$(gh api graphql -f query="{repository(owner:\"${repo%%/*}\",name:\"${repo##*/}\"){pullRequest(number:$number){isInMergeQueue}}}" \
    --jq .data.repository.pullRequest.isInMergeQueue 2>/dev/null || echo unknown)"
  checks="$(gh pr checks "$number" --repo "$repo" --json name,bucket --jq '[.[]|select(.name=="CI complete")|.bucket]|first // "pending"' 2>/dev/null || echo pending)"
  if [[ "$auto" == noauto && "$queued" == false ]]; then
    say "#$number left the queue without merging (its checks: CI complete $checks); fix it and run ship.sh again, or re-enable auto-merge."
    exit 1
  fi
  if ((SECONDS >= deadline)); then
    say "#$number is not merged after ${SHIP_TIMEOUT:-90} minutes (CI complete $checks, in queue: $queued); it stays enqueued."
    exit 2
  fi
  sleep 30
done
