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
its secret-scan script when the repo has one. Seconds, no network, no database.
When the push touches `packages/frontend`, it also runs the app's part of `bun run typecheck`
and `bun run test` on the pushed commit (`scripts/check-bloom-against-origin.sh --hook`:
`bloom check` and `bloom test` against the locked Bloom release and the pinned SDKs, plus
the Android Kotlin when the push reaches it); that one needs the network and the frontend
toolchain, and it fails, never skips, when either is missing. `bun run verify` runs the same checks by hand.

This is a subset of `bun run check` on purpose: the full gate builds every package and runs
the backend suite against PostgreSQL, minutes that CI spends anyway (`ci.yml`), while a push
should cost seconds unless it changes the app.

- A check passes only when it exits 0. A non-zero exit, an end by a signal (a killed tool) or a
  run past its time limit (20 minutes unless the check names its own `timeoutMs`; the hung check
  is stopped with everything it started) fails it, whatever it printed. A pinned Bun that cannot
  be had (below) stops the push too. Only a tool that cannot be started at all, no base to compare
  with or an unexpected error lets the push through with a warning. Why: in Bloom's hook a
  rustfmt that hung and was killed counted as passed.
- The checks read the working tree, so they speak only for the commit that is checked out.
- `git push origin HEAD` is understood; deleting a branch and pushing a tag are never checked.

## Which Bun

The one this repository pins in `package.json` (`packageManager`), never the `bun` first on
PATH: a check under another Bun fails for nothing or tests the wrong thing. The hook asks
`oxy-pinned-bun` (from the `@oxy.so/doctor` devDependency) for it and puts it first on PATH,
so every check, and every `bun` a check starts, runs under the pin. That is the `bun` on PATH
when it already is the pin, else a cached copy in `~/.cache/oxy/bun/`, else one fetched once
from the npm registry into that cache. Offline with an empty cache, or before `bun install`,
the push stops with the command that fixes it; it never falls back to another version. CI
reads the same pin (`bun-version-file: package.json`).

## Skipping

`OXY_SKIP_PRE_PUSH=1 git push` skips one push (`--no-verify` too). CI runs every check
regardless, so a skipped push only moves the failure to CI, where it costs a slot.

The canonical copy of this hook is in the `OxyHQ/oxy` repo (`scripts/pre-push.mjs`, which
also carries Oxy's own guards); this one is the generic version.
