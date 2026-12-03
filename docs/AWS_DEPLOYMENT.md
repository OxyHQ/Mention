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

The frontend release has a third, scheduled trigger as a safety net
(`.github/scripts/release-reconcile.sh`, at :11, :31 and :51). Both event paths
depend on GitHub delivering on time: the run index the push path asks can lag,
and a `workflow_run` event is admitted only while its SHA is still main's head,
so a late one is skipped once main has moved. When main's head is still not the
`deployed/frontend` marker 30 minutes after it landed, no Deploy Frontends run
is in flight, and the head passed CI in the merge queue or on push, the
scheduled run releases it. It releases nothing unproven, and an API error is red.
It goes through the same jobs as every release, so `OXY_1519_ROLLOUT_HOLD`, the
`production` environment and the release concurrency lane all hold it. To switch
off the scheduled net alone, set the repository variable
`MENTION_RELEASE_RECONCILE_OFF` to `true`.

CI answers the same question (`merge-queue-verified.sh`) on every push to main.
A queue-verified push runs only the bundle baseline that queue entries restore
and `CI complete`, which then accepts the tests, e2e and quality jobs (the
lockfile check is a step of quality) as skipped because they already passed on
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

| Surface                                          | Runtime                                    | ECR               | Workflow                                 |
| ------------------------------------------------ | ------------------------------------------ | ----------------- | ---------------------------------------- |
| `api.mention.earth` and the `mention.earth` apex | AWS ECS service `mention`, port `3000`     | `oxy/mention`     | `.github/workflows/deploy-aws.yml`       |
| `mcp.mention.earth`                              | AWS ECS service `mention-mcp`, port `3100` | `oxy/mention-mcp` | `.github/workflows/deploy-mcp-aws.yml`   |
| `shell.mention.earth` (static Expo web export)   | Cloudflare Worker `mention-frontend`       | —                 | `.github/workflows/deploy-frontends.yml` |

`mention.org` and `api.mention.org` are aliases of `mention.earth` and
`api.mention.earth`: Cloudflare proxies them to the same ALB and the same
`mention` service, which answers them exactly like their `mention.earth`
counterparts (the apex web plane, CORS, the CSP, every well-known document, and
WebFinger for `acct:<user>@mention.org`). The canonical is still `mention.earth`:
canonical tags, OG URLs, sitemaps, share links, the native apps' associated
domains and every ActivityPub id stay there. The backend reads the aliases from
`MENTION_WEB_ALIAS_ORIGINS` (default `https://mention.org`) and
`MENTION_API_ALIAS_ORIGINS` (default `https://api.mention.org`); `none` turns
either off. The move itself is planned in
[mention-org-domain-move](./mention-org-domain-move.md).

The native apps ship outside AWS:

| Surface                              | How it ships                                                                                                                                   | Workflow                                              |
| ------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- |
| Android binary (`earth.mention.app`) | Signed AAB + APK built on Oxy's build machine, GitHub release `android-v<version>`, only when `packages/frontend` `version` has no release yet | `.github/workflows/android-release.yml` (calls oxy's) |
| OTA update (iOS and Android JS)      | Oxy Updates, channel `production`, on every push to main touching the app; GitHub trusted publishing, no secret                                | `.github/workflows/publish-update.yml`                |

The app `version` is both the OTA runtime and the store build number
(`@oxy.so/app-preset` derives `versionCode` 2.0.0 → 2000000): bump it for a
native change, never for a JS-only one. Both builds take their environment
from the eas.json `production` profile's `env`.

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

Set repository variable `APPLE_TEAM_ID` (backend environment variable of the same name) to the signing team's ten-character identifier from
Apple Developer Membership to enable the AASA document. Without it the route
returns JSON 404. Set repository variable `ANDROID_APP_SIGNING_SHA256` to the comma-separated (no spaces),
colon-delimited SHA-256 fingerprints from Play Console App integrity; these are
added to the existing ecosystem release certificate used for direct APK installs.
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
and the GitHub secret of that name, which `deploy-frontends.yml` uploads to the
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

`EDGE_CACHE_PURGE_ENABLED` (default `true` in production) is the off switch:
set the repository variable of that name to `false` and dispatch
`deploy-backend-config.yml`. It is inert without `CLOUDFLARE_PURGE_TOKEN`, a token scoped to
Zone > Cache Purge on mention.earth only, with an expiry (oxy-infra runbook 73
says how it is created and rotated).

Each web host is purged in its own zone. `CLOUDFLARE_PURGE_ZONES` names them as
comma-separated `host=zoneId` pairs (`mention.earth=<id>,mention.org=<id>`); unset,
only the canonical web host is purged, in `CLOUDFLARE_ZONE_ID`, as before. A web host
without a zone (mention.org today) is skipped and logged once per task. Before a zone is
listed, the token must be able to purge it (docs/mention-org-domain-move.md, Phase 2).

## Federated media on Cloudflare's edge

`GET /media/proxy` and `GET /media/poster` on the API hosts answer anonymous
requests `public, max-age=86400` (a poster `604800`), with a 302 to the Oxy copy
or the remote bytes themselves. When a Cache Rule caches them at the edge,
federated media Mention stops serving for a policy reason leaves the edge at once,
on both API hosts (`packages/backend/src/services/media/mediaEdgePurge.ts`):

| Removal                                                                                   | Where                                                         |
| ----------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| A blocked domain's content purged (the domain, and the off-domain media of its posts)     | `scripts/purgeBlockedDomainContent.ts` (manual and automatic) |
| The proxy refusing a blocked host (`media_proxy_blocked_host_total`), once a day per host | `routes/media.ts`                                             |
| A moderation restrict of a post                                                           | `ModerationEnforcementService.ts`                             |
| An account erased or a channel deleted, batch by batch                                    | `erasePosts.ts`, `channelCascadeQueries.ts`                   |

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
A hand purge, plan first: `MEDIA_EDGE_PURGE_URLS=<remote url>` or
`MEDIA_EDGE_PURGE_DOMAINS=<domain>` with `bun packages/backend/src/scripts/purgeFederatedMediaEdge.ts`.

The Cache Rule must exclude requests with an `Authorization` header: the proxy
checks a supervised viewer's access before it answers, and an edge copy would skip
that check. Enable it only after this code is deployed, so that every cached
response already carries its tags.

## Behaviour switches

Each switch below is a backend environment variable that both
`deploy-aws.yml` and `deploy-backend-config.yml` read from the repository
variable of the same name. Both render **every** switch on every revision: the
variable's value when it is set, the code default when it is unset or empty. A
value outside the accepted list fails the deploy step before any task definition
is registered. So the repository variable is the only place a switch is set: a
value edited onto the live task definition is overwritten by the next rollout,
and a variable that is set takes effect on the next backend rollout of either
kind, a code release included.

Turn one on (one at a time):

```bash
gh variable set FEDERATION_INBOUND_GATE --repo OxyHQ/Mention --body enforce
gh workflow run deploy-backend-config.yml --repo OxyHQ/Mention --ref main \
  -f reason="FEDERATION_INBOUND_GATE=enforce"
```

The redeploy ships the image already running with the new environment, runs no
migration, and is refused until CI has passed on main's head (dispatch again once
it has, or if main moved during the run). The deploy step's log prints each
switch with the value it rendered and whether it came from the variable. Its
smoke checks cover readiness, the anonymous feed and the federation endpoints,
and a failure restores the previous revision (the variable stays set, so delete
it before the next rollout). Then watch the public API.

Roll it back the same way:

```bash
gh variable delete FEDERATION_INBOUND_GATE --repo OxyHQ/Mention
gh workflow run deploy-backend-config.yml --repo OxyHQ/Mention --ref main \
  -f reason="roll back FEDERATION_INBOUND_GATE"
```

Rolling a switch back changes what happens from then on. It does not undo what
was skipped, dropped or written while it was on; the last column says what that
is. A switch the running image does not read yet has no effect. The linked
section of each switch's own document says what it does and what to measure.

| Variable                           | Default   | Other values        | Before turning it on, and what a rollback does not undo                                                                                                                                           |
| ---------------------------------- | --------- | ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `FEDERATION_DISCOVERY_ADMISSION`   | `enforce` | `off`, `shadow`     | Already enforcing. Lowering it copies more of accounts nobody follows.                                                                                                                            |
| `FEDERATION_FOLLOWED_POLL_BACKOFF` | `shadow`  | `off`, `enforce`    | Delays reads of followed accounts whose posts arrive by push. A post push missed that the widened read no longer reaches is not imported.                                                         |
| `FEDERATION_INBOUND_GATE`          | `shadow`  | `off`, `enforce`    | Dropped boosts and edits are acknowledged to the sender and are not delivered again.                                                                                                              |
| `FEDERATION_IMPORT_QUALITY`        | `shadow`  | `off`, `enforce`    | Changes which screen drops a note, only while discovery admission is `enforce`. A dropped note is imported only if its page is read again.                                                        |
| `FEDERATION_IMPORT_ADMISSION`      | `shadow`  | `off`, `enforce`    | Posts nobody asked for are dropped, and come in only if read again. A Bluesky mention kept as a link stays one.                                                                                   |
| `FEDERATION_PROFILE_VIEW_POLICY`   | `shadow`  | `off`, `enforce`    | Signed-out views of remote profiles are served what is stored once the budget is spent. Nothing is removed.                                                                                       |
| `FEDERATION_UNREQUESTED_MEDIA`     | `shadow`  | `off`, `enforce`    | Media left at its origin is never copied later by a backfill, and is gone if the origin drops it.                                                                                                 |
| `FEDERATION_ORIGIN_TOTALS`         | `shadow`  | `off`, `enforce`    | Stores totals read from the origin. Rows already stored stay.                                                                                                                                     |
| `FEDERATION_ORIGIN_TOTALS_DISPLAY` | `off`     | `on`                | Display only. Needs totals being stored.                                                                                                                                                          |
| `FEDERATION_ORIGIN_PEOPLE`         | `off`     | `shadow`, `enforce` | Reads from other networks when a list is opened.                                                                                                                                                  |
| `FEDERATION_ORIGIN_CHANGES`        | `off`     | `shadow`, `enforce` | **`enforce` deletes and rewrites posts**, which a rollback cannot restore.                                                                                                                        |
| `FEDERATION_SIGNATURE_POLICY`      | `report`  | `off`, `enforce`    | `enforce` refuses deliveries, which may be lost. Needs 72 hours of `report` data ([federation behaviours](./federation-behaviors.md#inbound-signature-policy-federation_signature_policy)).       |
| `FEDERATION_FOLLOW_SYNC`           | `off`     | `shadow`, `enforce` | **`enforce` sends Follows and Undos** for good. See `shadow` figures first ([follow sync](./federation-behaviors.md#follows-made-in-oxy-reach-the-other-networks-federation_follow_sync)).        |
| `QUALITY_STORE`                    | `off`     | `shadow`, `enforce` | `shadow` and `enforce` write quality rows, which stay.                                                                                                                                            |
| `QUALITY_ACCOUNT_REVIEW`           | `true`    | `false`             | Only acts while `QUALITY_STORE` is not `off`.                                                                                                                                                     |
| `QUALITY_SIGNALS`                  | `off`     | `shadow`, `enforce` | Little to consult unless `QUALITY_STORE` has been writing. `enforce` changes what is recommended and ranked and what the discovery backfill keeps; a post it dropped comes in only if read again. |
| `QUALITY_FEEDBACK`                 | `off`     | `shadow`, `enforce` | The app offers the button only under `enforce`. Taps already kept stay, and a rollback stops applying them.                                                                                       |
| `QUEUE_ADMISSION_MODE`             | `shadow`  | `off`, `enforce`    | `enforce` refuses work when a queue is full. Needs production measurements first ([federation behaviours](./federation-behaviors.md#what-the-queues-hold)).                                       |

`FEDERATION_FOLLOW_SYNC_OVERRIDE` is not a switch but an optional variable
(unset, it is removed from the revision): it lets one tick the follow sync's
circuit breaker holds through, and its value comes from the breaker's log
([follow sync](./federation-behaviors.md#follows-made-in-oxy-reach-the-other-networks-federation_follow_sync)).

Mention's production code requires Plus for private insights and advanced
features. `MENTION_GOLD_REPUTATION_CHECK_ENABLED` defaults to `false` and
enables the gold styling for eligible accounts when set to `true`. Check
`/plus/features` for `enforced: true` and `/profile/badge/:accountId` for
`enabled: true` in its response data. `MENTION_INSIGHTS_OFFICIAL_ACCOUNT_IDS`
is an optional comma-separated list of exact Oxy account IDs for the official
accounts exempt from the scheduling requirement.

The backend sets paid Boost and disclosure in code. The normal backend deploy
applies a change. Verify the [Boost rollout readbacks](./boost.md#production-rollout).

A new switch is added to `SWITCH_TASK_ENV` in both workflows with its
`SWITCH_ENV_<NAME>` binding, and to `switch_values` in
`.github/scripts/optional-task-bindings.sh`; the backend test
`deploySwitchBindings.test.ts` fails while those disagree with the config schema.

## Runtime secrets

SSM Parameter Store is the ONE source of every backend and MCP runtime secret:
`/oxy/mention/<NAME>` and `/oxy/mention-mcp/<NAME>`, `SecureString`, read by the
task definition at task start. GitHub holds none of them, and
`scripts/validate-workflows.mjs` fails CI if any workflow writes SSM or reads a
repo secret outside its CI-only allowlist (`CLOUDFLARE_*` and the shell key for
`deploy-frontends.yml`). Until
2026-10-10 the deploys copied GitHub repo secrets into SSM on every run.

```bash
# set or rotate (the owner, never a workflow)
aws ssm put-parameter --profile oxy --region us-west-2 --type SecureString \
  --overwrite --name /oxy/mention/KLIPY_APP_KEY --value '…'
# then roll the service so new tasks read it (or dispatch deploy-backend-config.yml)
aws ecs update-service --profile oxy --region us-west-2 --cluster oxy-cluster \
  --service mention --force-new-deployment
```

Two values have more than one home, and a rotation writes all of them first:

- `MENTION_MCP_JWT_SECRET` is read from BOTH `/oxy/mention/` (backend) and
  `/oxy/mention-mcp/` (MCP). Write both paths with the same value, then roll both
  services.
- `MENTION_SHELL_ACCESS_KEY` is also the shell Worker's key (above).

A NEW secret is written to SSM FIRST and only then named in the deploy step's
`TASK_SECRET_OVERRIDES_JSON` (in `deploy-aws.yml` and its copy in
`deploy-backend-config.yml`): a task definition naming a parameter that does not
exist registers fine and then cannot start. The full procedure is runbook 46
("App runtime secrets live in SSM, not GitHub") in the oxy-infra repository.

## Release transaction

1. CI installs the frozen Bun lockfile and runs workspace checks, tests (the
   backend suite in three shards whose coverage is merged and judged as one
   suite), security review, workflow validation, the frontend bundle budget and
   the Playwright browser gate against a locally served export.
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

Cloudflare Pages first receives an immutable preview deployment, which is what
the browser release gate runs against — a Worker has no per-branch preview URL,
so the candidate origin the gate requires is still a Pages deployment. The exact
preview URL is smoke-tested and browsed before the same assets are deployed to
the shell Worker; the deploy is then smoke-tested with the key AND asserted to
answer 403 without one, and a failed production smoke runs `wrangler rollback`
to the Worker's previous version.

## A deploy must not break the release before it

The shell Worker serves exactly the assets of the version deployed last, so a
deploy makes every hashed chunk of the previous release a 404. Anything still
holding that release's `index.html` — an open tab, a browser cache, the backend's
own copy — then boots into a blank app (`Requiring unknown module`). On
2026-09-30 the backend's copy lived ten minutes per task and did exactly that.
Three things prevent it, and none is sufficient alone:

- **The backend's copy of the document is a shortcut, not a source of truth.**
  `services/webshell/webShellDocument.ts` trusts it for 15 seconds, revalidates with the
  Worker's ETag, and drops it the moment the apex proxy sees a hashed chunk the
  Worker no longer has.
- **The previous release's hashed files ship with the next one.**
  `capture-live-static.sh` reads the release live on the Worker (the document,
  then every chunk and `/assets` name in every script and stylesheet,
  transitively) and `carry-previous-static.sh` copies its `_expo/static` and
  `assets` files in before promotion (so N ships N and N-1, never N-2; fonts and
  images included, since the previous document preloads its own fonts). The source is the live origin, not a stored artifact: an
  artifact that was never kept left the carry empty and the smoke failed on the
  old document's stylesheet. It is best-effort: with nothing live, the release
  ships only its own assets.
- **A retired release's hashed files stay fetchable for 7 days.**
  Before the carry, `archive-retired-static.sh` puts every file of the live
  release that the new one does not ship (nearly all chunks: their hashes
  change every build) into the R2 bucket `mention-web-static`, through R2's S3
  API with the deploy token's own key pair. The bucket's lifecycle rule deletes
  an object 7 days after its upload (oxy-infra runbook 61), and every upload
  restarts that count. The shell Worker reads the bucket (binding
  `RETIRED_STATIC`) only when its own assets miss a `/_expo/static/` or
  `/assets/` path, so a document up to 7 days old still boots, not just one
  release back. Best-effort like the carry: a failed upload is a warning.
- **The post-deploy smoke checks the promise, not a sample of it.**
  `smoke-frontend.sh` samples the document repeatedly and requires every
  `/_expo/static/` script and stylesheet any sample names to answer 200, not
  HTML, and immutable.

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
