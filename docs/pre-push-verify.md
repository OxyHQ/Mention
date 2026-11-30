# Pre-push checks

`git push` runs the fast checks on your own machine first. A push that fails one never
reaches GitHub, so it never becomes a pull request, takes no CI slot and expels nobody
from the merge queue. It is the FIRST filter, not the gate: CI runs everything again,
because a hook can be skipped and differs per machine.

## How it turns on

`bun install` runs the root `prepare` script (`scripts/install-git-hooks.mjs`), which sets
`core.hooksPath` to the committed `.githooks/`. Nothing else to do, for a person or an
agent. It does nothing, and never fails the install, in CI, in a Docker build or tarball
(no `.git`), or in a clone whose owner already chose another `core.hooksPath`.

## What it runs

`scripts/pre-push.mjs`, on the files this push changes (against the remote branch, or
against the default branch for a new one): Biome on the changed files; then this repo's
`verify:fast` package script when it defines one (put the fast guards there); then
`scripts/check-secret-scan.mjs` when the repo has it. Seconds, no network, no database.
`bun run verify` runs the same checks by hand.

- It fails closed only when a check fails. A missing tool, no base to compare with or an
  unexpected error lets the push through with a warning.
- The checks read the working tree, so they speak only for the commit that is checked out.
- `git push origin HEAD` is understood; deleting a branch and pushing a tag are never checked.

## Skipping

`OXY_SKIP_PRE_PUSH=1 git push` skips one push (`--no-verify` too). CI runs every check
regardless, so a skipped push only moves the failure to CI, where it costs a slot.

The canonical copy of this hook is in the `OxyHQ/oxy` repo (`scripts/pre-push.mjs`, which
also carries Oxy's own guards); this one is the generic version.
