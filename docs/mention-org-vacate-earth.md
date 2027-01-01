# mention.earth: Bluesky handles only

Owner decision, 2026-12-13: **mention.org is Mention's domain for everything.** mention.earth is
renewed until **2028-01-01** and keeps exactly one use: **Bluesky handles**, one subdomain per
person (`<user>.mention.earth`), because AT Protocol handles are DNS names. Everything else that
names mention.earth moves to mention.org or is removed, and every other request to mention.earth
answers a permanent 301 to mention.org. The owner prefers clean cuts.

This replaces the 2026-11-30 version of this document ("mention.earth is not renewed"). The
federation mechanics below still hold; the deadline is now 2028-01-01 and the domain does not
disappear, so the Move can be rehearsed and run without hurry.

Last measured: 2026-12-13.

## The ActivityPub cutover (2026-12-31)

Mention's fediverse identity is **mention.org**. What holds since the cutover:

- **The main service is the mention.org identity.** Its production defaults
  (`withProductionInstance`, `config/index.ts`) are `FEDERATION_DOMAIN=mention.org` and
  `FEDERATION_ALSO_KNOWN_AS_DOMAIN=mention.earth`: actor ids, keys, inboxes, outgoing activities,
  WebFinger subjects and host-meta on mention.org, each actor listing its old one in `alsoKnownAs`.
  The app's handle is `@<user>@mention.org` (`components/settings/pages/fediverse/index.tsx`).
- **The old actors stay ours.** The main service recognises `https://mention.earth/ap/...` posts and
  actors as local (`LEGACY_FEDERATION_DOMAIN`, `constants.ts`), takes deliveries to the old inboxes
  (they reach it through `mention.earth`'s ALB rule), signs every activity whose actor is an old
  actor with that actor's key (`deliverSignedActivity`: a `Move`, a job queued before the cutover),
  and sends every Delete, Update and Undo once more as the old identity's twin
  (`legacyTwinActivity`), since a remote server holds what was federated before the Move under the
  old ids.
- **mention.earth serves the old actors, read-only**: oxy-infra's identity service with
  `FEDERATION_DOMAIN=mention.earth` answers `GET /ap/*`, WebFinger and host-meta on mention.earth.
  Each old actor keeps its own id and publishes `movedTo: https://mention.org/ap/users/<u>`.
  WebFinger for `acct:<u>@mention.earth` keeps answering the old actor: Mastodon resolves an actor
  by WebFinger on its id's host and only accepts the document (and its `movedTo`) when that answer's
  `self` is the actor id it holds; pointing it at mention.org would freeze its copy of the old
  account instead of moving it.
- **NodeInfo**: mention.earth's `/.well-known/nodeinfo` and `/nodeinfo/*` answer 301 to mention.org,
  so mention.earth is not listed as a separate server.
- **Moves.** Run `moveFederationAccounts` on the old identity (its task definition, as a one-shot).
  It claims each Move in Redis (`ap:federation-move:sent`), so a rerun never resends one; the main
  service's workers deliver it signed as the old actor.

## What mention.earth does on 2028-01-01

| Host                        | Answer                                                                                  |
| --------------------------- | --------------------------------------------------------------------------------------- |
| `<user>.mention.earth`      | `GET /.well-known/atproto-did`: the person's DID, `text/plain`, 200; unknown: 404       |
|                             | every other path: 301 to `https://mention.org/@<user>`                                  |
| `mention.earth`, `www.`     | 301 to the same path and query on `https://mention.org`                                 |
| `api.`, `mcp.`, `cloud.`, … | retired (no record), or a 301 to the mention.org twin while old clients still call them |

Nothing in Mention, Oxy or any other app names mention.earth except the handle mechanism and the
records of what happened.

## Where things stand (measured 2026-12-13)

- **Web.** mention.org is canonical (canonical tags, OG, sitemaps, share links). The web app is
  on mention.org since 2026-12-11 (#2636), served by the Worker `mention-web-production`, which
  relays every non-file request, ActivityPub and `/.well-known/*` included, to `api.mention.org`.
  Human page views on mention.earth and `www.mention.earth` get a 301 (`mention_earth_to_org`, a
  hand-set Cloudflare rule that exempts `/.well-known/*`, `/ap/*`, `/nodeinfo`, assets, non-GET and
  ActivityPub `Accept`). The rule is a dashboard setting, in no repository. Its ActivityPub exemption
  used to let a page with no ActivityPub form (the homepage, a remote profile, a hashtag) through to
  the service, which served it as HTML from mention.earth; the service now answers that one hop
  itself, with a 301 to the canonical page ([seo](./seo.md#the-old-domain)).
- **API.** `api.mention.org` is primary. `api.mention.earth` is the same service and is still the
  default of the MCP server (`packages/mcp/lib/config.ts`), of the publishing SDK's API client,
  of Oxy Move (`oxy-infra app-move.tf`) and of Oxy's account-events webhook.
- **ActivityPub identity (until the cutover above): mention.earth.** Actor ids `https://mention.earth/ap/users/<u>`,
  WebFinger subject `acct:<u>@mention.earth` on both hosts (the Phase 3 handle on mention.org was
  rolled back on 2026-11-30, #2245), host-meta's template on mention.earth.
- **A half-done Move, worth fixing first.** Production fills `FEDERATION_MOVED_TO_DOMAIN=mention.org`
  and `FEDERATION_MOVED_TO_ACCOUNTS=all` (`withProductionInstance`, `config/index.ts`; #2468, #2507),
  so **every mention.earth actor publishes `movedTo: https://mention.org/ap/users/<u>`**. But that URL
  now answers the **mention.earth** actor (id on mention.earth, no `alsoKnownAs`): since #2636 the
  web Worker relays `/ap/*` to `api.mention.org`, the main service, so the read-only mention.org
  identity (`oxy-infra app-mention-org-identity.tf`, reached by ALB host rules on `mention.org`) no
  longer receives any request. A remote server that reads `movedTo` finds a target that does not
  list the old actor, so no Move can verify, and some software may show the account as moved to
  itself. Whether `moveFederationAccounts` was ever run is not recorded anywhere in this repository.
- **Bluesky handles: nothing exists yet.** No wildcard record, no `_atproto` TXT record, no
  `/.well-known/atproto-did` handler, no wildcard certificate, in Mention, Oxy or oxy-infra. The
  mention.earth zone is not in Terraform (set by hand; runbooks 73-75 record it).

## Inventory (2026-12-13)

`git grep "mention\.earth"` on `origin/main` of Mention (207 files, most of them tests and dated
records), and the default branches of every other OxyHQ repository.

### (a) The Bluesky handle mechanism: keeps mention.earth

None exists today (above). Mention's own Bluesky project (its PDS, `did:plc` handles on
`<username>.mention.earth`, the wildcard record and certificate, the ALB rule and the edge for
`/.well-known/atproto-did`, the profile 301s and the apex/`www` 301) owns it: see
[Bluesky handles](#3-bluesky-handles).

### (b) Moves to mention.org or goes

Shipped on 2026-12-13 (no contract or behaviour change):

- the dead `?? 'https://mention.earth'` fallbacks of `config.frontendUrl` (always set) in CORS,
  job canonical URLs, Clarity job organisations and moderation referrals;
- the `+https://mention.org` contact in the AT Protocol, Instagram and media-proxy User-Agents;
- the post URL the publishing SDK returns (`@oxy.so/mention-sdk` 0.3.1);
- the MCP instructions' site name, the README badge, `INTENT_URL.md`, `AWS_DEPLOYMENT.md`.

Waiting on a step below (each one changes a contract, data or infra):

| What                                                                                                                                                                      | Where                                                                                                                                               | Step                               |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------- |
| ActivityPub ids, keys, inboxes, WebFinger, host-meta, nodeinfo; `FEDERATION_DOMAIN` default; `MENTION_MOVE_SOURCE`; `tag:mention.earth,2026:` ids; the handle in Settings | backend `config/index.ts`, `connectors/activitypub/*`, frontend `components/settings/pages/fediverse/index.tsx`, MCP `tools/social.ts` example      | 2 (the Move)                       |
| Oxy's application row: `redirectUris`/`webOrigins` (they authorise the signing-key hosts), `webhookUrl` on `api.mention.earth`                                            | `OxyHQ/oxy:packages/api/src/scripts/seedOxyApplicationsSpecs.ts` (716-724) and its credential-domain cache                                          | 1 (webhook), 4 (origins)           |
| `officialOrigins` lists mention.earth: every `*.mention.earth` would count as an official first-party origin once people own handle subdomains                            | oxy `packages/core/src/utils/officialOrigins.ts:15`                                                                                                 | 3, before any handle is served     |
| The MCP resource `https://mcp.mention.earth` (OAuth grants are bound to it)                                                                                               | `shared-types/src/mcpCapabilities.ts`, `packages/mcp/lib/config.ts`, `packages/frontend/config.ts`, Oxy's catalogue, oxy-infra `app-mention-mcp.tf` | 1                                  |
| Server-to-server API host `api.mention.earth`                                                                                                                             | MCP default, SDK `apiOrigin`/`baseURL` defaults, oxy-infra `app-move.tf:132`, `MENTION_API_ORIGIN` default                                          | 1                                  |
| `shell.mention.earth` (the Expo shell Worker, kept for the web rollback)                                                                                                  | backend `WEB_SHELL_ORIGIN` default, `apexFrontendProxy.ts`                                                                                          | 4 (retire with the Expo shell)     |
| `cloud.mention.earth` (DigitalOcean media CDN, URLs may be stored)                                                                                                        | data, DNS                                                                                                                                           | 4, after a measured inventory      |
| Purge zones and Free-plan zone of mention.earth; `ORIGIN_COUNTRY_HOSTS`; `api.mention.earth` media zone                                                                   | backend `config/index.ts:374-379, 980-985`, `.github/scripts/sync-origin-country-key.sh`                                                            | 4                                  |
| Own-link recognition of old `mention.earth` links in posts                                                                                                                | frontend `utils/ownProfileLinks.ts`; backend `ownDomain.ts`, `clarityDocuments.ts`, `prerender.ts`                                                  | keep until 2028-01-01, then remove |
| Smoke defaults (`smoke-mention.sh`, `smoke-mcp.sh`)                                                                                                                       | `.github/scripts`                                                                                                                                   | with the step each one checks      |
| Sibling CORS allowlists: Gemies, Peable, Clarity, Homiio, Syra, Vibbr                                                                                                     | one line each                                                                                                                                       | any time: browsers only send .org  |
| Oxy telemetry host map, acceptance scripts, website `careersSourceDomains`                                                                                                | oxy, website                                                                                                                                        | 4                                  |
| oxy-infra: `mention_web` and API certificates, `mention_earth_edge_hosts`, MCP certificate and rule                                                                       | `acm.tf`, `variables.tf`, `app-services-realtime.tf`, `app-mention-org.tf`, `app-mention-mcp.tf`                                                    | 4                                  |
| **Website legal terms** (A1.5, en/es/ca) say Oxy stops operating mention.earth on 2027-01-01                                                                              | website `content/legal/*/terms.cms.json`                                                                                                            | owner: content change, not a swap  |
| Docs, comments and test fixtures that name mention.earth as the federation domain                                                                                         | many                                                                                                                                                | with the code they describe        |

Dated records (`docs/audits/*`, `mention-org-domain-move.md`'s record, past migrations) stay as
they are: they say what happened.

## The order

### 0. Stop the false `movedTo` (first, owner OK)

Either turn `movedTo` off until the target is real (drop the two `fill`s in
`withProductionInstance`), or route mention.org's `/ap/*`, `/.well-known/webfinger`,
host-meta and nodeinfo GETs to the mention.org identity again. The second must happen anyway
before step 2, but the first is the safe default today: a `movedTo` must only be published once
its target lists the old actor and the Moves were delivered.

### 1. Server-to-server hosts to mention.org (low risk, owner OK for the contract parts)

- MCP, the SDK API defaults, `MENTION_API_ORIGIN` and Oxy Move call `api.mention.org`. Both hosts
  are the same service; the difference is the Cloudflare zone (mention.org is Pro, with the
  Managed Ruleset and its Oxy-egress exemptions). Check with `smoke-mcp.sh` after the switch.
- Oxy's `webhookUrl` to `https://api.mention.org/webhooks/oxy/account-events`. Changing it rotates
  the webhook secret, so it goes with the secret's rotation.
- MCP: `mcp.mention.org` (certificate, ALB rule, DNS), then either Oxy accepts two resources per
  catalogue for a transition or the resource is cut over once and connectors are re-authorised.
  The owner prefers the clean cut: one switch, announced, connectors reconnect once.

### 2. The ActivityPub Move (rehearsed first, owner OK at each gate)

The mechanics of the 2026-11-30 plan stand; standard `Move`, only followers move.

1. Route mention.org's federation GETs to the mention.org identity (the web Worker must not
   relay `/ap/*` and `/.well-known/webfinger` to the main service on mention.org, or the identity's
   ALB rules must be reached by a host the Worker forwards to).
2. Sandbox rehearsal (Mastodon and GoToSocial, one QA account), recorded here.
3. `moveFederationAccounts`: dry run, the QA account, then batches.
4. Cutover in one short window: the main service becomes `FEDERATION_DOMAIN=mention.org`.
5. mention.earth serves only the old actors with `movedTo`, read-only, for the transition
   (at least 90 days). During it the mention.earth 301 keeps exempting `/ap/*`,
   `/.well-known/webfinger|host-meta|nodeinfo`, `/nodeinfo/*`, non-GET and ActivityPub
   `Accept`: **the redirect must never cover a federation path before the cutover**, because an
   inbound POST loses its signature through a redirect and remote servers key everything by id.
6. After the transition: the exemptions go, and mention.earth answers only handles and 301s.

### 3. Bluesky handles

Owned by the Bluesky project (Mention's PDS, `did:plc` handles on `<username>.mention.earth`, a
wildcard record and certificate, an ALB rule above priority 140, and the edge that serves
`/.well-known/atproto-did`, 301s every other handle path to the profile and 301s the apex and
`www` to mention.org). What this plan asks of it:

- **The apex 301 never covers a federation path before step 2.6:** `/ap/*`,
  `/.well-known/webfinger|host-meta|nodeinfo`, `/nodeinfo/*`, non-GET and ActivityPub `Accept`
  stay on the mention.earth origin until the Move's transition ends. Today the hand-set rule
  `mention_earth_to_org` does exactly this.
- **`api.`, `mcp.`, `cloud.`, `shell.` and `auth.` are never handles**, and the wildcard must not
  shadow them while they still serve (steps 1 and 4).
- **Before the first handle is served**, mention.earth leaves oxy's `officialOrigins`, or every
  `<username>.mention.earth` counts as a first-party origin.
- No `_atproto` TXT records exist today, so none has to stay.

### 4. Clean-up after the transition

Remove mention.earth from Oxy's application row, the certificates and ALB rules, the purge zones,
the telemetry map, the smoke scripts, the own-link lists (at 2028-01-01) and the docs; retire
`shell.mention.earth` with the Expo shell, and `cloud.mention.earth` after the inventory of stored
URLs.

## Owner steps

1. Choose step 0: turn `movedTo` off now, or route mention.org's federation GETs to the identity.
2. OK step 1 (server-to-server hosts, webhook secret rotation, the MCP clean cut).
3. OK the Move rehearsal, then each gate of step 2.
4. Fix the website terms (A1.5) that say mention.earth stops on 2027-01-01.

## Already shipped for the Move (no behaviour change until configured)

- oxy#2397: the actor builder can publish `movedTo`.
- Mention#2201: `alsoKnownAs` / `movedTo` by configuration.
- Mention#2211: `moveFederationAccounts`, the outbound `Move`.
- Mention#2238, #2407: the mention.org identity's deploy step and its migration inbox (Follow and
  Accept during the Move).
