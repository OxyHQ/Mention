# Production deployment

Mention deploys from the exact `main` commit that passed CI. Production
workflows reject stale commits before every production mutation and serialize
releases per service.

## How a commit reaches a release

Each deploy workflow has two triggers, and `.github/scripts/release-provenance.sh`
gives every commit to exactly one of them:

| Commit                                                    | Released by                                     | Proof it passed CI                                                                                                                         |
| --------------------------------------------------------- | ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| Merged through the merge queue                            | `push` to main, immediately                     | A `merge_group` run of `ci.yml` for this exact SHA, whose `CI complete` job succeeded — the queue fast-forwards main to the tree it tested |
| Anything else (admin bypass, direct push, queue disabled) | `workflow_run` of CI on push, after it succeeds | That CI run itself, as before                                                                                                              |

The check is fail-closed: a push that is not merge-queue verified releases
nothing, and an API error is a red run rather than a skip.

CI answers the same question (`merge-queue-verified.sh`) on every push to main.
A queue-verified push runs only `CI complete`, which then accepts the tests
and quality jobs (the lockfile check is a step of quality) as skipped because they already passed on
this exact tree. Any other push runs
the full suite, and if the question cannot be answered, the full suite runs.

A release whose SHA is no longer main's head ends **green with a notice**, not
red: nothing is deployed, `record-deployment` does not run, and the release of
the newer head carries the change, because `deployment-scope.sh` diffs against
the `deployed/<target>` tag rather than the previous commit.

To retry a failed release, re-run the failed jobs of that deploy run. It is
refused as stale once main has moved, which is correct: the newer head's release
carries it.

CI's `merge_group` trigger is inert until the merge-queue ruleset is enabled on
`main`. Until then every commit takes the fallback path, exactly as before.

## Surfaces

| Surface                                        | Runtime                                    | ECR               | Workflow                               |
| ---------------------------------------------- | ------------------------------------------ | ----------------- | -------------------------------------- |
| `api.mention.org`, `api.mention.earth` (alias) | AWS ECS service `mention`, port `3000`     | `oxy/mention`     | `.github/workflows/deploy-aws.yml`     |
| `mcp.mention.earth`                            | AWS ECS service `mention-mcp`, port `3100` | `oxy/mention-mcp` | `.github/workflows/deploy-mcp-aws.yml` |

`mention.org` (the Bloom web app in production, Worker `mention-web-production`) is released by
`.github/workflows/deploy-web.yml` on a change of Mention's own, and by
`.github/workflows/deploy-web-dependencies.yml` when the locked compiler version or a pin of oxy, Gemies, Allo or Clarity
(`packages/frontend/pins/<Repo>.pin`) moves (checked against the tag `deployed/web-deps`, which each release writes). Those
repositories are built at their pinned commits, never at a branch head: a fix in one of them reaches mention.org when the pull
request moving its pin merges, after Mention's CI passed on it. Both the web and Android install the exact published Bloom release from `packages/frontend/toolchain/bun.lock`.

`api.mention.org` is the primary API host: the web app and the native apps call it, and
`api.mention.earth` is an alias of the same `mention` service until it is retired. mention.org is
the canonical web domain (canonical tags, OG URLs, sitemaps, share links). mention.earth keeps two
roles only: Mention's ActivityPub identity until it moves to mention.org, and Bluesky handles
(`<user>.mention.earth`), the one use it keeps for good. Every other request to it is a 301 to
mention.org. The plan and its order are in [mention-org-vacate-earth](./mention-org-vacate-earth.md).

The native apps ship outside AWS:

| Surface                         | How it ships                                                                                                                                                                                                                | Workflow                                              |
| ------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- |
| Android app (`org.mention.app`) | Bloom's native host built on Oxy's build machine, Play production track for every user at once, automatically at most once a day with everything merged since the last release, or at once by hand, with a computed version | `.github/workflows/android-release.yml` (calls oxy's) |

Its version is `bloom.json`'s `app.version` and `app.build`.

### Android releases (runbook)

- **A release** goes to Play's production track, every user at once, with no staged rollout (owner decision, 2026-12-13), at
  the last `android-native-v*` tag's patch plus one (or `bloom.json`'s version when someone set it higher). The GitHub release
  `android-native-v<version>` records it; a failed run opens or updates the issue "Android release is failing".
- **At most once a day** (owner decision, 2026-12-14). A push to `main` that touches the Android app (its Bloom sources,
  `bloom.json`, the `toolchain` manifest and lockfile, the wire types it reads, `google-services.json`) releases only when the last release went out
  24 hours ago or more and something the app is built from changed since then (the app, including its compiler, or oxy, Allo, Gemies or Clarity
  on the paths it reads). Everything merged in the meantime goes out together with the first such push after the 24 hours; a
  daily cron is the backstop for a quiet day. A backend-only or web-only change (`.web.bloom`, `public/`, docs) starts nothing.
  A run that does not release ends green and says why, and from when the next one can go out (the run's summary, step "Whether,
  at which version, with which notes").
- **An urgent release**: GitHub → Mention → Actions → Android release → Run workflow, branch `main`, leave `native-track` on
  `production`, `halt` unchecked and `promote-version-code` empty, optionally write the "What's new" in `notes-en` and `notes-es`, then Run workflow. It
  releases at once, whatever the time and even with nothing new, and starts the 24 hours again. If it shows as cancelled
  (another run was queued after it while a release was building), run it again.
- **An emergency**: Actions → Android release → Run workflow with `halt` checked. It builds nothing and halts the newest
  production release: Play stops offering it to anyone who has not installed it; what is installed stays. If Play refuses the
  halt, the run says so: halt it in Play Console (Release → Production → Halt rollout). The fix is a new version (merge it;
  the next run releases it).
- **A build already on Play** (a beta upload, such as 2.3.3, versionCode 2003003): Run workflow with `promote-version-code`
  set to the phone's versionCode. It builds nothing and releases it on production for everyone, with its "What's new", and the
  TV's (that code plus 1,000,000,000) while the TV releases.
- **Build only**: Run workflow with `native-track` `none` builds and archives on seldon, with no upload. Nothing publishes to a
  testing track (internal, closed or open testing), by hand or on its own.
- **The TV bundle** follows each phone release on the production track's TV form factor (`tv:production`), every user at
  once, while `ANDROID_TV_RELEASE` is `true`. If Play refuses it because the Android TV terms are not accepted, the TV job fails
  and says so (Play Console → Setup → Advanced settings → Form factors → Android TV: accept the terms); the phone's release
  still goes out, and nothing falls back to a testing track.

GitHub Actions assumes the OIDC role `oxy-github-deploy` to push images and
deploy. Runtime secrets live only in SSM `/oxy/mention/*` and
`/oxy/mention-mcp/*`; no workflow writes them (see [Runtime secrets](#runtime-secrets)).

The backend serves API, ActivityPub, OG shells and the apex proxy. ActivityPub
paths (`/.well-known/*`, `/ap/*`, nodeinfo and inboxes) are routed directly to
the backend and must never be redirected. The remaining apex web plane is
proxied to `shell.mention.earth`, a Cloudflare Worker.

`/.well-known/*` never reaches that proxy: the shell's SPA fallback answers any
path with `200 text/html`. The backend serves every well-known document itself,
including the Android App Links statement list and the iOS
`apple-app-site-association` (`packages/backend/src/routes/appAssociation.routes.ts`),
and answers any other well-known path with a JSON 404.

`/app` is the one "get the app" link, the QR the web shows a signed-out reader
in the window's corner (BloomUI's `GetTheAppQR`, `components/Shell/GetTheApp.bloom`).
The same router file answers it with a `302`: an Android phone to the Play listing
of `org.mention.app`, anything else (an iPhone, a computer) to the web's home. The
answer depends on the device, so it is `no-store` with `Vary: User-Agent`, and the
edge Worker relays it as the origin's answer for the page. A phone that already has
the app opens `/app` through its App Links, and the app's own `/app` route sends it
home.

The AASA document needs the signing team's ten-character identifier from Apple
Developer Membership, and the Android statement list the comma-separated,
colon-delimited SHA-256 fingerprints from Play Console App integrity (added to
the existing ecosystem release certificate used for direct APK installs).
Neither is configured in production today (`appleTeamId` is absent, so the route
returns JSON 404), and neither is an environment variable: when they are known,
add them as constants to `fixedEnvironment` in `packages/backend/src/config/index.ts`.
Malformed values and the public React Native template debug certificate are
rejected at startup. Both documents are cached for one hour. Configuring these
values still requires verification on a signed device build.

That origin is not public. It serves nothing without the `X-Mention-Shell-Key`
header and answers 403 otherwise, so the only ways to the app's bytes are the
apex proxy and the OG shell renderer — both of them this backend. It is a Worker
rather than a Cloudflare Pages project for exactly that reason: a Pages project
always serves `<project>.pages.dev` with no way to switch it off, and
`mention-frontend.pages.dev` was a second, unauthenticated copy of the app that
was in no CORS allowlist, so a browser that found it booted the shell and had
every API call blocked. Pages serves assets and runs no code; a Worker can refuse.

The key, `MENTION_SHELL_ACCESS_KEY`, has two copies that must hold the same
value: SSM `/oxy/mention/MENTION_SHELL_ACCESS_KEY`, which the backend task reads,
and the GitHub secret of that name, which `main:.github/workflows/deploy-frontends.yml` uploads to the
Worker in the same operation as the code. Rotating it means writing both, then
rolling the backend and running the frontend deploy (see
[Runtime secrets](#runtime-secrets)). The backend refuses to boot without it in
production rather than start into an apex that answers every page with the empty
fallback shell.

## Post pages on Cloudflare's edge

Anonymous `GET /p/<id>` on the apex is cached at Cloudflare's edge for the
origin's `s-maxage` (300 s) by the Cache Rule `mention_post_pages_edge_cache`
(oxy-infra runbook 72). So that a post that stops being public does not stay
readable there for those five minutes, the backend purges its page by URL
(`/p/<id>` and `/p/<id>/`) as soon as the change commits
(`packages/backend/src/services/webshell/postPageEdgePurge.ts`). These writes trigger it:

| Change                                                                                                                                                                                                                            | Where                                                                                  |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| A post deleted, with the replies and boosts its deletion removes (native, federated, an import undone)                                                                                                                            | `PostDeletionCascade.deletePostSubtree`                                                |
| A boost undone (native unboost, federated `Undo(Announce)`)                                                                                                                                                                       | `feed.controller.ts`, `inbox.service.ts`                                               |
| A public post edited (native, federated `Update`, a merged transport copy)                                                                                                                                                        | `updatePost.ts`, `inbox.service.ts`, `transportCopies.ts`                              |
| A moderation decision (restrict, restore, content warning on or off), a community moderator's removal                                                                                                                             | `ModerationEnforcementService.ts`, `communityModeration.ts`                            |
| An author Mention stops showing: an Oxy account change (suspended, archived, restricted) or a profile made private or followers-only. A job re-asks the page's own author check, then sweeps the author's public posts in batches | `userInvalidationSubscriber.ts`, `routes/profileSettings.ts`, `authorPostPagePurge.ts` |
| An account erased or a channel deleted, batch by batch                                                                                                                                                                            | `erasePosts.ts`, `channelCascadeQueries.ts`                                            |

Each purge is a BullMQ job on `post-page-edge-purge` (30 URLs per Cloudflare
call, 8 attempts with exponential backoff, at most 2 calls a second across the
fleet). It never blocks or fails the action: a purge that is given up logs
`[EdgePurge] post page purge gave up`, which the CloudWatch alarm
`oxy-mention-post-page-edge-purge-failed` watches, and the page then expires
from the edge at `s-maxage` as before. A URL with a query string is a separate
cache entry that purge-by-URL does not reach; it also expires at `s-maxage`.

The purge is on in production (`EDGE_CACHE_PURGE_ENABLED` is a constant: on when
`NODE_ENV` is `production`) and inert without `CLOUDFLARE_PURGE_TOKEN`, a token scoped to
Zone > Cache Purge on mention.earth only, with an expiry (oxy-infra runbook 73
says how it is created and rotated). Turning it off is a code change.

Each web host is purged in its own zone, named in `WEB_HOST_PURGE_ZONES`
(`packages/backend/src/config/index.ts`). Only the canonical web host is purged
(mention.org, in its zone); a web host without a zone is skipped and logged once per
task. Before another host is purged, the token must be able to purge its zone
(docs/mention-org-domain-move.md, Phase 2).

## Federated media on Cloudflare's edge

`GET /media/proxy` and `GET /media/poster` on the API hosts answer anonymous
requests `public, max-age=86400` (a poster `604800`), with a 302 to the Oxy copy
or the remote bytes themselves. When a Cache Rule caches them at the edge,
federated media Mention stops serving for a policy reason leaves the edge at once,
on both API hosts (`packages/backend/src/services/media/mediaEdgePurge.ts`):

| Removal                                                                               | Where                                                         |
| ------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| A blocked domain's content purged (the domain, and the off-domain media of its posts) | `scripts/purgeBlockedDomainContent.ts` (manual and automatic) |
| A moderation restrict of a post                                                       | `ModerationEnforcementService.ts`                             |
| An account erased or a channel deleted, batch by batch                                | `erasePosts.ts`, `channelCascadeQueries.ts`                   |

It purges by cache tag, not by URL. Each response carries `Cache-Tag:
mention-media-url:<hash of the remote URL>` and `mention-media-host:<host>` for the
remote host and each parent domain, so one purge reaches every variant, spelling
and API host that was cached; no list of URLs can, and a URL purge also misses when
the rule matches only GET and HEAD (`services/media/mediaEdgeTags.ts`). The calls
go on the post-page purge queue (one zone and up to 100 tags a job, the same
retries, `post_page_edge_purge_failed_total` and the same alarm, with reasons
`media_domain_block`, `media_moderation` and `media_erasure`); a confirmed purge is
counted as `media_edge_purged_total`. A media job is retried for about a day (15
attempts), as long as an answer can stay at the edge. Calls to a Free-plan zone
(`CLOUDFLARE_FREE_PLAN_ZONES`, by default mention.earth) share one budget of 4 a
minute across the fleet, held in the queue's Redis, under Free's limit of 5 a
minute and a bucket of 25 per account. A job that finds the minute spent waits
for the next one without spending an attempt (`freePlanPurgeBudget.ts`). A domain purge is one call per zone.

The zones are `CLOUDFLARE_MEDIA_PURGE_ZONES` (`host=zoneId` pairs), by default
`api.mention.earth` in the mention.earth zone and `api.mention.org` in the
mention.org zone, which the purge token covers (oxy-infra runbook 73). The off
switch is `EDGE_CACHE_PURGE_ENABLED`, shared with the post pages. The media
cache's idle eviction needs no purge: it deletes an Oxy copy only after 30 days
without an origin access, longer than the edge keeps any answer (a test pins it).
A hand purge, plan first: `bun packages/backend/src/scripts/purgeFederatedMediaEdge.ts` with
`--urls=<remote url>` or `--domains=<domain>`.

The Cache Rule must exclude requests with an `Authorization` header: the proxy
checks a supervised viewer's access before it answers, and an edge copy would skip
that check. Enable it only after this code is deployed, so that every cached
response already carries its tags.

## Behaviour switches

The backend's environment is its secrets, its stores and `NODE_ENV`. A rollout
switch is **not** a variable: it is a constant in `fixedEnvironment`
(`packages/backend/src/config/index.ts`), set at the value production runs with,
and `packages/backend/src/__tests__/productionEnvironment.test.ts` pins every one of them. Turning one on is a
pull request that changes the constant, so the change is reviewed, tested and
deployed like any other; there is no repository variable to set and nothing to
edit on the live task definition. Rolling it back is the same pull request in the
other direction. The deploy still removes the old variables from the live
revision (`TASK_ENV_REMOVALS` in both workflows), because the render derives from
the running definition.

Before a change, watch what the switch measures in `shadow`; after it, watch the
public API. Rolling a switch back changes what happens from then on. It does not
undo what was skipped, dropped or written while it was on; the last column says
what that is. The linked section of each switch's own document says what it does
and what to measure.

| Constant                           | Value     | Other values        | Before turning it on, and what a rollback does not undo                                                                                                                                           |
| ---------------------------------- | --------- | ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `FEDERATION_DISCOVERY_ADMISSION`   | `enforce` | `off`, `shadow`     | Already enforcing. Lowering it copies more of accounts nobody follows.                                                                                                                            |
| `FEDERATION_FOLLOWED_POLL_BACKOFF` | `shadow`  | `off`, `enforce`    | Delays reads of followed accounts whose posts arrive by push. A post push missed that the widened read no longer reaches is not imported.                                                         |
| `FEDERATION_INBOUND_GATE`          | `shadow`  | `off`, `enforce`    | Dropped boosts and edits are acknowledged to the sender and are not delivered again.                                                                                                              |
| `FEDERATION_IMPORT_QUALITY`        | `enforce` | `off`, `shadow`     | Changes which screen drops a note, only while discovery admission is `enforce`. A dropped note is imported only if its page is read again.                                                        |
| `FEDERATION_IMPORT_ADMISSION`      | `shadow`  | `off`, `enforce`    | Posts nobody asked for are dropped, and come in only if read again. A Bluesky mention kept as a link stays one.                                                                                   |
| `FEDERATION_PROFILE_VIEW_POLICY`   | `shadow`  | `off`, `enforce`    | Signed-out views of remote profiles are served what is stored once the budget is spent. Nothing is removed.                                                                                       |
| `FEDERATION_ORIGIN_TOTALS`         | `shadow`  | `off`, `enforce`    | Stores totals read from the origin. Rows already stored stay.                                                                                                                                     |
| `FEDERATION_ORIGIN_TOTALS_DISPLAY` | `off`     | `on`                | Display only. Needs totals being stored.                                                                                                                                                          |
| `FEDERATION_ORIGIN_PEOPLE`         | `off`     | `shadow`, `enforce` | Reads from other networks when a list is opened.                                                                                                                                                  |
| `FEDERATION_ORIGIN_CHANGES`        | `off`     | `shadow`, `enforce` | **`enforce` deletes and rewrites posts**, which a rollback cannot restore.                                                                                                                        |
| `FEDERATION_SIGNATURE_POLICY`      | `report`  | `off`, `enforce`    | `enforce` refuses deliveries, which may be lost. Needs 72 hours of `report` data ([federation behaviours](./federation-behaviors.md#inbound-signature-policy-federation_signature_policy)).       |
| `FEDERATION_FOLLOW_SYNC`           | `off`     | `shadow`, `enforce` | **`enforce` sends Follows and Undos** for good. See `shadow` figures first ([follow sync](./federation-behaviors.md#follows-made-in-oxy-reach-the-other-networks-federation_follow_sync)).        |
| `QUALITY_STORE`                    | `off`     | `shadow`, `enforce` | `shadow` and `enforce` write quality rows, which stay.                                                                                                                                            |
| `QUALITY_ACCOUNT_REVIEW`           | `true`    | `false`             | Only acts while `QUALITY_STORE` is not `off`.                                                                                                                                                     |
| `QUALITY_SIGNALS`                  | `off`     | `shadow`, `enforce` | Little to consult unless `QUALITY_STORE` has been writing. `enforce` changes what is recommended and ranked and what the discovery backfill keeps; a post it dropped comes in only if read again. |
| `QUALITY_FEEDBACK`                 | `enforce` | `off`, `shadow`     | The app offers the button only under `enforce`. Taps already kept stay, and a rollback stops applying them.                                                                                       |
| `QUEUE_ADMISSION_MODE`             | `shadow`  | `off`, `enforce`    | `enforce` refuses work when a queue is full. Needs production measurements first ([federation behaviours](./federation-behaviors.md#what-the-queues-hold)).                                       |

`FEDERATION_FOLLOW_SYNC_OVERRIDE` (letting one tick the follow sync's circuit breaker
hold through) is no longer an operator variable: it is `undefined` in `fixedEnvironment`,
and releasing a held tick is a reviewed change that names it there, bounded by the same
ceiling ([follow sync](./federation-behaviors.md#follows-made-in-oxy-reach-the-other-networks-federation_follow_sync)).

Mention's production code requires Plus for private insights and advanced
features, a constant. `MENTION_GOLD_ETHOS_CHECK_ENABLED` is `true` in
production and enables the gold styling for eligible accounts. `/plus/features`
reports `enforced: true` and `/profile/badge/:accountId` `enabled: true`. The
official accounts exempt from the scheduling requirement are
`MENTION_INSIGHTS_OFFICIAL_ACCOUNT_IDS`, exact Oxy account IDs, in the same
constants.

Paid Boost is enabled and its disclosure stays off, both constants
([Boost production rollout](./boost.md#production-rollout)).
`BOOST_PEABLE_WEBHOOK_SECRET` is the only Boost setting a task can carry; the
rest of [Boost's Peable settings](./boost.md#billing-and-tax-setup) are constants.

## Runtime secrets

SSM Parameter Store is the ONE source of every backend and MCP runtime secret:
`/oxy/mention/<NAME>` and `/oxy/mention-mcp/<NAME>`, `SecureString`, read by the
task definition at task start. GitHub holds none of them, and
`scripts/validate-workflows.mjs` fails CI if any workflow writes SSM or reads a
repo secret outside its CI-only allowlist (`CLOUDFLARE_*` and the shell key for
`main:.github/workflows/deploy-frontends.yml`). Until
2026-10-10 the deploys copied GitHub repo secrets into SSM on every run.

```bash
# set or rotate (the owner, never a workflow)
aws ssm put-parameter --profile oxy --region us-west-2 --type SecureString \
  --overwrite --name /oxy/mention/KLIPY_APP_KEY --value '…'
# then roll the service so new tasks read it (or dispatch deploy-backend-config.yml)
aws ecs update-service --profile oxy --region us-west-2 --cluster oxy-cluster \
  --service mention --force-new-deployment
```

One value has more than one home, and a rotation writes all of them first:

- `MENTION_SHELL_ACCESS_KEY` is also the shell Worker's key (above).

Two keys are made by the releases themselves, once, because the deploy role may
write SSM but not read it: each exists only at the moment it is made, so its
other homes are written then, from the same value, and a rotation is the
parameter's owner deleting it (the next release writes a new one everywhere).

- `BLOOM_EDGE_KEY`, with the production Bloom Worker's copy
  (`.github/scripts/sync-bloom-edge-key.sh`, docs/seo.md).
- `ORIGIN_COUNTRY_KEY`, the proof that a request crossed Mention's zones, with a
  request-header Transform Rule on each zone's API host (`api.mention.org`,
  `api.mention.earth`; phase `http_request_late_transform`, ref
  `mention_origin_country_key`) that sets `X-Cloudflare-Origin-Key` to it,
  replacing anything a client sent (`.github/scripts/sync-origin-country-key.sh`).
  The backend believes `CF-IPCountry` only with it
  (`middleware/bloomEdgeIdentity.ts`), because the origin admits every Cloudflare
  customer's addresses. The script needs the CI token's Zone → Transform Rules:
  Edit (oxy-infra, "Cloudflare: the CI token"); without it the step changes
  nothing and warns, and the reader's country stays unknown. The rule is added to
  each zone's existing ruleset (POST, or a PATCH of its own rule), never a PUT
  over the zone's other rules. The parameter joins the task definition only once
  it exists (the step's `bound` output).

`MENTION_MCP_JWT_SECRET` is read by the backend only, from `/oxy/mention/`; the
MCP service binds no secret.

A NEW secret is written to SSM FIRST and only then named in the deploy step's
`TASK_SECRET_OVERRIDES_JSON` (in `deploy-aws.yml` and its copy in
`deploy-backend-config.yml`): a task definition naming a parameter that does not
exist registers fine and then cannot start. The full procedure is runbook 46
("App runtime secrets live in SSM, not GitHub") in the oxy-infra repository.

## Release transaction

1. CI installs the frozen Bun lockfile and runs workspace checks, tests (the
   backend suite in three shards whose coverage is merged and judged as one
   suite), security review and workflow validation.
2. Backend and MCP images are built for ARM64, pushed to ECR and referenced by
   immutable digest.
3. The backend runs schema migrations as a one-shot task with the release
   image. Web processes only assert the schema version for readiness.
4. ECS deploys the new task definition with its circuit breaker enabled.
5. Post-deploy smoke tests cover readiness, the anonymous feed, federation
   endpoints, static assets and MCP authentication.
6. The backend runs engagement reconciliation. A failed rollout, smoke test or
   reconciliation restores the previous task definition. Target-group health
   checks and stickiness are infrastructure-owned and are not mutated by an
   application release.

`mention-mcp` serves Streamable HTTP (`/mcp`) statelessly, so it needs no
stickiness and any number of tasks may run at once, which every rollover does.
Only the deprecated `/sse` + `/messages` transport keeps a session in one task's
memory; see [`packages/mcp/README.md`](../packages/mcp/README.md#sessions-and-scaling).

## Health and secrets

- Liveness: `GET /health/live`.
- Readiness: `GET /health/ready`; it checks `postgres`, `migrations` and `redis`,
  and nothing else — a task that fails readiness is failing one of those three.
  A new task answers 503 with `phase: "warming"` for its boot warm-up (at most
  5 s, `packages/backend/src/runtime/warmup.ts`) before its first 200.
- Draining: the edge ALB closes a draining task's WebSockets when the target
  group's 60 s deregistration delay ends, before ECS sends SIGTERM. The backend
  reads the ALB's health checks stopping as the start of that drain and closes
  its sockets at random moments within it
  (`packages/backend/src/runtime/socketDrain.ts`), so clients
  do not all reconnect in the same second. Keep `DEREGISTRATION_DELAY_MS` there
  equal to the target group's delay.
- Redis degradation does not fail HTTP readiness, but singleton workers never
  claim leadership without their distributed lock.
- GitHub authenticates to AWS with OIDC. Runtime secrets are stored in SSM and
  injected by ECS; no long-lived AWS key is required by the deployment
  workflows.
- Metrics reach CloudWatch (`Mention/Backend`) as EMF lines on stdout, which the
  `awslogs` driver already ships; there is no metrics endpoint or scraper.

Run migrations only through the deployment one-shot in production. Do not run
them from web-process startup or from a developer workstation.
