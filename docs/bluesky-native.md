# Native Bluesky output

Design for publishing Mention accounts on Bluesky (AT Protocol) from our own
infrastructure, the way Mention already publishes them on the fediverse
(ActivityPub). Status: **design, approved 2026-12-13, not built yet**. Nothing here runs until
the steps in [Rollout](#rollout) ship one by one.

Binding requirements (the owner's spec, 2026-12-13):

- Our own infrastructure only: no Bridgy Fed, no third-party bridge, nothing
  sent to brid.gy.
- Opt-in through the existing federation toggle. Turning it off deactivates the
  Bluesky account and deletes the repository.
- The official open-source PDS (`bluesky-social/pds`) on a host under
  mention.org, registered with the relay (`com.atproto.sync.requestCrawl` to
  bsky.network).
- One `did:plc` per user. Keys stored encrypted, the rotation key held by Oxy.
  The did:web-with-path seam in Oxy (`ATPROTO_BRIDGE_ENABLED`) is removed:
  Bluesky does not accept a did:web with a path.
- Handles `<username>.mention.earth`. mention.earth serves nothing else.
- Outbound: posts (create, edit, delete), profile, follows, likes, reposts.
- Inbound: replies, likes, follows and mentions from Bluesky become Mention
  notifications, through the existing ingestion ([bluesky-ingestion](./bluesky-ingestion.md)).
- No new production environment variable except real secrets, each with the
  owner's OK.

**Done** means, for a test user: `com.atproto.identity.resolveHandle` on
`public.api.bsky.app` returns the user's DID, the profile and new posts show on
bsky.app, and a reply written on Bluesky reaches Mention.

## What exists today

- **Reading Bluesky** is built: the `atproto` connector, the AppView client,
  Jetstream with post, like, repost and follow handlers
  ([bluesky-ingestion](./bluesky-ingestion.md)). It writes nothing anywhere.
- **The outbound seam** is built: every local action becomes a
  `LocalNetworkEvent` (`post.create`, `post.update`, `post.delete`, `post.boost`,
  `post.unboost`, `post.like`, `post.unlike`, `actor.update`, `follow.add`,
  `follow.remove`) that `ConnectorRegistry` hands to every enabled connector,
  after the publication policy, the closed-audience check and the
  `fediverseSharing` consent (`services/federation/fediverseSharing.ts`).
  `AtprotoConnector.deliver` ignores all of them except follows, which it
  records as local subscriptions.
- **The toggle** is Oxy's `fediverseSharing` on the user. Absent means on. The
  app calls `POST /federation/sharing-changed`, which on a change to off queues
  `runSharingCleanup` (ActivityPub `Delete(actor)` and follower teardown).
- **Oxy's did:web seam**: Oxy's DID service adds an `#atproto_pds` service and a
  `Multikey` method to `did:web:oxy.so:u:<id>` when `ATPROTO_BRIDGE_ENABLED` and
  `ATPROTO_PDS_ENDPOINT` are set. Neither is set in production (no trace in
  oxy-infra), so the seam has never run. Bluesky only accepts `did:web` on a bare
  hostname, so it cannot work.

## Architecture

```text
            Mention backend (ECS "mention")                    Oxy API
  local action ─► ConnectorRegistry ─► AtprotoConnector        ├─ rotation key per user (sealed)
                                         │ enqueue             ├─ signs PLC operations (recovery)
                                         ▼                     └─ resolves our DIDs to local users
                               atproto-repo-writes queue
                               (one repo at a time)
                                         │ XRPC, internal address
                                         ▼
                        PDS (ECS "mention-pds", pds.mention.org)
                        SQLite on EBS · blobs in S3 · snapshots
                                         │ subscribeRepos
                                         ▼
                        relay bsky.network ─► AppView ─► bsky.app
                                         │
                        Jetstream ◄──────┘
                            │ replies, likes, reposts, follows, mentions
                            ▼                                   of OUR DIDs
            Mention backend (scheduler leader) ─► posts, interactions, notifications

  <handle>.mention.earth ─► Cloudflare ─► edge ALB rule (priority 145) ─► Mention backend
      /.well-known/atproto-did → the DID (text/plain); anything else → 301 mention.org/@<username>
```

Mention owns the mapping (which user has which DID, handle and records); the
PDS owns repositories and signs commits; Oxy owns the identity's root of trust
(the rotation key).

## The PDS

The official image `ghcr.io/bluesky-social/pds` (amd64 and arm64), pinned by
digest and mirrored to ECR like every other image (oxy-infra runbook 46-ecr).
It stores accounts and repositories in SQLite files under its data directory
(one `account.sqlite`, `sequencer.sqlite`, `did_cache.sqlite`, and one store per
account). SQLite cannot live on a network file system, and the distribution
PDS has no Postgres option, so storage is a block volume.

**Service** `mention-pds`, in oxy-infra:

- One task, never two: SQLite has one writer. Deployment `minimumHealthyPercent
  0`, `maximumPercent 100` (the old task stops before the new one starts; a
  deploy is a few seconds of downtime, which the relay rides out with its
  cursor).
- Its own capacity: an Auto Scaling group of exactly one small arm64 instance
  (t4g.small) in one Availability Zone, joined to the cluster with an attribute
  the task is constrained to. At boot the instance attaches a fixed, tagged gp3
  volume (encrypted, 50 GB to start) from the same zone and mounts it before
  the ECS agent starts. The task mounts it as `/pds`. A replaced instance gets
  the same volume back.
- **Blobs in S3**, not on the volume: `PDS_BLOBSTORE_S3_BUCKET` on a private
  bucket (`oxy-mention-pds-blobs-usw2`, versioned, public access blocked, SSE),
  reached with the task role. No access keys.
- **Backups**: Data Lifecycle Manager snapshots of the volume every hour (kept
  48) and every day (kept 35); S3 versioning keeps replaced and deleted blobs
  35 days. A restore is a volume from a snapshot plus the relay resync step of
  the PDS README (raise `repo_seq` above the relay's last cursor), written down
  in a new oxy-infra runbook before launch.
- **Public host** `pds.mention.org`: Cloudflare-proxied, a module `edge` rule on
  the edge ALB with its own certificate, as every proxied API host. The relay's
  `subscribeRepos` WebSocket and the AppView's `getRecord`/`getBlob` reads come
  through it; a Cloudflare WAF skip rule for this host keeps bot challenges off
  them. A fixed-response 404 rule ahead of it closes
  `/xrpc/com.atproto.admin.*`, `com.atproto.server.createInviteCode(s)` and
  `com.atproto.server.createAccount` to the internet.
- **Internal address**: Mention reaches the PDS through Cloud Map
  (`service-discovery.tf`), plain HTTP inside the VPC. Admin calls never leave
  the VPC.

**PDS configuration** (task definition, non-secret): `PDS_HOSTNAME=pds.mention.org`,
`PDS_SERVICE_HANDLE_DOMAINS=.pds.mention.org` (see [Handles](#handles)),
`PDS_INVITE_REQUIRED=true`, `PDS_DATA_DIRECTORY=/pds`, the S3 bucket and region,
`PDS_CRAWLERS=https://bsky.network` (the PDS then calls `requestCrawl` by
itself), and the AppView, PLC and report-service defaults. No SMTP: the PDS
never sends mail.

**PDS secrets** (SSM `/oxy/mention-pds/*`): `PDS_JWT_SECRET`,
`PDS_ADMIN_PASSWORD`, `PDS_PLC_ROTATION_KEY_K256_PRIVATE_KEY_HEX`. The PDS will
not start without them.

**Invites stay required.** A PDS without invites is found by spammers, and the
relay throttles or blocks a host whose account count grows abnormally. Only
Mention creates accounts: it mints a single-use code with the admin password
(`com.atproto.server.createInviteCode`, `useCount: 1`) right before each
`createAccount`.

**Relay limits.** The relay throttles new hosts that grow fast. The test user
needs nothing special. Before turning on every account, we ask Bluesky (the
PDS admins' channel) to raise the host's limits for pds.mention.org, and
account creation is paced ([Enrollment](#enrollment-the-only-switch)).

Cost: one t4g.small, 50 GB gp3, snapshots and S3; about 30 USD a month at the
start.

## Identity

### Who holds which key

| Key                                        | Held by | Stored                                                                                      | Used for                                                                                            |
| ------------------------------------------ | ------- | ------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| Rotation key, per user (`rotationKeys[0]`) | Oxy     | Oxy Postgres, sealed (AES-256-GCM, a key-encryption key, the row's identity as AAD)         | Recovery: re-enabling on the same DID, moving PDS, replacing a lost PDS key, tombstoning on erasure |
| PDS rotation key (`rotationKeys[1]`)       | the PDS | SSM secret                                                                                  | Routine PLC updates the PDS makes itself (handle changes)                                           |
| Repository signing key, per user           | the PDS | its data volume (encrypted EBS, encrypted snapshots)                                        | Signing every commit                                                                                |
| Account password, per user                 | nobody  | not stored: derived (HKDF over `MENTION_PRIVATE_KEY`, label `atproto-pds-account`, the DID) | `createSession` for repository writes                                                               |

The signing key has to live in the PDS: the official PDS signs every commit
itself and cannot use an external signer. It is encrypted at rest with the
volume. Oxy's key outranks the PDS's (`rotationKeys[0]`), so within PLC's
72-hour window Oxy can undo any operation the PDS key signs, and at any time it
can point the DID at another signing key or PDS.

The account password is derived, not stored, so a database dump opens nothing.
If `MENTION_PRIVATE_KEY` is ever rotated, a failed login resets the password
through `com.atproto.admin.updateAccountPassword` to the new derived value.

### Creating an account

An account is created for a user who is **enrolled**: a row in
`atproto_accounts` (status `provisioning`), see [Enrollment](#enrollment-the-only-switch).
One job per user, idempotent on `atproto_accounts.oxy_user_id`.

1. Enrollment claims the handle (`atproto_accounts`, status `provisioning`).
2. Mention asks Oxy for the user's rotation key: Oxy creates it once
   (secp256k1), seals it and returns the public `did:key`.
3. Mention mints an invite and calls `com.atproto.server.createAccount` with a
   provisional handle `p<12 base32>.pds.mention.org`, a synthetic address
   `<oxyUserId>@accounts.pds.mention.org` (never mailed), the derived password,
   and `recoveryKey` = Oxy's key. The PDS writes the PLC genesis with
   `rotationKeys: [oxyKey, pdsKey]`, its own signing key and
   `atproto_pds: https://pds.mention.org`.
4. Mention stores the DID. The edge now answers
   `<handle>.mention.earth/.well-known/atproto-did` with it.
5. Mention calls `com.atproto.admin.updateAccountHandle(did, <handle>.mention.earth)`.
   The PDS resolves the handle (step 4), signs the PLC update with its key and
   emits `#identity`. Status `active`.
6. Mention reports `{ did, handle }` to Oxy. Oxy checks the DID document
   (`rotationKeys[0]` is its key, the PDS is ours) and from then on resolves the
   DID to the local user, so the ingestion never mints a remote twin.
7. Mention writes the profile record, then the [history](#history).

Why a provisional handle: the PDS limits handles on its own service domains to
3 to 18 characters, and refuses a non-service handle before the account exists.
mention.earth is therefore not a PDS service domain: `<username>.mention.earth`
is verified like a custom domain (no length limit beyond DNS's 63), after the
DID exists.

### Re-enabling after the toggle was off

The repository was deleted, but the DID survives in PLC, and every Bluesky
follow of it is a record in the follower's repository that points at the DID.
Re-enabling on the same DID brings those follows back. The PDS can only create
an account on an existing DID through the migration path, which needs a
service-auth token signed by the DID's current signing key:

1. Mention generates an ephemeral key in memory; Oxy signs a PLC operation that
   makes it the signing key.
2. Mention signs the service-auth token with it and calls `createAccount` with
   `did` (the account is created deactivated).
3. Oxy signs a PLC operation with the PDS's recommended credentials
   (`com.atproto.identity.getRecommendedDidCredentials`).
4. Mention calls `com.atproto.server.activateAccount`.

### Erasure

When the Oxy account is erased ([account-erasure](./account-erasure.md)), the
PDS account is deleted and Oxy tombstones the DID with its rotation key. Unlike
the toggle, this is final.

### The Oxy contract (a change; needs approval)

Oxy, first-party for Mention's workload identity (`actingFor` the person, oxy
ADR 0066), no scopes:

- `POST /federation/atproto/identities/:userId/rotation-key` returns
  `{ rotationKey }` (a `did:key`), creating and sealing it once.
- `PUT /federation/atproto/identities/:userId` with `{ did, handle }`: Oxy
  verifies the PLC document and records it. `/federation/identities/resolve`
  answers that DID with the local user.
- `POST /federation/atproto/identities/:userId/plc-operation` with
  `{ signingKey?, handle?, pds? }` or `{ tombstone: true }`: Oxy builds the
  operation from the DID's last one, refuses a PDS other than ours or a handle
  outside mention.earth, signs it with the rotation key and submits it to
  plc.directory.
- Removed: the did:web seam (its constants, the `#atproto_pds` service and
  `#atproto` method of Oxy's DID documents, their tests; OxyHQ/oxy#2644). The civic
  `did:web:oxy.so:u:<id>` document stays as it is.

New table in Oxy: `atproto_identities` (user id, DID, handle, rotation public
key, sealed rotation private key, status, timestamps).

## Handles

`<label>.mention.earth`, the label derived from the Oxy username, which is
`[A-Za-z0-9]+([-_][A-Za-z0-9]+)*`:

1. Lower-case it and replace `_` with `-`. The username pattern already rules
   out leading, trailing or doubled separators, so the result is a valid DNS
   label (at most 63 characters, checked).
2. Reserved labels are never given out: the hosts mention.earth already uses
   (`www`, `api`, `mcp`, `cloud`, `shell`) and a short list (`pds`, `admin`,
   `mail`, `support`, `help`, `status`, `about`, `bsky`, `atproto`). `mention`
   is not reserved: the official `@mention` account is the service, no host
   of that name exists, and `mention.mention.earth` is its handle.
3. Collisions: `a_b` and `a-b`, or two usernames that differ only by case,
   reach the same label. The first account to claim it keeps it; the next gets
   `<label>-2`, then `-3`. `atproto_accounts.handle` is unique, so two racing
   claims cannot both win.
4. A username change derives a new label, updates the handle through the admin
   API and moves the mapping in one transaction. The old handle stops answering
   at once.

## The edge (mention.earth)

Decision 2026-12-13: mention.org is official for everything; mention.earth
exists only for these handles. Apex and `www` keep their 301 to mention.org
(another workstream owns those and the rest of the mention.earth cleanup).

- **DNS**: a proxied wildcard `*.mention.earth` in the Cloudflare zone, pointing
  at the edge ALB. Existing explicit records (`api`, `mcp`, `cloud`, `shell`,
  `www`) keep precedence over the wildcard.
- **TLS**: Cloudflare's universal certificate already covers `*.mention.earth`
  at the edge. Toward the origin, a wildcard ACM certificate `*.mention.earth`
  (DNS-validated in the zone) is added to `local.edge_certificates`.
- **ALB rule**: host `*.mention.earth`, priority **145**, forwarding to
  Mention's edge target group. Numbers above 140 are evaluated after
  `mcp.mention.earth` (140) and Mention's own hosts (50), so those keep working;
  the wildcard only takes what nothing else claims. 145 is free (130, 140, 155,
  160 and 190 are taken).
- **Handler**: a middleware at the top of Mention's app, before every route,
  that takes any request whose host is `<label>.mention.earth` (a single label,
  not a reserved one) and answers it alone:
  - `GET /.well-known/atproto-did`: the DID as `text/plain` when the label
    belongs to an active account, else 404. `Cache-Control: public, max-age=300`.
  - Any other path or method: 301 to `https://mention.org/@<username>`, or to
    `https://mention.org/` for a label nobody holds.

  No API, page or asset is ever served on a handle host. A WAF skip rule for
  `/.well-known/atproto-did` on the zone keeps Cloudflare's bot challenges off
  Bluesky's resolvers.

## Outbound

`AtprotoConnector.deliver` stops ignoring local events. For a user with an
active account it enqueues a write on `atproto-repo-writes` (BullMQ); for
anyone else it does nothing, so the code is inert until an account exists. The
connector registry's gates (publication policy, closed
audience, `fediverseSharing`, no `direct` posts) are unchanged and apply first.
Writes of one repository run one at a time (the job id carries the DID), with
retries and a backoff that respects the PDS's `429`. Access tokens are cached in
Redis until they expire (the PDS limits `createSession` per account). Every
write is idempotent on `atproto_records`.

| Mention           | Bluesky record                                 | Notes                                                                                                                                                                  |
| ----------------- | ---------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Post created      | `app.bsky.feed.post`                           | rkey a TID; `createdAt` the post's time; `langs` from the post's language                                                                                              |
| Post edited       | the same record, `putRecord` with `swapRecord` | Bluesky's app has no edits; whether the AppView shows the new text is checked on the test user                                                                         |
| Post deleted      | `deleteRecord`                                 | Also when the post stops being public                                                                                                                                  |
| Reply             | `reply: { root, parent }` strong refs          | Only when the parent has a record (ours, or a Bluesky post). Otherwise nothing is written, the ActivityPub rule: a chain stops at the first entry that does not go out |
| Quote             | `app.bsky.embed.record` (or `recordWithMedia`) | Same condition on the quoted post                                                                                                                                      |
| Boost             | `app.bsky.feed.repost`                         | Subject must have a record; CID read with `getPosts`                                                                                                                   |
| Unboost           | delete the repost                              |                                                                                                                                                                        |
| Like / unlike     | `app.bsky.feed.like` / delete                  | Same condition                                                                                                                                                         |
| Follow / unfollow | `app.bsky.graph.follow` / delete               | When the target has a DID: a Bluesky account, or later a Mention user with an account (phase 2)                                                                        |
| Profile update    | `app.bsky.actor.profile` (`self`)              | displayName (64 graphemes), description (256), avatar and banner as blobs; `pinnedPost` when the pin has a record                                                      |

**Text and facets.** Text is rendered from the post's content as it is for
ActivityPub, then:

- Mentions: a `#mention` facet with the DID for a Bluesky account or a Mention
  user with an account; anything else stays plain text.
- Links: `#link` facets. Hashtags: `#tag` facets.
- Offsets are UTF-8 byte offsets.
- Over 300 graphemes the text is cut at a word boundary and ends with `…` and
  a link to the post on mention.org.

**Link back to mention.org.** Owner decision: the link is added whenever the
record cannot carry the whole post (text cut, a poll, more than four images, a video, an unsupported attachment), and the profile
description ends with `mention.org/@<username>`. A post that fits is published
as written.

**Media.** Up to four images as `app.bsky.embed.images`, each uploaded with
`uploadBlob` from the stored original, re-encoded under the 1,000,000-byte limit
when needed, with alt text and aspect ratio. A post with no images and a link
card gets `app.bsky.embed.external` with its thumbnail as a blob. Video is not
in the first version (the link back covers it).

**Labels.** A post marked sensitive carries self-labels
(`com.atproto.label.defs#selfLabels`), mapped from Mention's content warning.

### History

Owner decision: when an account is created, its recent posts are published
too. The bound is the smaller of **the last 30 days and the last 50 posts**:
the newest 50 public posts of the last 30 days, through the same publication
filters as a live post (`filterFederatablePosts`). They are written **oldest
first**, on the same per-repository queue as live writes and after the profile,
so a live post made meanwhile is never held behind a long history. Each keeps
its original `createdAt`. The AppView sorts a post by the earlier of
`createdAt` and the time it indexed it, so a backdated post lands at its own
date instead of at the top of followers' timelines; bsky.app marks posts
indexed long after their `createdAt` as archived. A reply in the history is
written only when its parent is (the same chain rule).

## Inbound

Jetstream already receives every post, like, repost and follow on the network.
What changes is the filter, not the connection: a commit is ours when its
subject is one of our DIDs. The set of our active DIDs is held in memory and
re-read every minute and on every account change, like the known-accounts set.

- **Our own commits are skipped.** Every write we make comes back on the
  stream; a commit whose author is our DID is never imported.
- **Reply** (parent or root on our DID) and **mention** (a `#mention` facet with
  our DID) and **quote**: the post is imported by its AT-URI through the existing
  `importPostsByUri`, whose parent and quote lookup learns to resolve an AT-URI
  of our records to the local post (`atproto_records`). Then the same
  notifications as an ActivityPub reply, mention or quote
  (`createPostAuthorNotifications`, `createMentionNotifications`).
- **Like** and **repost** of our record: stored on the local post under the
  record's AT-URI, as the existing handlers do for stored posts, plus the
  like/boost notification. Unlike and unrepost remove them by record.
- **Follow** of our DID: the follower's profile is resolved (Oxy mints or finds
  its identity), the inbound follow is stored with the follow record's AT-URI,
  the Oxy edge is written as for an ActivityPub `Follow`, and the user is
  notified. An unfollow removes it by record.

Interacting with our content is what lets a stranger's actor be created here,
the same rule as an inbound ActivityPub activity. Blocks, the domain policy and
Bluesky's moderation labels apply as they do for every import.

## The toggle

Copy (English; the 14 other locales translated in the same pull request). The
privacy policy is updated by Legan before the copy ships.

- `fediverse.settings.description`: "Share your profile and posts on the
  fediverse and Bluesky"
- `fediverse.settings.share`: "Share to the fediverse and Bluesky"
- `fediverse.sheet.step2.body`: adds "On Bluesky your profile is
  @username.mention.earth."
- `fediverse.sheet.step3.body` and `fediverse.settings.disableConfirm.message`:
  "Your Bluesky account and its posts are deleted." next to the existing
  fediverse sentence.

Lifecycle:

- **On**, including never changed (absent means on, as for ActivityPub; owner
  decision): once enrollment is open to everyone, the account is created at the
  user's first outbound event or by the paced launch enrollment.
- **Off**: `sharing-changed` already queues the cleanup job; it gains an
  atproto step. `com.atproto.admin.updateSubjectStatus` deactivates the account
  (Bluesky hides it at once), then `com.atproto.admin.deleteAccount` deletes the
  repository and its blobs. The DID and Oxy's rotation key stay, for a later
  re-enable. Status `deleted`; the handle stops answering.
- **On again**: [Re-enabling](#re-enabling-after-the-toggle-was-off).

## Data model (migration; shown before it is written)

Mention, one migration, two new empty tables (pre-deploy phase):

```sql
CREATE TABLE atproto_accounts (
  oxy_user_id text PRIMARY KEY,
  did         text UNIQUE,
  handle      text NOT NULL UNIQUE,
  username    text NOT NULL,
  status      text NOT NULL CHECK (status IN ('provisioning','active','deactivated','deleted')),
  last_error  text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE atproto_records (
  oxy_user_id text NOT NULL REFERENCES atproto_accounts (oxy_user_id) ON DELETE CASCADE,
  collection  text NOT NULL,
  subject     text NOT NULL,  -- local post id, or the liked/reposted/followed subject
  rkey        text NOT NULL,
  uri         text NOT NULL UNIQUE,
  cid         text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (oxy_user_id, collection, subject)
);
```

Inbound follows use the existing `federated_follows` (network `atproto`, the
follow record's AT-URI as its activity id).

Oxy: `atproto_identities`, in its own migration with the contract change.

## Configuration and secrets

No new environment variable except the secrets below. Nothing about the
rollout is configuration.

### Enrollment: the only switch

- **Outbound and inbound act only for accounts that exist.** A user without an
  `active` row in `atproto_accounts` gets nothing written, and Jetstream's
  filter matches nothing while the set of our DIDs is empty. Merged and
  deployed, the code is inert.
- **An account exists only once its user is enrolled** (a `provisioning` row).
  Until the bulk launch the only way to enroll is the one-shot
  `enrollBlueskyAccounts` script (dry run by default, explicit usernames),
  dispatched like the other `run-*` one-shots. That is how the test user starts.
- **The bulk launch is one constant in code**,
  `ENROLL_EVERY_SHARING_ACCOUNT` (in the atproto connector's PDS settings),
  `false` until the launch pull request. With it `true`, the scheduler leader
  enrolls sharing users at a paced rate (a code constant, sized to the limits
  Bluesky grants the host) and a sharing user's first outbound event enrolls
  them.
- **Rollback** is the same constant set back to `false` plus the deactivation
  script: no deploy-time variable either way.

The hosts (`https://pds.mention.org`, the Cloud Map name, `mention.earth`,
`pds.mention.org` for provisional handles) are code constants in the same
module, as the AppView and PLC hosts already are.

Secrets (approved by the owner, 2026-12-13):

| Secret                                                                              | Where                                                              | Why it cannot be avoided                                                                             |
| ----------------------------------------------------------------------------------- | ------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------- |
| `ATPROTO_KEY_ENCRYPTION_KEY`                                                        | oxy-api, SSM `/oxy/oxy-api/`                                       | Seals the rotation keys. Dedicated, so rotating Oxy's general server key never touches identity keys |
| `PDS_JWT_SECRET`, `PDS_ADMIN_PASSWORD`, `PDS_PLC_ROTATION_KEY_K256_PRIVATE_KEY_HEX` | the new `mention-pds` service                                      | The official PDS will not start without them                                                         |
| `ATPROTO_PDS_ADMIN_PASSWORD`                                                        | Mention, bound from the same SSM parameter as `PDS_ADMIN_PASSWORD` | Invites, handle updates, deactivation and deletion are admin calls                                   |

The PDS's non-secret settings are its task definition's environment, declared
in Terraform: the official image is configured only that way.

## Rollout

Each step is a pull request in English, merged only on green CI. The owner
approved the plan on 2026-12-13 (the Oxy contract, the two Mention tables, the
secrets, the Terraform through CI); each risky step is still reported as it
lands.

1. This design.
2. Oxy: remove the did:web seam. It never ran in production, so nothing
   observable changes.
3. Mention, inert: the two tables, handle derivation, PDS client, account
   lifecycle, record mapping, history, the write queue, the edge middleware, the
   inbound filters and the enrollment script. Nothing is enrolled, so nothing
   acts. The edge middleware only answers hosts no DNS sends yet.
4. Oxy: `atproto_identities`, the three endpoints, DID resolution to the local
   user, the key-encryption secret.
5. oxy-infra: S3 bucket, volume, capacity, ECR mirror,
   the `mention-pds` service, Cloud Map, `pds.mention.org` (certificate, DNS,
   edge rule and admin block), SSM parameters, snapshots, Mention's admin
   password binding, and a runbook. Then `*.mention.earth`: wildcard
   certificate, wildcard DNS, rule 145. Applied only through the
   `Terraform (us-west-2)` workflow.
6. PDS up: `/xrpc/_health`, `com.atproto.sync.requestCrawl` to bsky.network,
   `goat relay host status pds.mention.org`.
7. Enroll the test user with the one-shot.
8. Verify the done criteria (below).
9. Privacy policy (Legan), the toggle copy, a request to Bluesky to raise the
   host's limits, then `ENROLL_EVERY_SHARING_ACCOUNT = true` with paced
   creation.

## Verification (the test user)

Not the owner's account. Which Mention test account, its toggle, and a Bluesky
account to reply from are chosen with the owner.

```bash
curl -s "https://<label>.mention.earth/.well-known/atproto-did"
curl -s "https://public.api.bsky.app/xrpc/com.atproto.identity.resolveHandle?handle=<label>.mention.earth"
curl -s "https://plc.directory/<did>/data"   # rotationKeys[0] is Oxy's, the PDS is pds.mention.org
```

Then: `bsky.app/profile/<label>.mention.earth` shows the profile; a new Mention
post shows there with its image and facets; a reply from the Bluesky account
appears in the Mention thread and in the test user's notifications. Also
checked: edit, delete, like, repost, follow both ways, and toggle off (the
profile disappears from bsky.app, the handle stops resolving).

## Rollback

- Stop enrolling: `ENROLL_EVERY_SHARING_ACCOUNT = false`. Existing accounts keep
  publishing.
- Hide everything on Bluesky: a script deactivates every account through the
  admin API (reversible with `activateAccount`).
- Remove: delete the accounts (as the toggle does), then the wildcard rule and
  DNS. DIDs and Oxy's rotation keys stay, so nothing is lost for a later return.
- The did:web seam removal needs no rollback: it never ran.

## Not in the first version

Video upload, blocks and mutes, lists, starter packs, direct messages, history
beyond the bound above, and Bluesky follows between two Mention users
(phase 2). Users cannot
sign in to their Bluesky account (they do not know its password); it is
Mention's mirror of them.

## Phase 2: moving an existing Bluesky account to Mention

Owner decision, 2026-12-13: a person who already proved they own a Bluesky
account (an Oxy linked account, network `atproto`) never gets a mention.earth
duplicate. Enrollment skips them (Oxy refuses their rotation key with 409
`linked_atproto_account`, oxy#2651; Mention records `linked_bluesky`). Instead
they can move that account to `pds.mention.org`, opt-in, keeping its DID, so
their followers, posts and likes stay theirs. Built after the done criteria for
new accounts pass.

### What the person sees

Settings → Federation: **Move your Bluesky account to Mention** (approved by the
owner). It is shown only to someone with a live `atproto` link and sharing on.
The screen names the account being moved, what happens (the account keeps its
followers and posts, and from then on Mention publishes for it), the one email
code their current provider sends, and the handle choice: keep their own
domain handle, or take `<label>.mention.earth`.

### The migration (the standard atproto account move)

The person authorizes Mention on their current PDS through atproto OAuth, with
the permissions the move needs (repository export, preferences, a service-auth
token and a PLC operation signature; `identity:*` in atproto's granular
permissions). Mention's backend then runs the steps as one resumable job, each
step idempotent and recorded in `atproto_accounts` (a `migrating` status):

1. **Key.** Oxy creates the person's rotation key for this migration (the route
   takes the linked DID and accepts only a DID that person has linked).
2. **Account on our PDS, deactivated.** The old PDS issues a service-auth token
   (`com.atproto.server.getServiceAuth`, audience `did:web:pds.mention.org`,
   method `com.atproto.server.createAccount`); our PDS creates the account on
   their DID with that token and a single-use invite.
3. **Data.** The repository as a CAR (`com.atproto.sync.getRepo` from the old PDS,
   `com.atproto.repo.importRepo` into ours), then every blob our PDS reports
   missing (`com.atproto.repo.listMissingBlobs`, `com.atproto.sync.getBlob`,
   `com.atproto.repo.uploadBlob`), then preferences
   (`app.bsky.actor.getPreferences` / `putPreferences`).
4. **Identity.** Our PDS recommends the new credentials
   (`com.atproto.identity.getRecommendedDidCredentials`). The rotation keys are
   **Oxy's key first**, then our PDS's, then the person's existing keys (so
   they keep the freedom to move again). The old PDS emails the person a code
   (`requestPlcOperationSignature`); they type it on the screen; the old PDS
   signs the operation (`signPlcOperation`) and our PDS submits it.
5. **Switch.** Our PDS activates the account (`activateAccount`); the old one
   is deactivated (`deactivateAccount`). Mention registers the DID with Oxy,
   whose check now also accepts a handle on the person's own domain for a
   migrated account.
6. **Handle.** Kept as is (their DNS or well-known record already names the
   DID), or moved to `<label>.mention.earth` through the handle host.

Until step 4 nothing visible changed: abandoning deletes the deactivated
account on our PDS and the old one keeps working. After step 4 the identity
points at Mention; going back is the same move in the other direction, which
the person's own rotation keys still allow.

### After the move

The account is a Mention account like the others: outbound writes into its
repository (no history backfill: the repository already holds its history),
and its DID joins the inbound set. Posts Mention imported earlier from that
Bluesky account belong to the federated shadow user Oxy holds for it; joining
them to the person's own profile is Oxy's identity merge, tracked separately.

### Not decided yet

- Whether the email code can be skipped when the old PDS is one the person
  controls (their own PDS with their own rotation key).
- Video blobs above our PDS's upload limit (50 MB): moved as they are, or left
  behind with a note.

## Decisions and open questions

Decided by the owner, 2026-12-13: every user with the toggle on gets an account,
including those who never changed it; creation is paced and the host's limits
are raised with Bluesky before the bulk launch; recent history is published
(the bound above); the dedicated key-encryption secret; no rollout variable;
the link back only when the record cannot carry the whole post; people with a
linked Bluesky account migrate it instead of getting a duplicate (phase 2). The
test user is the Oxy account `test`, sharing on.

Still open:

1. **The Bluesky account** that writes the test reply.
2. **Accounts Bridgy Fed already bridges** (people who opted in from the
   fediverse side) will have a twin on Bluesky. We do not contact brid.gy; those
   people can turn the bridge off themselves.
