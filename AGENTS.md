# Mention

Mention is a social app with ActivityPub federation. One Expo Router and React Native client in `packages/frontend` serves iOS, Android and web. Use the published Bloom React components, Oxy Services and the existing API contracts.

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

- `packages/frontend` contains Expo routes, React components and the Metro config. See [the frontend rules](./packages/frontend/AGENTS.md).
- `packages/backend`: Express 5, PostgreSQL/Drizzle, Redis. See `packages/backend/AGENTS.md`.
- `packages/shared-types`, `packages/contracts`, `packages/sdk`: shared types and clients, consumed through their built `dist`.
- `packages/mcp`: remote MCP server for Claude and ChatGPT.
- Architecture, API, federation, feed ranking, moderation, deployment: [docs/index.mdx](./docs/index.mdx).

## Conventions

- Run backend and MCP code on Bun. Why: dependencies and typings differ per runtime ([development](./docs/development.md)).
- Bump shared SDK versions only in `workspaces.catalog` in the root `package.json`, then `bun install`. Why: `bun add` leaves the old version in place ([development](./docs/development.md)).
- Do not regenerate `bun.lock` from scratch; use `.github/scripts/verify-lockfile.sh origin/main`. Why: it prints the minimal correct delta.
- Use the published `@oxy.so/bloom` components, NativeWind semantic tokens and the app preset. Put reusable layout, gestures, accessibility and motion in Bloom. Keep routes, data binding and product decisions in Mention.
- Compare changed UI on a real phone and the web. Exercise narrow and wide layouts, reduced motion, the signed-out state and navigation both ways. See [client checks](./docs/development.md#running-the-expo-client).
- Biome formats and lints; its rules and the ESLint that remains are in [lint-and-format](https://github.com/OxyHQ/oxy/blob/main/docs/engineering/lint-and-format.md). Run `bun run lint:fix` instead of hand-formatting.
- Build and runtime traps shared by every Oxy app: [build-and-runtime-traps](https://github.com/OxyHQ/oxy/blob/main/docs/engineering/build-and-runtime-traps.md). Write new gates per [gate-writing](https://github.com/OxyHQ/oxy/blob/main/docs/engineering/gate-writing.md).
- Mention-specific rules: [federation-behaviors](./docs/federation-behaviors.md).

## Boundaries

- Never `git stash` in this repo. Many worktrees share one stash stack and a pop applies another session's work.
- Treat shared mirrors under `~/Developer/OxyHQ` and another session's worktrees or listeners as read-only. Use a task worktree from `origin/main`, identify what a live server serves before editing it and land changes through the merge queue.
- No archives: never save a branch or a worktree as a bundle, patch or copy. An unmerged branch is either still useful (it gets a pull request) or superseded or abandoned (it is deleted). Why: archives piled up as unread copies (25 GB) nobody restored.
- Never publish to npm from a laptop. Merging a version bump to `main` publishes it through `release-packages.yml` once CI passed ([npm releases](https://github.com/OxyHQ/oxy/blob/main/docs/npm-releases.md)).
- First-party never asks people for permissions: this service acts for a person with `actingFor` on what oxy's first-party registry declares (oxy ADR 0066); permissions, scopes and consent are only for third parties.
- Never add an inter-product call that uses app scopes, consent, an API-key fallback, a forwarded session or a task. External OAuth/MCP credentials stay bounded. Read [first-party-platform](./docs/first-party-platform.md) first; domain roles, account isolation and billing remain.
- Ask first before changing a gate (`validate:*`, CI workflows), a Drizzle migration, or the `docker-compose` services.

## Testing

- Run the affected package's tests. Run backend tests inside `packages/backend`. For the client run `bun run typecheck:frontend`, `bun run lint:frontend` and `bun run test:frontend`. Check the web export when changing routes or dependencies.
- Keep the root lockfile, the workspace catalog and overrides in sync. Standard builds resolve packages through the frozen lockfile. Local source aliases are opt-in for a loopback Metro session only.
- Use the repository pre-push hook and CI. Web ships after a green main build. A production Android release requires a separate manual workflow on main. Never publish a debug client or infer a store release request from a web deploy.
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
