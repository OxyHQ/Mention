<p align="center">
  <b><a href="https://mention.org">Mention</a> is a social network on the web and Android, connected to the Fediverse and Bluesky.</b><br>
  One account and one feed, reaching Mastodon and the wider Fediverse.
</p>

Mention's source code is publicly available under [Breathe 1.0](./LICENSE),
Oxy's own source-available license. See [License](#license) for usage terms.

<p align="center">
  <a href="https://mention.org"><img alt="mention.org" src="https://img.shields.io/badge/mention.org-440151?style=flat-square"></a>
  <a href="https://play.google.com/store/apps/details?id=org.mention.app"><img alt="Get it on Google Play" src="https://img.shields.io/badge/Get_it_on_Google_Play-34A853?style=flat-square&logo=google-play&logoColor=white"></a>
  <a href="./LICENSE"><img alt="License Breathe 1.0" src="https://img.shields.io/badge/license-Breathe%201.0-informational?style=flat-square"></a>
  <img alt="TypeScript 6" src="https://img.shields.io/badge/TypeScript-6-3178C6?style=flat-square&logo=typescript&logoColor=white">
  <img alt="Bun 1.4.5" src="https://img.shields.io/badge/Bun-1.4.5-000000?style=flat-square&logo=bun&logoColor=white">
</p>

---

<table>
<tr>
<td valign="top" width="50%">

### What is in this repository

One Bun workspace holding the whole product: a client written in Bloom's own language that compiles to the web and Android from a single codebase, an Express API that also serves the web shell and the federation endpoints, the shared type contracts both sides compile against, and a remote MCP server so an AI assistant can read and post with your permission.

Mention owns posts, feeds, engagement, notifications, its own mutes and its federation state. It does not own you.

</td>
<td valign="top" width="50%">

### How it fits the Oxy platform

Identity, sessions and the social graph come from [**oxy**](https://github.com/OxyHQ/oxy), the platform every Oxy app stands on. The client reads one `OxyAccount` from oxy's Bloom packages, the backend verifies requests with `@oxy.so/core/server`, and neither side hand rolls a token parser.

The interface is built with [**Bloom**](https://github.com/OxyHQ/Bloom).

</td>
</tr>
</table>

## Workspaces

| Package                 | Path                                               | What it holds                                                                                                                   |
| ----------------------- | -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `@mention/frontend`     | [`packages/frontend`](./packages/frontend)         | The app in Bloom's own language (`bloom.json`, `app/`, `components/`), compiled to the web and Android                          |
| `@mention/backend`      | [`packages/backend`](./packages/backend)           | Express 5 API over PostgreSQL (Drizzle ORM) and Valkey, Socket.IO, background workers, ActivityPub federation and the web shell |
| `@mention/shared-types` | [`packages/shared-types`](./packages/shared-types) | The request and response contracts that both sides compile against                                                              |
| `@mention/mcp`          | [`packages/mcp`](./packages/mcp)                   | Model Context Protocol server, remote over HTTP and local over stdio                                                            |

## Quick start

You need [Bun](https://bun.sh) 1.4.5, Node.js 24.21.0 for the test runners, and Docker with Compose for the local data plane. The [frontend](./packages/frontend) installs its published Bloom compiler and UI with Bun.

```bash
bun install --frozen-lockfile
bun run doctor
```

`doctor` checks the runtime, the workspace links and the pinned Bloom and shared types versions. It is worth running before you believe any other failure.

```bash
bun run dev              # every workspace
bun run dev:backend      # API in watch mode
bun run dev:mcp          # MCP over stdio
bun run dev:mcp:http     # MCP over streamable HTTP, as production runs it
```

Run the app from the frontend workspace:

```bash
cd packages/frontend
bun install --cwd toolchain --frozen-lockfile --ignore-scripts
bun run bloom dev web
```

<details>
<summary><b>Local data plane</b></summary>

<br>

The Compose stack is PostGIS-flavoured PostgreSQL, Valkey, and a one shot migration container. The backend starts only once Postgres and Valkey are healthy and migrations have finished:

```bash
docker compose up --build backend
```

Postgres and Valkey bind to loopback ports `5434` and `6379`, and their data lives in the named `postgres_data` and `valkey_data` volumes. Port `5434` rather than `5433` on purpose: `docker-compose.postgres.yml` binds `5433` for the database that sits beside the test suite, and both stacks are routinely up at once.

For watch mode, start the dependencies only and run the backend on the host:

```bash
docker compose up -d postgres valkey
bun run dev:backend
```

Outside production the backend runs its own migrations before it reports ready.

</details>

<details>
<summary><b>Checks, builds and tests</b></summary>

<br>

```bash
bun run lint             # Biome (format + lint), read-only
bun run format           # format with Biome
bun run lint:fix         # apply Biome's safe fixes and formatting
bun run typecheck        # tsc in shared-types, backend, MCP; the app's `bloom check` against its locked Bloom release
bun run test             # shared-types, backend, MCP suites; the app's `bloom test` against its locked Bloom release
bun run check            # what CI runs: doctor, lint, validators, build, typecheck, test
bun run build            # shared-types, backend, MCP
```

Two things save time here. Rebuild `shared-types` before you trust a red type check, because every other package compiles against its built output and reports newly landed symbols as missing. And run backend tests from their own package root, `cd packages/backend && bun run test`, so stale compiled copies cannot be picked up.

</details>

## What the platform does

<table>
<tr>
<td valign="top" width="50%">

**Federation**

External networks are a pluggable connector module rather than a hardcoded assumption. ActivityPub reaches Mastodon and the wider Fediverse. AT Protocol is read and discovery only, for resolving handles and mirroring profiles and posts. The core never knows a network exists.

</td>
<td valign="top" width="50%">

**Feeds and social surfaces**

Following and For You feeds, custom feeds, lanes, channels, lists, starter packs, hashtags, topics, trending, polls, articles and collaborative posts. Ranking, classification and read surface safety gating live in the backend rather than in the client.

**Moderation and AI access**

Reports go to [**CrowdSource**](https://github.com/OxyHQ/CrowdSource), which draws an independent jury, publishes a versioned decision and returns it by webhook. Mention decides what to enforce and nothing else. The MCP server lets Claude and other assistants act as you, with OAuth and per account linking.

</td>
</tr>
</table>

## Documentation

| Document                                                       | Covers                                                                                     |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| [Overview](./docs/index.mdx)                                   | Entry point, workspace responsibilities, data ownership                                    |
| [Architecture](./docs/architecture.mdx)                        | How the pieces fit together                                                                |
| [API](./docs/api.mdx)                                          | The HTTP surface                                                                           |
| [Fediverse](./docs/fediverse.mdx)                              | ActivityPub integration and discovery                                                      |
| [Federation behaviors](./docs/federation-behaviors.md)         | Reposted-post shapes, bridge identity, thread federation, blocklist/purge, HLS media proxy |
| [Channels and lanes](./docs/channels-and-lanes.md)             | Channel-as-account design, disclosure, correction trail, lane curation                     |
| [Moderation (CrowdSource)](./docs/moderation-crowdsource.md)   | Report intake, enforcement modes, the subject-provider seam, known gaps                    |
| [Feed ranking](./docs/feed-ranking.md)                         | Content classification, safety gating, ranking signals, interstitials                      |
| [Product positioning](./docs/PRODUCT_POSITIONING.md)           | What Mention is (and is not) as a product category                                         |
| [Performance budgets](./docs/PERFORMANCE_BUDGETS.md)           | What is measured today, what is instrumented but unheld, what is missing                   |
| [Compose intent URLs](./docs/compose-intent.mdx)               | Linking into the composer from outside the app                                             |
| [User mentions](./docs/mentions.md)                            | How handles resolve, local and federated                                                   |
| [MCP server](./packages/mcp/README.md)                         | Connecting Claude through central Oxy OAuth, account binding, and the tool list            |
| [Compatibility retirement](./docs/COMPATIBILITY_RETIREMENT.md) | What we removed and why                                                                    |

Instructions for AI coding agents live in [`AGENTS.md`](./AGENTS.md). The parent files it references apply as well.

## Contributing

Issues and pull requests are welcome. Please run `bun run check` and `bun run test` before opening one. Org wide [contributing notes](https://github.com/OxyHQ/.github/blob/main/CONTRIBUTING.md), the [security policy](https://github.com/OxyHQ/.github/blob/main/SECURITY.md) and the [code of conduct](https://github.com/OxyHQ/.github/blob/main/CODE_OF_CONDUCT.md) live in the organisation profile.

## License

[The Breathe License 1.0](./LICENSE). Free to breathe, paid to bottle.

Free to run, read, modify, fork, and share, for any purpose that is not
commercial. Two conditions on everyone: publish the source of what you deploy,
and credit Oxy in one reachable place. Neither can be bought out of.

**Commercial use requires a paid license.** The trigger is revenue, including
internal use inside a business that earns it. See the
[Commercial Terms](https://github.com/OxyHQ/.github/blob/main/LICENSE-COMMERCIAL.md).
Paying buys the right to use it commercially; it does not let you keep your
changes private and it does not remove attribution.

Cooperatives, nonprofits, educational institutions, and public bodies pay
nothing. They publish source and attribute like everyone else. See the
[Exemption Policy](https://github.com/OxyHQ/.github/blob/main/licensing/EXEMPTIONS.md).

The Breathe License is **source available, not open source**. It is not OSI
approved, because charging for commercial use is discrimination against a
field of endeavour under clause 6 of the Open Source Definition. Oxy's SDKs
and client libraries (`@oxy.so/core`, `@oxy.so/services`, Bloom) are
Apache-2.0, so building against Oxy carries none of this.

### Local payment preview

Mention Plus is the first integration of Peable's reusable payment window. The
local preview includes buyer payment methods and installment plans, alongside
separate merchant preferences for eligible plans, order limits and markets.
Merchant preferences narrow provider capabilities; they cannot set financing
rates or approve a buyer. All preview settings and outcomes remain local, with
no charges or access grants. See [payment implementation and remaining production
work](docs/mention-plus-payments.md).
