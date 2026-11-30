# Leaving mention.earth

Owner decision, 2026-11-30: **mention.earth is not renewed and stops working about eight months
from now.** `docs/mention-org-domain-move.md` (the Phase 0-3 record, kept on its own branch)
assumed the opposite: that mention.earth keeps answering forever as the federation identity, `api.`,
`mcp.`, `cloud.` and `shell.`. That assumption is gone. This document replaces it: what depends on
mention.earth, what was verified in code, the order that is safe, and what has already shipped.

The exact expiry date is **not recorded yet** and every date below counts back from it. Fill it in
first (see [Owner steps](#owner-steps)).

## Why this cannot be a find-and-replace

Verified in `origin/main` on 2026-11-30:

- **The data model carries no identity.** `federated_follows` is keyed by local user and remote
  actor URI, with no actor-domain column. Delivery jobs (BullMQ and `federation_delivery_queue`) carry
  no domain either. A second deployment on the same Redis and Postgres with another
  `FEDERATION_DOMAIN` would have its jobs processed by a worker configured for the first, and signed
  with the first one's key. **Two full identities on one data set is not safe, so we do not do it.**
- **Signing keys are per (username, domain).** `federation_key_pairs.key_id` embeds the domain, so a
  mention.org actor gets its own key. This part is already right.
- **The handle collision.** Phase 3 moved every account's _handle_ to `@user@mention.org` while the
  actor id stayed on mention.earth. A new actor on mention.org would carry the same
  `user@mention.org`. Remote servers key a remote account by `user@domain`, so the old and the new
  actor would claim one handle. A real `Move` needs two distinct handles
  (`user@mention.earth` then `user@mention.org`).
- **The MCP resource is one string.** Oxy signs MCP tokens only for the exact
  `externalMcp.resource` a catalogue registered (`mcpOAuth.service.ts: resolveMcpResource`), and
  Mention's MCP rejects a token whose `resource` differs from `MENTION_MCP_PUBLIC_URL`.
- **Outbound `Move` did not exist** (inbound only). `movedTo` was not published.

## What depends on mention.earth

| Area                                                                       | Today                                                    | Needed before it lapses                                                              |
| -------------------------------------------------------------------------- | -------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| ActivityPub actors, keys, object ids, inboxes                              | all `https://mention.earth/ap/...`                       | `Move` every account to mention.org (below)                                          |
| Fediverse handles                                                          | `@user@mention.org` (Phase 3), actor on .earth           | handle on mention.earth first, then Move (below)                                     |
| `api.mention.earth`                                                        | still the primary API default; old native builds call it | `api.mention.org` is already a second host; make it primary, force-update old builds |
| `cloud.mention.earth`                                                      | media CDN; **URLs are stored in the database**           | rewrite stored URLs, or serve cloud.mention.org; inventory first                     |
| `mcp.mention.earth`                                                        | the one registered MCP resource                          | register mcp.mention.org in Oxy (multi-resource), then reconnect connectors          |
| `shell.mention.earth`                                                      | internal Worker, key-gated                               | move to a mention.org host (internal, no user impact)                                |
| Oxy application row                                                        | `mention.earth` authorises federation signing keys       | add the new domain (done for web origins); remove only after the Move settles        |
| Webhook `api.mention.earth/webhooks/oxy/account-events`                    | registered with a secret                                 | changing it rotates the secret: do it deliberately                                   |
| Peable wallet domain, Search Console, Clarity site, Apple/Google app links | registered per domain                                    | per `mention-org-domain-move.md` "Third parties" table                               |
| Email                                                                      | mention.earth sends none                                 | nothing                                                                              |

## Federation: the order

Standard `Move`, the only portable mechanism. Cost, accepted by the owner: only **followers** move.
Who our people follow, old posts, likes and boosts stay behind, and followers on Lemmy, PeerTube and
Threads are lost. Mastodon limits a move to once per account per 30 days, so a wrong send cannot be
repeated: every step is rehearsed first.

1. **Sandbox rehearsal first** (Mastodon and GoToSocial, one QA account). Nothing below touches real
   users before this passes. Record the results here.
2. **Put the old identity's handle back on `@user@mention.earth`** (the rehearsed rollback of
   Phase 3, `TASK_ENV_REMOVALS`, then `announceFederationHandles`). This frees `user@mention.org`.
3. **Serve the mention.org identity read-only**: `MENTION_PROCESS_ROLE=backend`,
   `FEDERATION_DOMAIN=mention.org`, `FEDERATION_ALSO_KNOWN_AS_DOMAIN=mention.earth`, answering only
   `GET`/`HEAD` of `/ap/users/*` and `/.well-known/webfinger` on the mention.org host (an ALB rule on
   host, path and method). It has no workers and no inbox, so the shared-queue problem cannot occur.
   Mastodon needs only this to verify a `Move`. `moveFederationAccounts` refuses to send until each
   target actor is served and lists the old one.
4. **Send the Moves** (`moveFederationAccounts`, dry run, then the QA account, then batches).
5. **Cutover, one short window.** Remote servers send `Follow` to the new actor right after
   processing a Move and retry for about two days, so the main service must become the mention.org
   identity soon after: `FEDERATION_DOMAIN=mention.org`. This is the step that cannot be undone once
   servers have processed the Moves.
6. **mention.earth becomes read-only**: a small deployment with `FEDERATION_DOMAIN=mention.earth`
   serving actors with `movedTo`, redirects and old object ids, for as long as the domain lives.
   `FEDERATION_MOVED_TO_*` turns `movedTo` on **after** the Moves were delivered.

## Already shipped (no production behaviour change)

- oxy#2397: the actor builder can publish `movedTo`.
- Mention#2201: `alsoKnownAs` / `movedTo` on the actor by configuration
  (`FEDERATION_ALSO_KNOWN_AS_DOMAIN`, `FEDERATION_MOVED_TO_DOMAIN`, `FEDERATION_MOVED_TO_ACCOUNTS`),
  all unset.
- Mention#2211: `moveFederationAccounts`, the outbound `Move`: dry run by default, idempotent,
  paced, refuses to run on the new identity, and skips an account whose target actor is not ready.

## Not decided, and why

- **MCP.** Either Oxy accepts several resources per catalogue (a schema change in `oxy`, then
  Mention accepts both, then Terraform), or the connectors are cut over once and re-authorised. The
  second is far less code and is acceptable with eight months of notice. Decide when the date is known.
- **Stored media URLs.** Needs a measured inventory of rows that embed `cloud.mention.earth` before
  choosing between a rewrite and serving the old host name from the new domain.

## Owner steps

1. **Write the exact expiry date of mention.earth here.** Every date is counted back from it.
2. Approve putting every account's handle back on `@user@mention.earth` (step 2). It is a visible
   rename in the fediverse, with no loss, and it is what makes a standard `Move` possible.
3. Choose the window for step 5. It should be short and announced.
4. Someone with access runs the sandbox rehearsal (step 1) and the Terraform `apply` for step 3: that
   workflow is `workflow_dispatch` with exact targets on purpose.
