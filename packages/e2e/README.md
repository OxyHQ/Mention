# Mention browser tests

Run `bun run test:e2e` from the root against a local test deployment. The tests use the root Playwright install, so the application and server workspaces keep the same dependency layout. The web release also runs the smoke and bundle checks in `deploy/web`.

## Why a browser at all

The existing `smoke-frontend.sh` proves the deployment answers, serves a hashed
Expo asset and sets the right cache headers. Every boot-time failure this repo
has actually shipped passes all of that:

- a `useTheme()` call outside `<BloomThemeProvider>` throws at mount,
- a boot-mounted component calling `useTranslation()` suspends before i18n
  initialises, so the root render never commits and the page stays white with no
  console output at all,
- a stale route chunk after a deploy makes the host answer `index.html` for a
  missing `*.js`, and the app silently reloads itself.

`AGENTS.md` states in several places that these are visible only in a real,
foregrounded browser and that jest and tsc do not catch them. This package is
that statement, automated.

## Why it browses at `https://mention.org` and not at the preview URL

Because at the preview URL there is nothing to assert. The production web build
uses `https://api.mention.org` as its API and `https://mention.org` as its web
origin (`deploy-frontends.yml`, docs/mention-org-domain-move.md), and that API
answers with an `access-control-allow-origin` from a fixed allowlist of the
production web origins (`packages/backend/src/utils/allowedOrigins.ts`). A
browser parked on `*.pages.dev` therefore has every API response blocked by
CORS and boots into a permanently empty shell.

The gate's origins must be the ones the build was made for: `MENTION_E2E_APP_ORIGIN`
equals its `EXPO_PUBLIC_WEB_BASE_URL` (share links, canonicals and OG URLs are
asserted against it) and `MENTION_E2E_API_ORIGIN` its `EXPO_PUBLIC_API_URL`
(synthetic fixtures route it). A build for mention.org gated on mention.earth
routes its fixtures on a host the build never calls, and fails. The canonical
ActivityPub actors stay on `https://api.mention.earth` (the fediverse identity
does not move), so that has its own variable.

Widening the production allowlist to admit preview origins would be a
credentialed-CORS loosening of production, which `AGENTS.md` § CORS explicitly
rules out. So instead the browser runs at the real origin and Playwright serves
every same-origin request from the candidate deployment (`fixtures.ts`). The
document URL, CORS contract, CSP and per-origin storage are production's; the
HTML and every Expo chunk are the candidate's. The default `test` fixture leaves
API and media requests live. Tests that explicitly own synthetic content instead
opt into `contractTest`; their scope is described below.

Synthetic UI cases import `contractTest as test` from `fixtures.ts`. It installs
`contractApi.ts`: an explicit read-only public-chrome fixture (health, empty
trends/recommendations/lanes, no pinned post/storefront), bounded empty reply
metadata, and local-only synthetic impression responses. Each test must still
supply its subject's feed/post/search data. Any unowned Mention HTTP method/path
is aborted and fails teardown; there is no catch-all empty success. Mention
WebSockets are quiet local connections and never connect to the real server.
The browser self-test verifies unknown routes/writes cannot fall through.

SEO handoff uses the same boundary with canonical author/post data; profile
chrome geometry uses a stable avatar and enough fixture rows to scroll. This
keeps rendering/head/geometry tests independent of content churn and stops them
spending the production anonymous budget. Live cold boot, media DTO geometry,
feed return, profile navigation, bridged identity flows and preflight retain real
API reads. Two workers bound bursts, not the sustained 600 requests/15-minute
budget: audit full-run traces for 429s when expanding the suite, including
background calls that an individual test does not assert.

`identity-alias-routing.spec.ts` explicitly substitutes one Oxy profile response
for a fresh synthetic handle. It verifies that the actual exported app accepts
Oxy-proven aliases, refuses transport/unproven routes, and publishes the canonical
profile title. It is a browser routing contract, not proof of live cold identity
discovery. Oxy's real-PostgreSQL API tests cover cold discovery; the existing
`bridge-transport-route.spec.ts` continues to exercise the live resolver.

`notifications-return.spec.ts` uses isolated session and API fixtures to provide
an inbox without creating public interactions. It exercises the actual exported
Notifications screen, rendered post, app/browser Back, selected filter and
reading position. It is
a navigation contract, not a test of production authentication or notification
delivery; every non-app request in that fixture is intercepted.

`commerce-shop.spec.ts` and `commerce-featured.spec.ts` use the explicit
`contractTest` boundary plus synthetic public profile/catalog responses. They
exercise the real profile router, single virtualized grid, server-filter requests,
independent shelf pagination, and refreshed seller withdrawal. The pending shelf
page is withdrawn before its transport timeout, so cancellation cannot pass just
because a request expired. These tests do not claim a live merchant selection or
Mercaria deployment; the backend and SDK suites verify that transport boundary.

This has one consequence worth stating plainly: the backend the gate exercises
is the live one, so a backend outage will also fail this gate.

That is what `preflight.ts` is for. It runs once before any flow and checks the
backend answers (a `429` counts as not answering — see below), that its
`access-control-allow-origin` still equals the origin the browser is parked on,
and that the candidate deployment is reachable. Any of those failing aborts the
run with `GATE COULD NOT EVALUATE THIS CANDIDATE` and names the dependency at
fault.

The rate-limit case is the one that actually happened rather than the one that
was imagined: running the suite repeatedly from a single address exhausted the
API's 600-requests-per-900-seconds budget, and the flows then failed as
`cold boot did not paint feed rows` — the API was perfectly healthy, it simply
would not serve that caller, so the browser booted into an empty feed. It looks
exactly like a broken candidate and is not one, which is why `429` is treated as
inconclusive and the message carries the `retry-after`. It still fails closed — with the API down there
is no way to tell a safe candidate from a broken one — but it does not let an
unrelated outage surface as "cold boot did not paint feed rows" and send someone
looking through their own diff. A gate that misassigns blame gets switched off
by the first person it blocks.

The candidate origin needs the same treatment for the same reason. A Pages
deployment is minutes old when the gate reaches it, and Cloudflare intermittently
resets connections on one — run `30563300446` failed two flows and blocked a
promotion on four `route.fetch: read ECONNRESET`, every one of them against
`*.pages.dev` and none against the API, with successful fetches interleaved in
the same seconds. Playwright's own `retries` does not cover this: re-running a
whole flow re-rolls the dice on every asset it loads, which is why both retries
failed too. So `fixtures.ts` retries the connection rather than the flow
(`transientNetwork.ts`).

That retry is narrow on purpose, and the reasoning is worth keeping straight
because widening it would quietly disarm the gate. Only transport faults are
retried — the connection dying, never the origin answering badly. Every failure
this suite exists to catch (a missing chunk, a broken build, a bad deploy)
arrives as a perfectly well-formed HTTP response carrying a 404, a 500 or the
wrong bytes, and is therefore untouched. A candidate that is genuinely
unreachable still fails, with the same error it reported before the retry
existed. `tests/candidate-transport.spec.ts` is what holds that line: it drives a
real TCP reset through a real `route.fetch` and asserts both halves — that a
reset is survived, and that an exhausted budget still fails.

## Running it locally

```bash
# Against any deployment that is not the live origin.
MENTION_E2E_CANDIDATE_ORIGIN=https://<deployment>.mention-frontend.pages.dev \
  bun run test:e2e

# Or against a local export configured for the same API as the release gate.
# Expo also reads .env.local: verify its EXPO_PUBLIC_* values before building.
NODE_ENV=production EXPO_PUBLIC_ENV=production \
  EXPO_PUBLIC_API_URL=https://api.mention.org \
  EXPO_PUBLIC_WEB_BASE_URL=https://mention.org \
  EXPO_PUBLIC_MENTION_PLUS_PRODUCT_ID=mention \
  EXPO_PUBLIC_MENTION_PLUS_CAPABILITY_KEY=plus \
  EXPO_PUBLIC_MENTION_PLUS_OFFER_ID=mention_plus_monthly \
  EXPO_PUBLIC_MENTION_PLUS_OFFER_VERSION=1 \
  EXPO_PUBLIC_FEDERATION_DOMAIN=mention.org bun run build:frontend
bunx serve packages/frontend/dist
MENTION_E2E_CANDIDATE_ORIGIN=http://127.0.0.1:3000 bun run test:e2e
```

First run needs the browser: `bun run install:e2e`.

| Variable                       | Default                   | Meaning                                                            |
| ------------------------------ | ------------------------- | ------------------------------------------------------------------ |
| `MENTION_E2E_CANDIDATE_ORIGIN` | _required_                | Deployment holding the build under test                            |
| `MENTION_E2E_APP_ORIGIN`       | `https://mention.org`     | Origin the browser runs at; the build's `EXPO_PUBLIC_WEB_BASE_URL` |
| `MENTION_E2E_API_ORIGIN`       | `https://api.mention.org` | The build's `EXPO_PUBLIC_API_URL`                                  |
| `MENTION_E2E_ACTOR_ORIGIN`     | `MENTION_E2E_APP_ORIGIN`  | Expected ActivityPub profile redirect origin                       |
| `MENTION_E2E_PROFILE_HANDLE`   | `nate`                    | A local handle that exists in production                           |

The four Plus values above match the synthetic catalogue in
`plus-canonical-checkout.spec.ts`. Use them in the local test export only.
The test intercepts the offer, access and checkout requests. It checks the
address form with automatic tax enabled and stops before payment confirmation.

There is no default for the candidate origin, and it may not equal the app
origin. Both rules exist so the suite cannot silently degrade into a test of
whatever is already live.

## Coverage, and what is deliberately not here

| #   | Flow                                                                                                                             | What it catches                                                                                                                                                                |
| --- | -------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1   | Cold boot of `/`                                                                                                                 | Provider-ordering crash; suspense deadlock that never commits the root                                                                                                         |
| 2   | `/` → `/explore` → `/p/<id>` → back                                                                                              | expo-router async route chunks; the silent `chunkReload.web.ts` recovery reload                                                                                                |
| 3   | `/@<handle>` as a page, and as ActivityPub                                                                                       | `webShell.routes.ts` content negotiation — breaks fediverse discovery while the profile still looks healthy                                                                    |
| 4   | Search suggestions survive typing and blur; submit carries the full query                                                        | The suggestion surface vanishing on the first keystroke or on blur; the stale-closure submit that drops the final character                                                    |
| 5   | An image post whose dimensions the feed KNEW settles on ONE layout                                                               | The 280x180 fallback box jumping to the real aspect ratio, i.e. media geometry being dropped from the DTO                                                                      |
| 6   | `/@<handle>` is the Posts tab, on a cold load and after a client-side push from another profile; the strip survives a tab switch | The profile tab strip being unmounted by the navigation it performs (597ms with no strip); a pushed profile resolving to `/about` because its tab routes sat in a nested group |

### Reading a red run of flow 5

The two ways it fails mean opposite things, and the failure text distinguishes
them, so read the message before reaching for a diff:

- **`no feed media carried width/height ... 0 item(s) with geometry and N
  without`** — a deploy or data-coverage state, not a regression in the build
  being gated. Either the DTO has stopped sending dimensions (which is the
  original bug returning), or the feed simply served no enriched media on that
  run. The ForYou feed rotates, so the second is possible on any given run.
- **A populated list of `id: 280x180 -> WxH`** — a real regression. The feed
  said it knew those dimensions and the client still painted a fallback first.

Two further flows are planned and are not implemented. They split by what each
one needs, and the split is the reason they are not the same size of job:

- **The Starter Packs search tab and its paging.** Switching to the tab
  and asserting the card count grows past the first page is the pin worth having,
  because paging past the first window used to be structurally impossible. It is
  deferred rather than blocked, and the mechanics are settled — from the author
  of the surface, so it does not need rediscovering:
  - Use `search=art`. It returns 79 packs across 4 pages, with zero overlap
    between pages one and two. `mention` returns nothing and `?search=` fills
    exactly one page, so either would make the test unable to fail. This is the
    detail that had me wrongly call the flow data-blocked.
  - The tab pages by page NUMBER, and `hasMore` is computed client-side as
    `page < totalPages`, driven by FlashList's `onEndReached` at `threshold:
    0.5`. The deterministic trigger is therefore scrolling until the last
    rendered card is reached — not a fixed pixel offset.
  - Assert the card COUNT grew, never that a particular pack appeared: ranking
    is `useCount desc` and can reorder between page fetches.

  What it still needs is a careful pass of its own, because scrolling a
  virtualised list is where flake lives, and this suite would rather be small
  than occasionally wrong.

- **Login → compose → assert → delete.** Needs a real test account.
  Whatever secret carries those credentials, the spec must `test.skip` when it
  is absent, so forks and PRs from forks stay green.

Chromium only, on purpose: WebKit doubles both the browser download and the wall
clock of a step sitting directly in front of a production promotion. Add it when
the gate has earned the budget.

It also runs BEFORE a merge: CI's `e2e` job (required through `CI complete`,
on merge-queue entries; not on pull requests, to spare the org's shared
Actions jobs) builds the same production export,
serves it with `wrangler pages dev` — the Pages runtime, so `_redirects` and
`_headers` apply exactly as they do on the preview — and points
`MENTION_E2E_CANDIDATE_ORIGIN` at it. Only the candidate's host differs from
the deploy. It ran only in the deploy before, so a pull request that broke it
merged green and then blocked every web release until someone fixed it.

### Cold external identity acceptance

`identity-cold-live.spec.ts` is opt-in and skipped in the normal gate. Run it only after deployment, with the candidate origin equal to the app origin; preflight rejects static previews because they bypass the server-rendered profile boundary. Transport checks require the initial HTTP 404 and HTML without profile metadata before checking the hydrated page. It uses real
APIs and browser search discovery. The separate `identity-alias-routing.spec.ts`
uses mocked profile data and proves routing only.

Before any candidate lookup, run `inspect_cache` on protected deployed main in
both repositories for each candidate source. Oxy's
`reconcile-external-identities.yml` takes `mode=inspect_cache`, `dry_run=true`,
`expected_source_sha`, `actor_uri`, `canonical_acct`, and `transport_acct`.
Mention's `run-source-identity-reconciliation.yml` takes
`operation=inspect_cache`, `dry_run=true`, `expected_image_digest`, and those same
three source identifiers. Download successful runs' artifacts. No candidate
profile resolve, federation resolve, or search may precede these inspections.

Create a local JSON manifest; paths are relative to it:

```json
{
  "oxySha": "<40-character deployed source SHA>",
  "oxyDigest": "sha256:<64-character deployed digest>",
  "mentionSha": "<40-character deployed source SHA>",
  "mentionDigest": "sha256:<64-character deployed digest>",
  "sources": [
    {
      "actorUri": "https://bridge.example/users/alice",
      "canonicalAcct": "alice@instagram.com",
      "transportAcct": "alice@bridge.example",
      "oxyRunReport": "pre/oxy/run.json",
      "oxySummaryReport": "pre/oxy/summary.json",
      "mentionReport": "pre/mention/reconciliation-report.json"
    }
  ],
  "expectedBioText": "A distinctive source biography sentence",
  "expectedMentionLabel": "@friend@instagram.com",
  "expectedMentionHandle": "friend@instagram.com",
  "forbiddenBioText": ["Exact reviewed bridge boilerplate"]
}
```

Supply two distinct sources to prove Instagram/Threads convergence, or one for
independent bridge/biography acceptance. Each needs reports from both databases.
Expected text and mention must occur in the independently reviewed source
biography, within its initial 200-character collapsed view. Reports must be under
30 minutes old, match identifiers/source/image, and show all history counts zero.

```bash
# Offline validation; no external requests.
node --test packages/e2e/coldIdentityEvidence.test.mjs

# Only after both successful absence artifacts have been reviewed.
MENTION_E2E_COLD_IDENTITY=1 \
MENTION_E2E_COLD_EVIDENCE=/absolute/path/evidence.json \
MENTION_E2E_CANDIDATE_ORIGIN=https://mention.org \
bun x playwright test --config packages/e2e/playwright.identity-cold.config.ts
```

This config validates evidence before navigation, replaces the normal feed
preflight, uses one worker, and disables retries. The candidate fixture replaces
application assets at the production origin; Oxy and Mention API responses stay
real. Optionally set `MENTION_E2E_CHROMIUM_EXECUTABLE` for installed Chromium.

The browser searches transport accounts from new documents, checks the canonical
first response and internal source URI, opens profiles with the same Oxy ID and
biography, follows the canonical biography mention, rejects public transport
routes, clears storage, and repeats discovery. Keep
`test-results/identity-cold-live/` (trace, screenshots, manifest and discovery JSON)
beside the original workflow artifacts. A manifest alone is not an inspection.

After the first discovery, rerun exact read-only inspections under `post/`.
Oxy user/registry counts and Mention actor counts must be positive. Source-post
counts may remain zero because profile discovery does not import posts. Repeat
inspection after another browser search and compare these positive counts to
prove row-count idempotence; browser ID equality alone does not prove this.
A failed cold attempt consumes that candidate's zero state: retain the evidence,
fix the cause, and inspect a new candidate instead of retrying it as cold.

## Cross-product Experience smoke

`bun x playwright test -c playwright.experience.config.ts` runs the real Mention
and Clarity web apps against deterministic HTTP fixtures. Build both products
for production and serve their SPA outputs first; set
`MENTION_EXPERIENCE_ORIGIN` (default `http://localhost:8107`) and
`CLARITY_EXPERIENCE_ORIGIN` (default `http://localhost:8108`) to those previews.
This suite is separate from the live release gate: it proves owner interactions,
shared role IDs, canonical employer selection, logo resolution, responsive
layout and refresh behavior without making writes to production accounts.
Backend authorization/ownership and PostgreSQL atomic erasure have separate tests.

The logo fixture is Oxy's public directory avatar, asset
`69b85ff8a08af16d4b87155e`, fetched through `cloud.oxy.so` on 2026-10-15. The
fixture supplies its bare ID and checks the image loaded through the application's
normal Oxy/Bloom image resolver, rather than supplying a pre-resolved URL.

## API budget audit — 2026-10-28

The commerce merge queue failed the SEO homepage author assertion on both
attempts because `/feed/mtn`, trending, recommendations and the API health check
returned 429. Response headers identified the global anonymous policy as
`600;w=900`, remaining `0`, with `Retry-After` 667 seconds (629 on retry).
The failing page made ten Mention requests; this was accumulated suite traffic,
not a single-page request storm. Across the exploratory full run there were
86 health, 79 trending and 71 recommendation requests—approximately one of each
per applicable page mount.

An initial change isolated only SEO data. Its full run passed, but auditing all
browser traces still found 34 background 429s, including the separate anonymous
feed `50;w=60` budget. Passing assertions alone therefore did not establish that
the suite had stopped overloading the backend. Explicit synthetic fixture
ownership and stable profile geometry data produced the following comparison:

| Recorded metric                                | SEO-only exploratory run | Complete opt-in boundary |
| ---------------------------------------------- | -----------------------: | -----------------------: |
| Browser tests passed / existing opt-in skip    |                   91 / 1 |                   92 / 1 |
| Mention records including fixtures             |                      826 |                      758 |
| Live HTTP response records                     |                      414 |                      260 |
| Live Mention WebSocket handshakes              |                       71 |                       42 |
| Live HTTP 429 responses                        |                       34 |                        0 |
| Lowest observed global-budget remaining header |                        0 |                      241 |

For the final run, live response statuses were: 213 HTTP 200, 24 HTTP 204,
15 HTTP 401, 8 HTTP 302, and 42 WebSocket HTTP 101. Live records were identified
by the production edge's `cf-ray` response header; locally fulfilled fixtures
have no such header. All trace network entries were inspected, including calls
outside the assertions. No account IDs, response bodies, tokens or raw traces
are included in this summary.

The complete run used two workers, the ordinary production preflight, and an
official combined candidate export; it finished in 2.8 minutes. After teardown
was hardened to close fixture-owned pages before removing routes, 14 focused
browser tests passed, including the boundary self-test and live-context
non-interference. No API policy, CORS rule, timeout or retry budget was widened.
These figures are evidence for this run, not permission for future tests to
spend the remaining budget: repeat the trace audit when growing the suite.
