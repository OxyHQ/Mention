# Moderation (CrowdSource) — design detail

Deep detail behind the rules in `AGENTS.md` § Moderation (CrowdSource).
Reports leave Mention durably, CrowdSource decides them with a randomly
drawn jury, and decisions come back signed. CrowdSource owns cases, reviews,
decisions and [Ethos](#ethos); Mention owns only its own enforcement
actions and never computes Ethos.

Code: `packages/backend/src/services/moderation/` plus three models
(`ModerationOutbox`, `ModerationEvent`, `ModerationEnforcement`) and one
route (`routes/crowdSourceWebhook.routes.ts`).

## Why the intake write must be one transaction

`ReportIntakeService` commits the `Report` and its `moderation_outbox` row
in ONE Postgres transaction (`db.transaction`); no outbound request is made
in the request handler. Whether a delivery event exists at all is decided
from ONE fact (a subject provider) read before the transaction body, so
`localStatus` and the outbox row can never disagree. Two writes outside one
transaction give two silent failure modes (a report nothing will ever send;
an event whose report was rolled back) and neither surfaces as an error
when it happens.

`enqueueModerationOutboxEvent` refuses the ROOT connection. Drizzle's `DatabaseOrTransaction` param cannot enforce a
transaction by type — the ROOT `Database` satisfies the type too, and
every repository here defaults to it, so forgetting the argument IS the
mistake. `requireTransaction()` (`db/moderation/transactionGuard.ts`)
discriminates by capability, not by name: the root database has no
`rollback`, a transaction (or nested savepoint) handle does, and it throws
`MissingTransactionError` when handed the former.

The upsert is `.onConflictDoNothing({ target: moderationOutbox.id })`, and a
repeated enqueue is a genuine no-op. Drizzle has no implicit timestamping
on a conflict branch, so the insert can never name a timestamp path twice: `$onUpdate` fires only for an `update()`, and
`onConflictDoNothing` writes nothing at all on a duplicate id.

## Enforcement modes and Mention's three primitives

`CROWDSOURCE_ENFORCEMENT_MODE` (`observe` | `manual` | `automatic`, default
`observe`). `observe` plans and RECORDS every action with `applied: false`
and removes nothing — the audit trail is real, so the mode proves what will
happen when it is switched off. `manual` additionally applies only the
give-something-back half (`restore`, `unlabel_sensitive`).

Mention maps `decision.recommendedActions`, not findings — the jury already
classified the material under a versioned policy, and re-deriving an action
from raw severity would be Mention re-deciding the case with a second
unversioned policy. Severity is a fallback only when a `violation` arrives
with no recommendation. The map lives in `enforcementPlan.ts`
(pure, table-tested):

- `restrict` → `Post.status = 'restricted'`. Every feed source and the
  post-hydration ACL already require `status: 'published'`, so this removes
  the post from discovery, ranking, search and every DTO with no feed query
  to edit, and the author's `visibility` choice survives for the restore.
- `label_sensitive` → `metadata.isSensitive`, which the existing
  `feedSafety` gate already reads. This is what `label`, `age_gate` and
  `reduce_distribution` all become — Mention has no separate distribution
  dial and recording an effect that did not happen would be worse than
  mapping honestly.
- `manual_review` → recorded, never executed. `suspend_user` is Oxy's to
  carry out.
- `legal_referral` → what `legal_queue` becomes. The post's media and its
  page are referred to Oxy's claim review (`OxyServer.referContent`, oxy ADR
  0043 D14), where a person on Oxy's staff decides. It runs in every mode,
  `observe` included, because it does nothing to the post: if Oxy blocks the
  files, Mention learns through `file.blocked` like any other takedown.

`no_violation` always plans a `restore`, whatever it recommended — a
correction's recommendation is frequently `no_action`, which means "take no
NEW action". Mapping it straight through leaves the post its superseded
revision removed down forever, with no error anywhere.

Enforcement itself is idempotent on `decisionId + revision + action` —
claimed before acting and released if the effect throws. `revision` is in
the key so an appeal's `restore` can supersede an earlier removal rather
than being treated as a duplicate of it.

## Jury decisions as quality signals

The decision worker also keeps what a decision says about quality, last, after
the reports and enforcement
(`packages/backend/src/services/quality/store/jurySignals.ts`): one
`quality_signals` row per case, source `jury`. It uses the signed decision
already delivered: no new call, scope or credential.

| The applied revision                                                                                                                                                                                   | Signal                       |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------- |
| `violation` with a finding about the author of `integrity.spam`, `integrity.scam`, `integrity.fraud`, `integrity.coordinated_manipulation` or `platform_abuse.automation_abuse` (provisional or final) | recorded, or reinstated      |
| anything else: `no_violation` on appeal, a correction, `escalated`, no consensus, a violation of another kind                                                                                          | the case's signal is revoked |
| older than one already on the case's reports, or delivered as `superseded`                                                                                                                             | nothing                      |

- **Kept is not in force.** A consumer acts on a ruling only while it is:
  a **provisional** one never while `CROWDSOURCE_ENFORCEMENT_MODE=observe`
  (moderation itself takes nothing down on it), and for 14 days at most; a
  **final** one (`final` or `corrected`) in every mode, for 180 days
  (`MtnConfig.feed.qualitySignals.juryLapse`). Both count from when the ruling
  was recorded or last changed, so a later revision that says the same does not
  extend it. CrowdSource sets no deadline for an appeal, and an appeal revokes
  whenever it lands: the bound limits how long a ruling nobody looks at again
  keeps weighing. A provisional signal is marked in its `reason`.
- **Only junk.** A jury judges policy, not quality. Harm findings are
  enforcement's, and no subject or viewpoint becomes a signal.
- **Post or account.** A ruled post is recorded with its author and goes with
  the post. A ruled `user` names the account, only while it has a public post, so
  a decision landing after an erasure names nobody. Other subjects are skipped.
- **Independent of enforcement.** `CROWDSOURCE_ENFORCEMENT_MODE` governs what
  happens to the content. Whether a signal affects anything is
  [`QUALITY_SIGNALS`](./feed-ranking.md#consulting-the-evidence-quality_signals).
- **Switches.** `QUALITY_STORE=off` records no ruling; a revocation is written
  whatever it says. Decisions applied while it was off are not replayed.
- **Failure** retries the outbox event: a lost revocation would be an appeal not
  honoured. Metric: `quality_jury_signal_total{outcome}`.

## Child safety is referred, not judged

A reporter can pick `child_safety`. CrowdSource routes that allegation to its
legal pool, never shows it to a jury and publishes no decision for it, and it
leaves the legal queue to the application. Mention's legal queue is Oxy's
reviewed takedown, so `createReport` queues a `report.refer` outbox event in
the report's own transaction and `ContentReferralWorker` refers the content.
The report still goes to CrowdSource, which records the case.

Nothing about the reporter is sent, and the post is not restricted: one report
must not take content down, and a critical finding is a person's decision.

## The subject-provider seam (what a second app writes)

`subjects/types.ts` is the whole per-application surface: given one of your
own nouns and its id, return a `ModerationSubjectSnapshot` (subject +
content + attachments + context) using the SDK's own input types.
Everything else — resource ids, relations, digests, pseudonymous principal
refs, the identity binding proof, the pinned policy version, privacy terms,
the idempotency key, the envelope — is composed by `@crowdsource.you/core`.

A provider returns a DESCRIPTION and never an envelope. The dedup key is
computed over exactly the values the SDK derives, so an app that composed
its own envelope would be the reason two reporters about one post open two
cases. Adding a noun = one provider file + one line in
`subjects/registry.ts`; nothing in the outbox, delivery worker, webhook
receiver, decision worker or enforcement service changes.

`EvidenceSnapshotService` builds the SDK's `ReportInput`, not a Case
Envelope. Nothing the builder composes may vary between two deliveries of
the same report — ingress fingerprints the whole envelope to detect a
payload conflict, so an invented timestamp, a random id or an unsorted list
turns a legitimate outbox retry into a permanent 409, silently, days later,
as a report stuck in a queue. Hence: `submittedAt` is the report's own
`createdAt`, allegation codes are sorted, and resource order is positional.

## Media evidence

A reported post's media travels as `image`/`video` attachments whose
`AssetRef.fileId` is a copy the Mention APPLICATION owns — CrowdSource refuses
an evidence file unless the reporting application (or its organization's
account) owns it and it holds the declared SHA-256, and a post's media is its
author's. `services/moderation/reportEvidence.ts` has Oxy give the Mention
application its own `unlisted` file of the post file's bytes (`adoptAppFile`,
ADR 0043 stage 4b: the stored object is shared — nothing is downloaded or
uploaded again — and the copy outlives the author deleting theirs) and declares
the `sha256` Oxy reports for the copy, which is the source's. The copies are made once, at the report's
first delivery attempt, and stored in `moderation_report_evidence_files`;
every later attempt reads them back, because CrowdSource fingerprints the whole
envelope and a re-made copy would turn a retry into a permanent 409. The
digests are in the snapshot hash. An item with no Oxy file (a federated one the
cache never re-hosted), a withheld one, or one Oxy refuses to adopt (a 4xx:
gone, taken down, or private, which an `unlisted` copy would widen) is
stored with its reason and stays DECLARED in the subject's media summary only;
an Oxy outage throws and the outbox retries. Each copy is referenced as Oxy
entity `moderation_report` while its report exists, and by CrowdSource as its
`case` (see [Oxy Files](./oxy-files.md)).

**A report keeps the envelope it was first sent with.** Media evidence changed
the envelope (attachments, `evidenceAttachmentsSupported`, the media-only
subject's `evidenceAttached`), and a retry that differs from an earlier attempt
is a permanent 409. `reports.envelope_version` is decided once per report, at
its first delivery attempt under this code, from durable state
(`resolveReportEnvelopeVersion`): a report that already carries a delivery
failure, a receipt, or an outbox attempt beyond the current one was attempted
before evidence existed and stays on version `1` (the old envelope, field for
field); every other report is `2`. Never decided from deploy time.

## Ethos

Ethos by Oxy is the standing an account earns across the Oxy ecosystem; Mention
and the other Oxy apps and services use it. CrowdSource is the one Ethos backend,
reached only through `client.ethos` in `@crowdsource.you/core`. An application says which action
happened and shows evidence, never points. It is off there (no
`ethos_settings` row), so every write and every balance read answers `503`.
Oxy Trust is still the live store, and Mention has never written to it directly.

**Sent: the identity binding.** `packages/backend/src/middleware/ethosIdentityBinding.ts` calls
`bindIdentity` for a signed-in person on the authenticated API, with their own
verified bearer. No deduction can follow from an action older than that proof.
Nothing is stored: a binding is sent again on a later request after a day, and a
`429`, `503` or outage pauses all of them for five minutes.

**Not sent yet:**

- `endorsement_received`. Mention sends list and starter-pack membership to Oxy
  (`EndorsementSignalService`), and Oxy decides eligibility and pays it in Oxy
  Trust. Reporting it from here as well would pay twice after the cutover: Oxy
  keys the award `endorsement:<sha256>`, which the SDK's `sourceEventId` cannot
  carry (no `:`), and its rows name no actor, so CrowdSource's once-per-endorser
  limit does not see them. It moves when Oxy stops awarding it and CrowdSource
  can match those rows.
- `content_published`, `content_commented`, `content_shared`,
  `report_confirmed`, `report_bad_faith` and `content_breach_*`. They exist only
  in catalog v5, which has no effective date; the catalog in force refuses them.
  A deduction also needs a final 3-of-5 decision from at least five jurors.

**Read: search visibility.** `services/accounts/ethosStanding.ts` asks CrowdSource
(`client.ethos.balanceOf`, as Mention's service identity: a first-party read needs no
purpose and no consent) whether an account's total is below zero. Below zero, its
profile and post pages are served `noindex` with an `X-Robots-Tag: noindex` header,
and the sitemaps and the post lists a page links leave it out ([SEO](./seo.md#eligibility)).
The switch is CrowdSource's `active` field, not a Mention setting: while scoring is off
the read answers `503`, nobody has a verdict, and nothing changes. Any failed read is no
verdict, so the account stays indexable, and pauses every read for five minutes; a
verdict is kept for five minutes, so a recovered account is indexable again without
anything stored per account. Federated accounts have no Ethos and are never read.

**Still read from Oxy** until scoring is active:

| Read                                                                                           | Used for                          |
| ---------------------------------------------------------------------------------------------- | --------------------------------- |
| `trustScore` in `services/accounts/goldEthosCheck.ts`                                          | The Plus gold check               |
| `ethosTotal` in `services/accounts/publicEthosTotal.ts`                                        | The profile's Ethos figure        |
| `trustScore`, `ethosTier` in `services/posts/postHydration/userSummaries.ts`                   | Badges beside names; feed ranking |
| `oxyServices.ethos.rules()` in `packages/frontend/components/Trust/TrustInfoDialogContent.tsx` | The "what earns Ethos" explainer  |

## Known gaps (deliberate, not oversights)

- **Mention only SENDS FOR REVIEW the objects it owns — `post`, `comment`,
  `user` — but it ACCEPTS every type in the enum.** Two questions, two
  authorities, and conflating them was tried and reverted: `ReportedType` is
  the API contract, `subjects/registry.ts` decides delivery. A type with a
  provider gets a `ModerationOutbox` row in the intake transaction and
  `localStatus: 'queued'`; a type without one is stored at
  `localStatus: 'received'` with `localStatusReason` saying why, and no
  outbox row is created at all. `POST /reports` only 400s a type the enum
  has never heard of.
  - Gating the route on the registry would make adopting CrowdSource a
    breaking change for every report surface an app has not yet wired up.
    Incremental adoption, one subject type at a time, is the property the
    other apps (Mercaria, Homiio, Allo, Noted, Moovo, Alia, Syra) need.
  - A live room has no provider, and would not gain one by trying harder:
    Mention owns the room experience but persists no Room document, so
    "pin the exact version reported" has nothing to pin short of capturing
    audio. `applicationId` comes off the credential, so the case would
    open in Mention's tenant naming an object only Syra can enforce
    against, and Syra reporting the same room under its own credential
    gets a different dedup key — two cases, two juries, two consequences.
  - A `received` report is a receipt for work nobody does.
    `reconcileModerationReports` COUNTS them (`localOnly`) and must never
    re-queue one — the sweep's `$in` is `['queued','delivery_failed']` and
    adding `'received'` sends every local-only report to the dead-letter
    queue.
- **A restricted post is invisible to everyone but its author.** There is
  no author-facing "your post was removed" surface yet; build one before
  `automatic` mode is enabled for real.

## Environment

```
CROWDSOURCE_BASE_URL=               # optional; the SDK defaults to the one deployment
CROWDSOURCE_WEBHOOK_SECRET=
CROWDSOURCE_WEBHOOK_SECRET_PREVIOUS=   # both accepted during a rotation
CROWDSOURCE_OUTBOX_BATCH_SIZE=50
CROWDSOURCE_OUTBOX_POLL_INTERVAL_MS=5000
CROWDSOURCE_ENFORCEMENT_MODE=observe
```

There is no `CROWDSOURCE_ENABLED` and no `CROWDSOURCE_SERVICE_KEY`. Mention is
one of Oxy's own services: it presents the Oxy service token its infrastructure
already issues, and CrowdSource resolves the tenant from the Oxy application that
token names ([oxy ADR 0026][adr-0026]). There is no key to hold, so the only
thing a flag could still mean is "can this process authenticate" — which is a
fact about where it runs, not something to type. `crowdSourceClient.ts` answers
it through the shared workload provider: ECS task roles and local temporary
AWS role/SSO credentials attest at Oxy. Customer API keys are not an own-service
fallback; see [the migration ledger](./first-party-platform.md).

`applicationId` is absent for the reason it always was: the application is
whatever the identity resolves to, and a variable holding it could only ever
disagree. The client asks `GET /v1/applications/me` once and remembers.

The webhook secret stays, and is the one thing here that is genuinely
configuration: CrowdSource issues it per endpoint to sign what it sends back. It
is not an identity, nothing authenticates with it, and it gates only the
DELIVERY loop — a report that leaves with no way to verify the decision coming
back is worse than one held locally.

[adr-0026]: https://github.com/OxyHQ/oxy/blob/main/docs/adr/0026-first-party-services-authenticate-as-workloads.md

## Lifecycle

- `moderationOutboxDispatcher` starts on EVERY task (`server.ts`, next to
  `engagementOutboxDispatcher`): claims are `SELECT ... FOR UPDATE SKIP
  LOCKED` over Postgres, so N tasks share the work and a dead task's
  expired lease is reclaimed. No-ops where the deployment cannot deliver —
  the LOOP is gated, never the durable record, so reports taken while it
  could not deliver go out once it can.
- `moderationReconciliationJob` is leader-gated, 15-minute sweep: re-derives
  a missing delivery event with the same deterministic id, COUNTS
  dead-lettered ones (re-queueing would spin) and counts cases gone quiet.
- The webhook dedupe store is Postgres-backed
  (`services/moderation/moderationEventStore.ts`) because Mention runs
  several ECS tasks; the SDK's in-process default would dedupe only the
  instance that received both copies of a redelivery. `moderation_events.id`
  IS the webhook event id.
- **The webhook route MUST stay mounted before `express.json()`** — its
  signature covers the raw request bytes, so a body parser ahead of it
  would consume them first. Guarded by a test in `appFactory.test.ts`.

## Switching it on

Done for production on 2026-09-18, and recorded here because the steps are the
ones any other Oxy app repeats — and because two of them are facts about the
world that no code in this repository states.

1. **Mention is bound to its CrowdSource tenant.** One row, written by a one-off
   ECS task inside the VPC; no console click, no credential, nothing to store:

   ```
   aws ecs run-task --cluster oxy-cluster --task-definition oxy-crowdsource \
     --launch-type FARGATE --region us-west-2 \
     --network-configuration '<the crowdsource service's own subnets and security group>' \
     --overrides '{"containerOverrides":[{"name":"crowdsource","command":[
       "bun","packages/backend/dist/scripts/bootstrapFirstParty.js",
       "--name","Mention","--oxy-application-id","6a2f851751b784a86fd0e916"]}]}'
   ```

   Oxy application `6a2f851751b784a86fd0e916` is now CrowdSource application
   `app_61e5372b942a493c94904a7d697c942b` in organization
   `org_d7139127ac384a1da3963564cb592549`. None of those are secrets — the
   application id travels in every report envelope.

   The task is idempotent: it reuses the `oxy` organization and an existing
   binding, and refuses only when that Oxy application is already bound to a
   DIFFERENT CrowdSource application, which would move a tenant's data out from
   under the service that owns it. Until the row exists, Mention's token
   authenticates nothing — proving what you are is not the same as being one of
   ours.

   Scopes are not part of this step. A first-party service holds every scope an
   application credential may hold and no privileged one; there is nothing to
   tick.

2. **The webhook endpoint is registered**, `whe_a40f9039ff49455e89db4afb4a1173bd`
   at `https://api.mention.earth/webhooks/crowdsource`, subscribed to
   `case.decided`, `decision.corrected`, `appeal.decided` and
   `community_note.status_changed` — exactly the four this repository handles.
   Its secret is `/oxy/mention/CROWDSOURCE_WEBHOOK_SECRET` (SSM `SecureString`,
   `us-west-2`), and `deploy-aws.yml` names that parameter in
   `TASK_SECRET_OVERRIDES_JSON` so every revision carries it.

   CrowdSource shows a webhook secret **once**, at registration. If it is ever
   lost, `POST /v1/webhook-endpoints/{id}/rotate-secret` mints a new one with an
   overlap; there is no way to read the current one back, deliberately.

3. **Verify** without waiting for a report:
   `GET /api/community-notes/availability` answers `{"enabled":true}` once the
   client builds, and the boot log carries `[CrowdSource] client ready` with the
   application id the binding resolved to. A deployment that can mint a token but
   was never bound logs `client built but the tenant did not resolve` instead,
   which is the failure that step exists to catch.

   The binding itself can be checked from anywhere with a Mention service token:

   ```
   curl -H "Authorization: Bearer <an oxy service token for Mention>" \
     https://api.crowdsource.oxy.so/v1/applications/me
   ```

Community notes need only step 1: they are a request and its answer, with no
webhook in the path. Reports wait for step 2 — and the backlog goes out on the
first tick after it, which on a deployment that has been taking reports for a
while is not a small number of deliveries.

Leave enforcement in `observe` until the author-facing "your post was restricted"
surface exists — see the gaps above.
