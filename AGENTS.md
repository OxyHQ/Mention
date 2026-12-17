# Mention

Cross-platform social app (iOS, Android, web) with ActivityPub federation, built as a Bun monorepo. The app is Bloom (`packages/frontend`), live on mention.org since 2026-12-11; the Expo app it replaced is in `main`'s history before #2636.

## Commands

Run from the repo root with Bun (the version pinned in `packageManager`).

| Command             | Does                                                                    |
| ------------------- | ----------------------------------------------------------------------- |
| `bun run lint`      | Read-only style and lint checks.                                        |
| `bun run format`    | Writes formatting.                                                      |
| `bun run typecheck` | Type checks.                                                            |
| `bun run test`      | Tests.                                                                  |
| `bun run check`     | What CI runs: lint, typecheck and test together, never modifying files. |

```bash
bun install                 # postinstall builds shared-types and the publishing SDK
bun run dev                 # all workspaces; dev:backend / dev:mcp for one
bun run build               # shared-types + backend + mcp
```

Setup and local services: [README](./README.md) and [docs/development.md](./docs/development.md).

## Map

- `packages/frontend`: the app, in Bloom's own language (`bloom.json`, `app/`, `components/`). See `packages/frontend/AGENTS.md`.
- `packages/backend`: Express 5, PostgreSQL/Drizzle, Redis. See `packages/backend/AGENTS.md`.
- `packages/shared-types`, `packages/contracts`, `packages/sdk`: shared types and clients, consumed through their built `dist`.
- `packages/mcp`: remote MCP server for Claude and ChatGPT.
- Architecture, API, federation, feed ranking, moderation, deployment: [docs/index.mdx](./docs/index.mdx).

## Conventions

- Run backend and MCP code on Bun. Why: dependencies and typings differ per runtime ([development](./docs/development.md)).
- Bump shared SDK versions only in `workspaces.catalog` in the root `package.json`, then `bun install`. Why: `bun add` leaves the old version in place ([development](./docs/development.md)).
- Do not regenerate `bun.lock` from scratch; use `.github/scripts/verify-lockfile.sh origin/main`. Why: it prints the minimal correct delta.
- Compose UI from Bloom and put shared behaviour in Bloom or the Oxy packages, not in app-local copies ([Bloom app conventions](https://github.com/OxyHQ/Bloom/blob/main/docs/app-conventions.mdx)).
- Screens declare content and Bloom lays it out: `VStack`/`HStack(spacing:)` and padding only. No `.margin`, `.offset`, `.position`, `.zIndex`, empty spacer boxes or room for chrome in app code; a missing layout goes into Bloom.
- A ported screen is done only when it matches the original on `main` side by side on the phone and on desktop (screenshots and element geometry), not when it compiles. Port from the original's code, never from screenshots.
- Biome formats and lints; its rules and the ESLint that remains are in [lint-and-format](https://github.com/OxyHQ/oxy/blob/main/docs/engineering/lint-and-format.md). Run `bun run lint:fix` instead of hand-formatting.
- Build and runtime traps shared by every Oxy app: [build-and-runtime-traps](https://github.com/OxyHQ/oxy/blob/main/docs/engineering/build-and-runtime-traps.md). Write new gates per [gate-writing](https://github.com/OxyHQ/oxy/blob/main/docs/engineering/gate-writing.md).
- Mention-specific rules: [federation-behaviors](./docs/federation-behaviors.md).

## Boundaries

- Never `git stash` in this repo. Many worktrees share one stash stack and a pop applies another session's work.
- The shared checkouts (`~/Developer/OxyHQ/{Bloom,Mention,oxy,Allo}` on `main`; Gemies, Peable and FAIRWallet on `bloom`), and `Mention/.worktrees/bloom-migration-next-line`, the tree the 4350 dev server serves are read-only mirrors of origin: nobody edits, commits, stashes or syncs there; all work happens in a worktree and lands through the merge queue. One LaunchAgent, Bloom's `scripts/update-mirrors.sh` (installed once with `bash ~/Developer/OxyHQ/Bloom/scripts/install-mirror-updater.sh`), fetches and fast-forwards them every minute; a mirror with local changes, on another branch or not fast-forwardable is left untouched and named in `~/Developer/OxyHQ/MIRRORS-STUCK.txt` (move that work to a worktree). Why: agents who edited or synced the shared trees by hand left stale copies that silently undid published fixes.
- No archives: never save a branch or a worktree as a bundle, patch or copy. An unmerged branch is either still useful (it gets a pull request) or superseded or abandoned (it is deleted). Why: archives piled up as unread copies (25 GB) nobody restored.
- Never publish to npm from a laptop. Merging a version bump to `main` publishes it through `release-packages.yml` once CI passed ([npm releases](https://github.com/OxyHQ/oxy/blob/main/docs/npm-releases.md)).
- First-party never asks people for permissions: this service acts for a person with `actingFor` on what oxy's first-party registry declares (oxy ADR 0066); permissions, scopes and consent are only for third parties.
- Never add an inter-product call that uses app scopes, consent, an API-key fallback, a forwarded session or a task. External OAuth/MCP credentials stay bounded. Read [first-party-platform](./docs/first-party-platform.md) first; domain roles, account isolation and billing remain.
- Ask first before changing a gate (`validate:*`, CI workflows), a Drizzle migration, or the `docker-compose` services.

## Testing

- Run the suite of the package you changed (`bun run test:backend`, `test:mcp`, `test:shared-types`; `bun run typecheck:frontend` and `test:frontend` for the app, which run `bloom check` and `bloom test` through `scripts/check-bloom-against-origin.sh --working-tree`); run backend tests from `packages/backend`, not the root. `typecheck` and `test` include the app's, so they need the network and the frontend toolchain, and fail naming what is missing.
- Before pushing a change to `packages/frontend`, run `scripts/check-bloom-against-origin.sh`. The hook runs it against committed files, a frozen Bun install in `packages/frontend/toolchain` and oxy, Gemies, Allo and Clarity at the commits `packages/frontend/pins/<Repo>.pin` names. CI, the web deploy and the Android release build with the same pins, never a branch head; a pin moves only through a pull request (oxy's shared dep-pin workflow, or by hand), whose CI runs first.
- Web, Android, TV, CI and the hook use the same published `@oxy.so/bloom-language-compiler` release, including its UI and runtimes. The Bloom release update workflow proposes an exact version and a new lockfile. Changes to existing app behavior need review before merging. A Bloom source change reaches Mention after publication and adoption of the package. See [development](./docs/development.md).
- When the push reaches the Android app, the hook adds `--android` (`bloom build android --check-only`). Every repo's Android compile on this machine (this one, Gemies' and Bloom's `compile-apps.sh`) takes one lock, `.android-build/android-check.lock` (pid inside, a dead holder reaped), and builds in a kept tree (`.android-build/android-check/Mention`) on one warm Gradle daemon with a fixed Gradle heap (`ANDROID_CHECK_GRADLE_HEAP` 4g) and the Kotlin daemon's arguments from the generated project (heap and 8 MB stack, one source); a queued push waits, and after `ANDROID_CHECK_LOCK_WAIT` minutes (45) it fails saying who holds the lock. Never skip it with `--no-verify` or kill another agent's daemon. Why: concurrent compiles in one shared Kotlin daemon died with `GC overhead limit exceeded` and blocked every push for an hour.
- The mirror updater runs Bloom's `scripts/rebuild-shared-binary.sh` for the shared servers on 4350 (Mention) and 4317 (Gemies). It checks the shared build, prepares each app's frozen toolchain before stopping any server and writes the active version and command beside each server's log. Mention uses its installed package and `--release` on 4350. Never start those servers by hand.
- Done means `bun run check` passes and the tests for the changed behaviour exist.
- CI runs only on PRs based on `main`; test a stack locally before retargeting.

## Pull requests

- Branch from `origin/main`; use a worktree rather than switching a shared checkout.
- `main` takes changes only through the merge queue: `bun run ship` (oxy-queue from @oxy.so/doctor: push a branch, open the PR, enqueue it once its required checks pass; `--wait` waits for the merge), or a bare `gh pr merge <n> --squash`; never pass `--delete-branch` (it closes the PR unmerged). Never push to `main`.

## Secrets

Secrets come from the environment and the deploy workflows; never print or commit `.env` files or `*_DATABASE_URL` values.

A secret lives only in the environment, SSM or GitHub secrets: never in a file, script, doc, test or example (a test that needs a key-shaped value builds it at runtime). `scripts/check-secret-scan.mjs` refuses one on push and in CI, and GitHub push protection on the server; never bypass either. If one leaks, rotate it first, then clean up.

## Links

Org standards: <https://github.com/OxyHQ/engineering/blob/main/AGENTS.md>. Agent team: [agent-team-workflow](https://github.com/OxyHQ/oxy/blob/main/docs/engineering/agent-team-workflow.md).

## The owner's Mac

- Never install or start emulators, AVDs, Android system images or iOS Simulator runtimes, nor downloaded automation browsers (Playwright, Puppeteer, chrome-headless-shell), nor SDKs, toolchains, caches or global tools a task does not need and the owner has not approved. CI is where emulators, simulators and automated browsers run.
- To try an app on a device use the owner's Pixel 10 Pro over wireless adb (`adb devices`; if it is not listed, ask the owner to connect it, never fall back to an emulator). Test the web in the Pixel's Chrome over the same adb (remote debugging) or ask the owner to look. With no device, say what could not be verified.
- What a task creates (worktrees, dev servers, build dirs, scratch copies, logs) is named, removed when the task ends and reported.

Owner: Oxy platform team. Last reviewed 2026-11-14.
