# @mention/mcp — remote MCP server for Claude Web / ChatGPT

Production URL: **https://mcp.mention.earth/**

Canonical user + operator guide. Mention agents: see also [`AGENTS.md`](../../AGENTS.md) § MCP.

## Connect (Claude Web)

1. Settings → Connectors → Add custom connector
2. URL: `https://mcp.mention.earth` (no trailing slash)
3. Complete OAuth on `auth.oxy.so`, selecting the exact Oxy account to use
4. Revoke anytime from Oxy Settings

The authorization never grants a general Oxy session, and the access token stays
bound to the account it was issued for. Adding more accounts does not change
that: each one gets its own authorization, on the same connector.

## Multiple accounts

One connector, several accounts. Ask the assistant, in words:

| Step | Action                                                                                     |
| ---- | ------------------------------------------------------------------------------------------ |
| 1    | Authorize Mention for the first Oxy account                                                |
| 2    | Ask for **`link-account`** — you get a single-use `auth.oxy.so` link, valid for 15 minutes |
| 3    | Open it signed in as the account you want to add, and approve it there                     |
| 4    | Ask to **`switch-account`** to that account, and **`whoami`** before a public action       |

| Tool             | Purpose                                                            |
| ---------------- | ------------------------------------------------------------------ |
| `whoami`         | The account this connection is acting as right now                 |
| `list-accounts`  | Every account the connection can act as, active one marked         |
| `link-account`   | A single-use Oxy link that adds another account to this connection |
| `switch-account` | Act as another account already on the connection                   |

Oxy owns the account set (ADR 0020): each account approves its own membership on
`auth.oxy.so` and can revoke it from its own Oxy Settings without affecting the
others. Mention stores none of it — it reads the set from live introspection.

## Architecture

```
MCP client → mcp.mention.earth → api.mention.earth
                   ↘ live token introspection ↗
                         api.oxy.so
                              ↑ account selection + consent on auth.oxy.so
```

Configured Gemies-to-Mention execution uses the shared internal MCP service with
a capability ticket and an exact registered catalog binding. It is separate
from the external OAuth MCP connection:

```text
Gemies → Capability ticket → mcp.mention.earth/_oxy/mcp
                              → canonical tool handler → api.mention.earth
                              ↘ live reauthorization + audit ↗ api.oxy.so
```

Each task registers the catalogue it serves with Oxy at startup
(`packages/mcp/lib/catalog-registration.ts`; Oxy upserts on app, version and digest) and binds
`/_oxy/mcp` to the registration it gets back, so the binding is never copied into
configuration. Until that succeeds the route answers 503, logs why, and retries;
the post-deploy smoke fails the deploy on it. `/_oxy/mcp` is the only internal
receiver: the catalogue declares `internalTransport: 'mcp'`, and the per-tool
`invocation` paths the catalogue contract still requires are templates nothing
serves. The internal path never uses an external OAuth connection token. See the
[retirement register](../../docs/COMPATIBILITY_RETIREMENT.md).

| Component           | Role                                                                                                                                |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `@mention/mcp`      | MCP protocol (streamable HTTP), tool handlers                                                                                       |
| `api.oxy.so`        | Central OAuth authorization server, DCR, refresh, revocation and live introspection                                                 |
| `auth.oxy.so`       | Account selection and consent UI                                                                                                    |
| `api.mention.earth` | Domain API; reauthorizes external tokens or native capability tickets and fixes the exact effective account before domain execution |

**Identity model:** the token carries the approving user as `sub` and the account
it was minted for as `account_id`. When the connection covers more accounts,
introspection also returns `connection.active_account_id` — the member Oxy says
the connector is acting as, and the account Mention serves. Every request is
checked live against Oxy's grant, current account authority, connection
membership and registered Mention catalog. Mention never receives an Oxy user
session or a connection secret.

**Effect safety:** every mutating tool derives an account-bound key from its
authenticated JSON-RPC request. The API stores only hashes, reserves the key
before entering domain code, and refuses concurrent or later duplicates. A
connection loss after a write therefore leaves an indeterminate reservation
rather than risking a second post, follow, moderation action, or notification
change. Receipts expire after 30 days; reads never create them.

Native effects use the same durable receipt invariant, keyed by effective
account, Gemies coordinator credential, real actor and idempotency key. The Oxy
audit receives the raw key once and stores only its SHA-256 correlation digest.
The four external connection-management tools (`whoami`, `list-accounts`,
`link-account`, `switch-account`) remain MCP-only; a native agent never gains
OAuth bundle administration through a Mention content grant.

## MCP tools (108 total)

### Accounts (auth required)

| Tool             | Backend                        |
| ---------------- | ------------------------------ |
| `whoami`         | `GET /mcp/bundles/me`          |
| `list-accounts`  | `GET /mcp/bundles/accounts`    |
| `link-account`   | `POST /mcp/bundles/link-token` |
| `switch-account` | `POST /mcp/bundles/active`     |

### Insights (auth required, read-only)

| Tool                   | Backend                                                   | Capability             |
| ---------------------- | --------------------------------------------------------- | ---------------------- |
| `get-account-insights` | `GET /statistics/user?days=` (1-366, default 30)          | `social.insights.read` |
| `get-top-posts`        | `GET /statistics/user?days=&sort=` (`topPosts`, up to 10) | `social.insights.read` |
| `get-post-insights`    | `GET /statistics/post/:postId`                            | `social.insights.read` |
| `get-platform-stats`   | `GET /statistics/platform`                                | `social.insights.read` |
| `get-account-activity` | `GET /statistics/user/activity?days=` (1-400, default 30) | `social.insights.read` |
| `get-follower-stats`   | `GET /statistics/followers?days=` (1-400, default 30)     | `social.insights.read` |
| `get-traffic-insights` | `GET /statistics/traffic?days=` (1-400, default 30)       | `social.insights.read` |

The account tools read the active account (`switch-account`); the API takes it
from the token, so no tool accepts an account id. In `get-account-insights` and
`get-top-posts`, impressions are feed views counted once per viewer per post per
24 h, and a window selects posts created in it: their counts are lifetime
totals, not events inside the window.

`get-account-activity` reports by event date instead: what happened to ANY of
the account's posts during the last `days` UTC days (today included), with a
daily series and the previous period of the same length. Impressions, views
(deduped per viewer, post and UTC day), reach (distinct viewers) and post opens
are feed impressions and clicks by signed-in viewers; they exclude the author,
and anonymous and direct-link views are not counted. Likes made on Mention (net
of unlikes), reposts, replies and quotes are counted by the date they happened,
excluding the account's own. Up to 30 days the figures come from the raw events.
Longer windows (max 400 days) come from daily summaries kept 13 months: reach has
no window total (`null`; each day keeps its own), days never summarised are left
out of the daily series rather than shown as zero, and `coverage` says how much
of the window is there. Summaries start with the account's first request for a
window over 30 days, covering the ~88 days of raw telemetry still kept, and
continue while it keeps asking at least every 30 days.

Reach and unique viewers carry the same telemetry definition everywhere:
`get-post-insights` reports the post's distinct viewers over the last 30 days
(`reachWindowDays`), and `get-account-insights` reports the account's reach over
its window (`null` for windows over 30 days). Only counts are returned, never
who viewed.

`get-traffic-insights` returns the active account's profile visits per UTC day
and the link clicks and profile visits each of its posts led to. They are
anonymous daily counters (no visitor is stored or listed), reported only by
devices that opted in to anonymous usage statistics (off by default), so they
undercount, and they start at the deploy that added them. History is kept 13
months.

`get-platform-stats` returns the instance-wide figures `GET /nodeinfo/2.0`
publishes, from the same caches: Oxy's registered-account total with `computedAt`
and `stale` (true while Oxy serves its last good count), plus the local public
post and reply estimates. Aggregates only, no account data.

`get-follower-stats` reads the active account's daily follower history. Oxy owns
local follows and Mention only sees counts, so each UTC day holds one sampled
count (the last sample of the day): a day's `change` is the net change from the
previous day, days nobody sampled are absent (never zero), and history starts
when sampling of the account began (`history.since`). Points marked
`source: "snapshot"` were copied from the earlier rising-creators samples (up to
30 days back). `remoteFollowersGained` counts fediverse followers first recorded
in the window. Calling it records today's count and keeps the account sampled
daily for 30 days.

`social.insights.read` is a new capability. A connection authorized before it
existed does not carry it and gets `This tool requires: social.insights.read.`
until the user reconnects Mention; no broader scope stands in for it.

### Posts (auth required)

| Tool                      | Backend                                                                             |
| ------------------------- | ----------------------------------------------------------------------------------- |
| `create-post`             | `POST /posts`                                                                       |
| `create-thread`           | `POST /posts/thread` (no collaborators)                                             |
| `update-post`             | `PUT /posts/:id`                                                                    |
| `schedule-post`           | `PATCH /posts/:id/schedule`                                                         |
| `move-post-to-lane`       | `PATCH /posts/:id/lane`                                                             |
| `delete-post`             | `DELETE /posts/:id`                                                                 |
| `publish-post-now`        | `POST /posts/:id/publish`                                                           |
| `pin-post` / `unpin-post` | `PATCH /posts/:id/settings` (`isPinned`)                                            |
| `update-post-settings`    | `PATCH /posts/:id/settings` (reply permission, reply review, quotes, hidden counts) |
| `accept-collab-invite`    | `POST /posts/:id/collaborators/accept`                                              |
| `decline-collab-invite`   | `POST /posts/:id/collaborators/decline`                                             |
| `stop-collab-sharing`     | `POST /posts/:id/collaborators/stop-sharing`                                        |
| `get-drafts`              | `GET /posts/drafts`                                                                 |
| `get-scheduled-posts`     | `GET /posts/scheduled`                                                              |
| `get-saved-posts`         | `GET /posts/saved`                                                                  |

Use `schedule-post` with `id`, `status: "scheduled"`, and a future `scheduledFor`
in ISO 8601 with a time zone to schedule an existing draft or move a scheduled
post to a new time. Use `status: "draft"` and omit `scheduledFor` to return a
scheduled post to drafts. The ID stays the same, and changes to a scheduled
thread apply to the whole thread. The tool requires `social.posts.publish`.
`get-scheduled-posts` shows the scheduled publish times.
Run `.github/scripts/smoke-mcp.sh` with an Oxy-issued `MCP_SMOKE_ACCESS_TOKEN`
in the environment to verify the authenticated tool schema on a deployment.

Media for a post goes through `POST /posts/intent-media` (SSRF-safe URL fetch
or inline base64), never Oxy `assetUpload` directly — MCP JWT callers have no
user bearer, so intent-media uploads through the service-token
`POST /assets/service/user-media` path instead.

### Languages and lanes

- `create-post`, `update-post` and each `create-thread` post take `variants: [{ tag, text, alt?, article? }]`, the same post written in up to 3 languages. The first variant is the primary body; readers get the one in their language. Send `variants` or `text`, never both.
- `laneId` on `create-post` / `create-thread` files the post into one of the author's lanes; `move-post-to-lane` moves an existing post (or takes it out with `null`). Replies and boosts cannot sit in a lane.

| Tool                        | Backend                           | Capability            |
| --------------------------- | --------------------------------- | --------------------- |
| `list-lanes`                | `GET /lanes/mine`                 | `social.lanes.read`   |
| `create-lane`               | `POST /lanes`                     | `social.lanes.manage` |
| `update-lane`               | `PATCH /lanes/:id`                | `social.lanes.manage` |
| `delete-lane`               | `DELETE /lanes/:id`               | `social.lanes.manage` |
| `mute-lane` / `unmute-lane` | `POST` / `DELETE /lanes/:id/mute` | `social.mutes.manage` |
| `get-muted-lanes`           | `GET /lanes/muted`                | `social.mutes.read`   |

Lanes are managed for the active account only (the backend always owns a new lane by the caller). Deleting a lane un-files its posts; they stay on the profile. Muting is the reader's side: it silences another publisher's lane, whose id every post in it shows as `Lane: … (id: …)`.

### Collaborative posts

- Invite up to **5 local** co-authors on `create-post` or `update-post` via `collaboratorIds` or `collaboratorHandles` (@username). The **backend** resolves handles to user IDs (MCP passes them through unchanged).
- A central connection acts as its active account. An invited collaborator already present in the connection's live Oxy-approved account set is accepted automatically; accounts outside that set must accept or decline through their own authorized connection.
- Mention-issued legacy bundles are retired and cannot authorize collaboration or account switching.
- Accepted collaborators can call `stop-collab-sharing`.
- Threads do not support collaborators (backend returns 400).
- Federation is deferred until all invites resolve.

### Feed (public unless noted)

| Tool                 | Auth                  | Backend                                 |
| -------------------- | --------------------- | --------------------------------------- |
| `get-feed`           | depends on descriptor | `GET /feed/mtn?descriptor=<descriptor>` |
| `get-explore-feed`   | no                    | `GET /feed/mtn?descriptor=explore`      |
| `get-for-you-feed`   | yes                   | `GET /feed/mtn?descriptor=for_you`      |
| `get-following-feed` | yes                   | `GET /feed/mtn?descriptor=following`    |
| `get-videos-feed`    | yes                   | `GET /feed/mtn?descriptor=videos`       |
| `get-user-feed`      | no                    | `GET /feed/mtn?descriptor=author\|<id>` |
| `get-replies`        | no                    | `GET /feed/replies/:id`                 |
| `get-feed-item`      | no                    | `GET /feed/item/:id`                    |
| `get-post`           | no                    | `GET /feed/item/:id`                    |

Feed tools return human-readable `content` and the complete authorized API response in
`structuredContent`. Descriptor feeds expose the unwrapped `data` object from
`GET /feed/mtn`, without reconstructing or dropping `items`, `slices`, reasons,
metadata, interstitials or pagination. This is JSON value preservation, not a
byte-for-byte copy of the HTTP body. Replies, single-item, saved and list tools
preserve their respective API response objects. The backend remains responsible
for visibility and hydration; no extra database fields are fetched.

`get-feed` defaults to `explore` and validates descriptors using the shared feed
contract. Personalized descriptors require an account token. Saved and list
descriptors are deliberately excluded: use `get-saved-posts`
(`social.posts.read`) and `get-list-timeline` (`social.lists.read`), preserving
their existing scopes instead of granting those views through `social.read`.
Other backend access checks, including private custom feeds, remain authoritative.
No `sort` option is exposed while the MTN controller does not accept one.

MTN feed tools (`get-feed`, For You, Explore, Following, Videos, user feeds and
hashtag feeds) accept an optional `lang` containing one language tag, such as
`es`, `en-US` or `pt-BR`. They validate it with the backend's shared language
parser and send the canonical tag as `?lang=`. Comma-separated lists and malformed
tags are rejected before the API request. Omitting it preserves existing requests.

This is an explicit request preference, not an owner-profile lookup or setting
change. The delegated MCP Oxy client cannot read `users.me()`; without an owner
language cache populated by the app, account languages can be unavailable. The
backend uses the explicit tag as its readability fallback in that case, while
available account languages still determine the readability set. Do not infer
account preferences from an omitted tag or from the language of the conversation.
Use the same language when continuing a feed session; changing readability can
invalidate its cursor through the normal typed recovery response. Backend errors
retain their public message and code in readable MCP errors, including HTTP 410
`FEED_CURSOR_EXPIRED`; refresh the feed without the obsolete cursor to recover.

For audits, count ranked blocks using `slices` when populated; `items` is their
flattened mirror and may include conversation context. A page requested with
`limit: 20` can legitimately contain more than 20 flattened posts. Read requests
may update served-post history or trigger a remote profile backfill; they are not
an isolated ranking experiment. Do not log credentials or private feed bodies.

### Interactions (auth required)

| Tool                        | Backend                                         | Inverse                                                                     |
| --------------------------- | ----------------------------------------------- | --------------------------------------------------------------------------- |
| `like-post`                 | `POST /posts/:id/like`                          | `unlike-post` (`DELETE`)                                                    |
| `save-post`                 | `POST /posts/:id/save`                          | `unsave-post` (`DELETE`)                                                    |
| `repost`                    | `POST /feed/repost`                             | `unrepost` (`DELETE /feed/:postId/repost`, the original post's id)          |
| `boost` (deprecated)        | `POST /feed/boost`                              | `unboost` (`DELETE /feed/:postId/boost`) — aliases of `repost` / `unrepost` |
| `quote-post`                | `POST /posts`                                   | `delete-post`                                                               |
| `move-saved-post-to-folder` | `PATCH /posts/bookmarks/by-post/:postId/folder` | the same tool with `folder: null`                                           |
| `get-bookmark-folders`      | `GET /posts/bookmarks/folders`                  | —                                                                           |

### Social (public unless noted)

| Tool                                          | Auth | Backend                                                             |
| --------------------------------------------- | ---- | ------------------------------------------------------------------- |
| `follow-user`                                 | yes  | `POST /federation/follow`                                           |
| `unfollow-user`                               | yes  | `POST /federation/unfollow`                                         |
| `follow-entity` / `unfollow-entity`           | yes  | `POST` / `DELETE /entity-follows` (a hashtag or a list)             |
| `subscribe-to-user` / `unsubscribe-from-user` | yes  | `POST` / `DELETE /subscriptions/:authorId` (new-post notifications) |
| `poke-user` / `unpoke-user`                   | yes  | `POST` / `DELETE /pokes/:userId`                                    |
| `get-recommendations`                         | no   | `GET /recommendations`                                              |

### Starter packs (public reads; writes auth required)

| Tool                          | Auth | Backend                             |
| ----------------------------- | ---- | ----------------------------------- |
| `get-starter-packs`           | no   | `GET /starter-packs`                |
| `get-starter-pack`            | no   | `GET /starter-packs/:id`            |
| `create-starter-pack`         | yes  | `POST /starter-packs`               |
| `update-starter-pack`         | yes  | `PUT /starter-packs/:id`            |
| `delete-starter-pack`         | yes  | `DELETE /starter-packs/:id`         |
| `add-starter-pack-members`    | yes  | `POST /starter-packs/:id/members`   |
| `remove-starter-pack-members` | yes  | `DELETE /starter-packs/:id/members` |
| `use-starter-pack`            | yes  | `POST /starter-packs/:id/use`       |

### Mutes (auth required)

| Tool                        | Backend                                       | Capability            |
| --------------------------- | --------------------------------------------- | --------------------- |
| `mute-user` / `unmute-user` | `POST /mute` / `DELETE /mute/:mutedId`        | `social.mutes.manage` |
| `get-muted-users`           | `GET /mute`                                   | `social.mutes.read`   |
| `mute-word` / `unmute-word` | `POST /mute-words` / `DELETE /mute-words/:id` | `social.mutes.manage` |
| `get-muted-words`           | `GET /mute-words`                             | `social.mutes.read`   |

Tools that act on a person take the Oxy user id, which every post prints on its
author line (`· user id: …`). Blocking, follow requests and people search are
Oxy's, not Mention's, and have no tool here.

### Lists, notifications, polls

- `add-list-members` / `remove-list-members` (`POST` / `DELETE /lists/:id/members`) change a list's membership without replacing it.
- `mark-notification-read` (`PATCH /notifications/:id/read`) marks one notification; `mark-notifications-read` marks all.
- `vote-poll` sends the option id `POST /polls/:id/vote` requires; `get-poll` lists each option's id, and an `optionIndex` is resolved against it. A vote cannot be taken back.

### Search, hashtags, profile

| Tool             | Backend                       | Capability              |
| ---------------- | ----------------------------- | ----------------------- |
| `get-profile`    | `GET /profile/design/:userId` | `social.profile.read`   |
| `update-profile` | `PATCH /profile/app-profile`  | `social.profile.update` |

`update-profile` changes how the ACTIVE account looks on Mention only (display
name, avatar, bio, links): Oxy keeps one profile per person and Mention may
override those four fields (OxyHQ/oxy ADR 0073). Per field a value sets
Mention's, `null` returns it to the Oxy account's, an omitted field is kept. The
backend acts for the connection's active account on Mention's declared
authority (`oxy:app-profiles`); no tool accepts an account id. A token without
`social.profile.update` (every read-only connection, and any authorized before
the capability existed) is refused with `insufficient_scope`.

See `packages/mcp/tools/*.ts`. Most write and personalized reads require auth
through `lib/auth-guard.ts`.

**Session note:** Claude must complete OAuth before `initialize` (POST requires Bearer). Some tools are callable without extra per-tool auth once the session is open, but the connector itself always needs OAuth first.

## Sessions and scaling

Streamable HTTP at `/mcp` (and `/`) is **stateless**: every POST gets a fresh
SDK server and transport and is answered from the request alone, so any
`mention-mcp` task can serve any request. Deploy rollovers and scale-out run two
or more tasks behind the ALB with no cookie stickiness, and MCP clients do not
keep cookies anyway; a session held in one task's memory was answered
`404 Session not found` by the other, for every client, for the whole rollover.

| What a session used to hold                  | Where it comes from now                                                      |
| -------------------------------------------- | ---------------------------------------------------------------------------- |
| Identity, account, capabilities              | The bearer token, introspected live on every request (unchanged)             |
| Active account of a multi-account connection | Oxy's introspection and `/mcp/bundles/*`, never MCP memory                   |
| Effect idempotency namespace                 | The `Mcp-Session-Id` the client echoes (below)                               |
| Server-initiated messages                    | None exist: the tool list is static and no tool notifies or calls the client |

`initialize` still returns an `Mcp-Session-Id`: an opaque random value that no
task stores or looks up, so every task accepts every well-formed id, including
one issued before a deploy. It exists for effect safety. Clients number JSON-RPC
requests per connection and restart at 0 or 1; the session id keeps a new
connection's request 2 from repeating an earlier connection's idempotency key.
It grants nothing — every request is authorized by its own token, and the key
also binds the account and OAuth client.

| Request                                                    | Answer                                                      |
| ---------------------------------------------------------- | ----------------------------------------------------------- |
| `POST` `initialize`                                        | 200, new `Mcp-Session-Id`                                   |
| `POST` anything else with any well-formed `Mcp-Session-Id` | Served, on any task                                         |
| `POST` anything else without `Mcp-Session-Id`              | 400 (as before)                                             |
| `GET` (standalone SSE stream) / `DELETE` (end session)     | 405 after authentication; clients treat it as "not offered" |
| No or invalid token                                        | 401 with the `WWW-Authenticate` challenge                   |
| Token cannot be checked (Oxy unreachable)                  | 503 with `Retry-After: 30`                                  |

The deprecated `/sse` + `/messages` transport is stateful by construction —
the SSE stream lives in the task that opened it — and still works only while a
client's requests reach one task. It is the only thing the legacy session limit
counts. See [`docs/COMPATIBILITY_RETIREMENT.md`](../../docs/COMPATIBILITY_RETIREMENT.md).

## OAuth authority

Every connection uses Oxy's central endpoints under `/auth/mcp/oauth/*`.
Mention's own authorization server, its HS256 tokens and its multi-account
bundles were retired on **2026-10-02** and removed: its endpoints answer
`410 Gone` naming Oxy, and a Mention-issued token is refused with a `401` that
tells its client to reconnect.

### Central OAuth

| Endpoint                                                        | Purpose                               |
| --------------------------------------------------------------- | ------------------------------------- |
| `GET https://api.oxy.so/.well-known/oauth-authorization-server` | AS discovery                          |
| `POST https://api.oxy.so/auth/mcp/oauth/register`               | Dynamic client registration           |
| `POST https://api.oxy.so/auth/mcp/oauth/token`                  | Code exchange and refresh             |
| `POST https://api.oxy.so/auth/mcp/oauth/revoke`                 | Token revocation                      |
| `POST https://api.oxy.so/auth/mcp/oauth/introspect`             | Service-authenticated live validation |

### Mention resource API

| Endpoint                       | Purpose                                                   |
| ------------------------------ | --------------------------------------------------------- |
| `GET /mcp/bundles/accounts`    | Every account on the connection, from Oxy's introspection |
| `GET /mcp/bundles/me`          | The account being acted as                                |
| `POST /mcp/bundles/link-token` | Single-use `auth.oxy.so` link that adds another account   |
| `POST /mcp/bundles/active`     | Asks Oxy to act as a member account                       |

### Key backend files

- `src/mcp/routes/mcpOAuth.routes.ts` — `410 Gone` for the retired Mention OAuth authority, naming Oxy
- `src/mcp/routes/mcpBundles.routes.ts` — the connection's account views and act-as switch
- `src/mcp/services/mcpConnectionDirectory.ts` — the Oxy connection calls (link URL, act-as) and the introspected account set
- `src/mcp/middleware/mcpAuth.ts` — central introspection and the exact capability gate; a retired Mention-issued token gets a 401 telling it to reconnect
- `db/schema/mcp.ts` — the retired connection tables, still covered by account erasure until they are dropped

### Frontend UI

- `auth.oxy.so` — central account selection and consent for external MCP clients
- `main:packages/frontend/components/settings/pages/connected-ai.tsx` — the account's connectors for this MCP resource, read from and revoked through Oxy

## Environment variables

### MCP server (`mention-mcp` ECS)

The production task sets `NODE_ENV` and nothing else; every value below has the
production default, so name one only for local development or another deployment.
Request-body and session limits and the CORS allowlist are constants in
`lib/config.ts`.

| Variable                 | Default                     | Purpose                                           |
| ------------------------ | --------------------------- | ------------------------------------------------- |
| `MENTION_API_URL`        | `https://api.mention.org`   | Mention REST API                                  |
| `MENTION_API_TIMEOUT_MS` | `10000`                     | Per-attempt Mention API timeout; GET retries once |
| `MENTION_MCP_PUBLIC_URL` | `https://mcp.mention.earth` | Exact protected resource                          |
| `OXY_API_URL`            | `https://api.oxy.so`        | Central OAuth issuer and introspection API        |
| `MCP_PORT`               | `3100`                      | HTTP listen port                                  |

### Backend (`mention` ECS)

| Variable                 | Purpose                                                                  |
| ------------------------ | ------------------------------------------------------------------------ |
| `OXY_API_URL`            | Central introspection API                                                |
| `MENTION_MCP_JWT_SECRET` | No longer signs anything; only the last fallback salt for `IP_HASH_SALT` |

`mention-mcp` binds no secret. The backend's secrets live only in SSM `/oxy/mention/*`, set by their owner; no workflow writes them ([docs/AWS_DEPLOYMENT.md](../../docs/AWS_DEPLOYMENT.md#runtime-secrets)).

Both own processes use the shared AWS workload provider and an active registered
role binding. Local development uses temporary assumed-role or SSO credentials
through that same provider. Customer API keys are not a fallback for a process
without workload identity. The external client's OAuth consent and revocation
remain independent of the server's own workload authentication.

## Deployment (AWS)

| Service       | ECR               | Domain                               | Workflow                               |
| ------------- | ----------------- | ------------------------------------ | -------------------------------------- |
| `mention`     | `oxy/mention`     | `api.mention.earth`, `mention.earth` | `.github/workflows/deploy-aws.yml`     |
| `mention-mcp` | `oxy/mention-mcp` | `mcp.mention.earth`                  | `.github/workflows/deploy-mcp-aws.yml` |

Infra: `oxy-infra` — ALB rule priority 140, ACM cert `mcp.mention.earth`, DNS CNAME → ALB (DNS-only/grey cloud like `api.mention.earth`).

Capability enforcement changes deploy with **mention**; tool/protocol and
protected-resource metadata changes deploy with **mention-mcp**. The OAuth
authority and consent UI deploy from OxyHQServices.

## Local development

```bash
# Terminal 1 — backend
cd packages/backend && bun run dev

# Terminal 2 — MCP HTTP server (not for end users)
cd packages/mcp
MENTION_API_URL=http://localhost:4110 bun run dev:http
```

From repo root: `bun run dev:mcp:http`

## Production checklist (E2E)

1. `curl https://mcp.mention.earth/health` → 200
2. `curl -D - -o /dev/null https://mcp.mention.earth/` → **401** + `WWW-Authenticate: Bearer ...`
3. `curl https://mcp.mention.earth/.well-known/oauth-protected-resource` → `resource` without trailing slash
4. `curl https://api.oxy.so/.well-known/oauth-authorization-server` → includes central DCR/token/revocation endpoints
5. Claude connector → OAuth → `whoami` / `create-post` succeed
6. Revoke the Oxy MCP grant → the next MCP and backend request fail
7. Authorize a second account separately → each `whoami` stays isolated
8. Verify the deployed catalog digest and the Mention service principal used for introspection
9. During a rollover (two tasks), a connected client keeps working: no `404 Session not found`

## Security

- Oxy stores authorization codes and refresh tokens only as hashes; access
  tokens are short-lived and resource/audience/account bound.
- MCP and Mention API introspect on every request, so revocation and lost account
  authority apply without waiting for a cache.
- The semantic capability comes from the same catalog at the MCP tool
  boundary and at the corresponding Mention route.
- Only Oxy-issued tokens authenticate; the protected metadata names Oxy as the
  only authorization server.

## Dedicated Managed Mention deployments

The backend and MCP server accept the same server-only `MENTION_DEPLOYMENT_CONFIG`
JSON document. See [the application contract](../../docs/managed-mention.md).
The configured tenant UUID determines a separate central Oxy application ID and
capability audience; the manifest supplies the public MCP resource and API target.
Register that application, resource and OAuth redirects with Oxy before use.
Oxy service credentials remain mandatory.

[adr-0026]: https://github.com/OxyHQ/oxy/blob/main/docs/adr/0026-first-party-services-authenticate-as-workloads.md
