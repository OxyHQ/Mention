#!/usr/bin/env bash
#
# Brings the shared checkout up to the upstream branch without losing anyone's work. Run it from
# the shared checkout after you push (and before rebuilding the shared dev binary):
#
#   scripts/sync-shared-checkout.sh [upstream]        (default: the branch's upstream, else origin/bloom)
#
# The same script (and scripts/check-stale-worktree.mjs) lives in Bloom, Mention, Gemies and oxy.
#
# 1. Backs up the working tree's diff and its untracked files' list (BLOOM_SYNC_BACKUP_DIR, else
#    $TMPDIR/bloom-sync).
# 2. Fetches; a local commit already upstream (same patch-id, its diff already in the upstream
#    tree, or an upstream commit of the same subject: published, then rebased) is dropped, any other is replayed on the upstream branch in a temporary
#    worktree. A replay that conflicts stops here with nothing changed.
# 3. Moves the branch to the result keeping the working tree's own hunks: each file someone is
#    editing is merged three ways (their copy, the old HEAD's, the new HEAD's); a file nobody edits
#    takes the new version; a merge that conflicts leaves that file as it was and says so.
# 4. Regenerates the DOM runtime's generated stylesheet modules from the tree (in Bloom), then runs
#    scripts/check-stale-worktree.mjs, whose verdict is this script's exit status.
#
# It never stashes (the stash stack is everyone's) and never touches a file that changed while it ran.
set -euo pipefail

# Run from a copy: the sync rewrites this file when upstream changed it, and bash reads a script as it runs.
if [ -z "${BLOOM_SYNC_COPY:-}" ]; then
  copy=$(mktemp "${TMPDIR:-/tmp}/sync-shared-checkout.XXXXXX")
  cp "$0" "$copy"
  BLOOM_SYNC_COPY=$copy exec bash "$copy" "$@"
fi

upstream=${1:-$(git rev-parse --abbrev-ref --symbolic-full-name '@{upstream}' 2>/dev/null || echo origin/bloom)}
root=$(git rev-parse --show-toplevel)
cd "$root"

if [ -e "$(git rev-parse --git-path rebase-merge)" ] || [ -e "$(git rev-parse --git-path rebase-apply)" ] ||
  [ -e "$(git rev-parse --git-path MERGE_HEAD)" ] || [ -e "$(git rev-parse --git-path CHERRY_PICK_HEAD)" ]; then
  echo "sync-shared-checkout: a rebase, merge or cherry-pick is in progress here; finish it first." >&2
  exit 1
fi
if ! git diff --cached --quiet; then
  echo "sync-shared-checkout: the index holds staged changes (someone is committing); try again after." >&2
  exit 1
fi

# 1. Backup.
backup=${BLOOM_SYNC_BACKUP_DIR:-${TMPDIR:-/tmp}/bloom-sync}
mkdir -p "$backup"
stamp=$(date +%Y%m%d-%H%M%S)
git diff >"$backup/$stamp.patch"
git ls-files --others --exclude-standard >"$backup/$stamp.untracked.txt"
echo "sync-shared-checkout: backup in $backup/$stamp.patch"

# 2. Local commits on the upstream branch.
remote=${upstream%%/*}
git fetch -q "$remote"
old=$(git rev-parse HEAD)
work=$(mktemp -d "${TMPDIR:-/tmp}/bloom-sync-wt.XXXXXX")
scratch=$(mktemp -d "${TMPDIR:-/tmp}/bloom-sync.XXXXXX")
cleanup() {
  git worktree remove --force "$work" >/dev/null 2>&1 || true
  rm -rf "$work" "$scratch" "$BLOOM_SYNC_COPY"
}
trap cleanup EXIT
git worktree add -q --detach "$work" "$upstream"
for c in $(git cherry "$upstream" "$old" | sed -n 's/^+ //p'); do
  if git -C "$work" show "$c" --format= | git -C "$work" apply --check -R - >/dev/null 2>&1; then
    echo "  dropped $(git log -1 --format='%h %s' "$c" | cut -c1-100) (already upstream)"
    continue
  fi
  # Published under another hash and changed since (a rebase that resolved a conflict): the same subject is upstream.
  if git log --format=%s "$(git merge-base "$old" "$upstream")..$upstream" | grep -qxF -- "$(git log -1 --format=%s "$c")"; then
    echo "  dropped $(git log -1 --format='%h %s' "$c" | cut -c1-100) (upstream under another hash)"
    continue
  fi
  if ! git -C "$work" cherry-pick --empty=drop "$c" >/dev/null 2>&1; then
    git -C "$work" cherry-pick --abort >/dev/null 2>&1 || true
    echo "sync-shared-checkout: $(git log -1 --format='%h %s' "$c" | cut -c1-100) does not replay on $upstream; nothing changed." >&2
    exit 1
  fi
  echo "  kept    $(git log -1 --format='%h %s' "$c" | cut -c1-100)"
done
new=$(git -C "$work" rev-parse HEAD)

# 3. The working tree onto the new HEAD.
edited=$(git diff --name-only --diff-filter=M "$old")
changed=$(git diff --no-renames --name-status "$old" "$new")
while IFS= read -r f; do
  [ -n "$f" ] || continue
  case $f in *.generated.*) continue ;; esac # regenerated below
  mkdir -p "$scratch/$(dirname "$f")"
  cp "$f" "$scratch/$f.mine"
  git cat-file -p "$old:$f" >"$scratch/$f.base"
  if git cat-file -e "$new:$f" 2>/dev/null; then git cat-file -p "$new:$f" >"$scratch/$f.theirs"; else : >"$scratch/$f.theirs"; fi
  if git merge-file -p "$scratch/$f.mine" "$scratch/$f.base" "$scratch/$f.theirs" >"$scratch/$f.out" 2>/dev/null; then
    if cmp -s "$f" "$scratch/$f.mine"; then cp "$scratch/$f.out" "$f"; else echo "  left    $f (changed while syncing)"; fi
  else
    echo "  left    $f (its hunks conflict with $upstream: merge them by hand)"
  fi
done <<<"$edited"
while IFS=$'\t' read -r status f; do
  [ -n "${f:-}" ] || continue
  if printf '%s\n' "$edited" | grep -qxF -- "$f"; then
    case $f in *.generated.*) ;; *) continue ;; esac
  fi
  if [ "$status" = D ]; then
    rm -f -- "$f"
  elif [ "$status" = A ] && [ -e "$f" ] && ! git cat-file -p "$new:$f" | cmp -s - "$f"; then
    echo "  left    $f (untracked here with other contents than $upstream's)"
  else
    mkdir -p "$(dirname "$f")"
    git cat-file -p "$new:$f" >"$f"
    if git ls-tree "$new" -- "$f" | grep -q '^100755'; then chmod +x "$f"; else chmod -x "$f"; fi
  fi
done <<<"$changed"
git reset -q --soft "$new"
git reset -q
echo "sync-shared-checkout: $(git rev-parse --abbrev-ref HEAD) is $upstream + $(git rev-list --count "$upstream..HEAD") unpublished commit(s)"

# 4. Generated files from the tree, then the guard.
if [ ! -f runtime/web/scripts/dom/generate.ts ]; then
  :
elif command -v bun >/dev/null 2>&1; then
  (cd runtime/web && bun scripts/dom/generate.ts >/dev/null)
else
  echo "sync-shared-checkout: no bun, so runtime/web's generated modules were taken from $upstream, not regenerated." >&2
fi
runner=$(command -v bun || command -v node)
if [ -f scripts/check-stale-worktree.mjs ]; then
  "$runner" scripts/check-stale-worktree.mjs --upstream "$upstream" .
else
  echo "sync-shared-checkout: no scripts/check-stale-worktree.mjs at $upstream, so nothing checked the tree for stale copies." >&2
fi
