# Bluesky ingestion

How Mention reads Bluesky (AT Protocol). The connector only reads: it never
writes a record into anyone's repository. Code is in
`packages/backend/src/connectors/atproto/`.

## Every request goes through one client

`connectors/atproto/xrpcClient.ts` makes every atproto GET: AppView queries, PLC lookups, did:web
documents, `.well-known` handles. It is SSRF-safe (core's `safeFetch`, pinned IP,
no redirects, a byte cap and a deadline). It is also where Mention backs off:

- **A bounded number of requests in flight per host** from one process
  (`MAX_IN_FLIGHT_PER_HOST`). Later callers queue in the client instead of piling
  onto the host.
- **A 429 or 503 pauses the whole host.** The pause lasts as long as the host
  asked (`Retry-After`, else atproto's `RateLimit-Reset`, else an exponential
  backoff with jitter), and the request is retried up to `MAX_ATTEMPTS` times. Bluesky limits per
  client IP, and every Mention task leaves through the same NAT, so a request
  that ignored a sibling's 429 would only make the penalty longer.
- **A pause longer than `MAX_RETRY_WAIT_MS` is not waited out inside a request.** Until it ends,
  calls to that host fail at once with a `429` `XrpcError`, without a request.
  Every caller already fails soft, so the next sync tick or profile view picks
  the work up.

An array parameter is sent as the key repeated once per value
(`app.bsky.feed.getPosts?uris=a&uris=b`), which is how XRPC encodes arrays.

## How posts arrive

Every Bluesky post is imported through one path: an AppView `PostView` mapped by
`connectors/atproto/post.mapper.ts` and created through `getPostCreator().create`,
deduped on its AT-URI (`posts.federation_activity_id`). The triggers differ:

| Trigger                            | What it reads                                                   | Where                                |
| ---------------------------------- | --------------------------------------------------------------- | ------------------------------------ |
| Someone opens a profile            | The newest author-feed page, at most every 15 minutes           | `connectors/federatedProfileSync.ts` |
| Someone follows the account        | The newest author-feed page                                     | `AtprotoConnector.followActor`       |
| Periodic sync of followed accounts | The newest page of each due account                             | `syncFollowedAtprotoAccounts`        |
| Periodic history backfill          | Older pages, from a saved cursor                                | `advanceAtprotoHistoryBackfills`     |
| Jetstream, live                    | New posts of followed accounts; deletes of any stored post      | `connectors/atproto/jetstream/`      |
| Someone opens a post               | Its direct replies (`getPostThread`, depth 1), a page at a time | `connectors/remoteRepliesImport.ts`  |

An account nobody here follows gets no other refresh: Jetstream and the periodic
sync read followed accounts only. Opening its profile therefore refreshes it
whether or not its posts were imported before (`refreshOnProfileView` when the
first page has posts, `syncOnProfileView` when it is empty), off the request path
and at most once per cooldown. Who may start what, signed in or not, is the
[profile view policy](./federation-behaviors.md#what-a-profile-view-spends-connectorsprofileviewadmissionts).

### Followed accounts are re-read in the background

`syncFollowedAtprotoAccounts` (`connectors/atproto/accountSync.ts`) is the
Bluesky half of the `syncFollowedActorsPosts` periodic job; the ActivityPub
outbox sync is the other half, and each half's failure is isolated from the
other, and reaches it through `AtprotoConnector`. It reads, through
`importAccountPosts` (the import behind `fetchPosts`, which a profile view uses),
the followed accounts whose `last_outbox_sync_at` is older than
`FOLLOWED_SYNC_DUE_MS`. It takes at most `FOLLOWED_SYNC_BATCH` per tick, the
longest-waiting first, `FOLLOWED_SYNC_CONCURRENCY` at a time.

- **No thundering herd.** Due-ness is one stamp that a profile view writes too, so
  an account someone just opened is not fetched again, and a large follow list
  spreads over several ticks instead of arriving at once.
- **A failed read is still stamped** (the profile-view rule). The account goes to
  the back of the queue rather than being retried every tick. With the poll
  backoff enforced it is also remembered in Redis (`connectors/atproto/failedReads.ts`), so it is
  read again after 15 minutes, with the wide page, instead of after 6 hours. A
  read fails when the AppView cannot be read, and also when the account cannot be
  resolved to a profile with an Oxy user. The read that answers a catch-up
  (below) is repeated once the same way, since the AppView may not have had the
  post yet.
- **A read with nothing new writes only that stamp.** Posts already stored cost no
  profile read, and an unchanged profile does not rewrite its actor row for 12
  hours.

#### While Jetstream delivers, read less often

With `FEDERATION_FOLLOWED_POLL_BACKOFF=enforce`
([federation-behaviors](./federation-behaviors.md)), an account is read every 6
hours while both hold (a read after a wait asks for 100 items, one request):

- **The stream is healthy**: the saved cursor is at most 5 minutes behind
  (`connectors/atproto/jetstream/health.ts`). The cursor only moves past batches every handler
  finished, so a stream that is off, down, stalled, replaying or failing reads as
  unhealthy, and everyone is due after 15 minutes again.
- **The stream delivers this account**: an accepted `atproto` follow older than
  the account's last read. A new follow is read on the short cadence once.

Nobody is backed off while the failed reads cannot be read from Redis. A profile
view of a followed account that is owed a read after a wait asks for the wide
page itself, and a failed or catch-up one joins the periodic retry
(`connectors/atproto/viewRead.ts`).

The stream does not cover two things the read did, so under `enforce`:

- a followed account's **repost of a post not yet stored** imports the original in
  the repost handler, unless the stream deleted that post in the last half hour
  (the AppView can still serve it: `connectors/atproto/jetstream/recentDeletions.ts`);
- a followed account's post or reposted original that **could not be stored** (the
  AppView had not indexed it, or the import failed) moves its
  `last_outbox_sync_at` far into the past, so the next tick reads the account. A
  read already running does not overwrite that request.

A profile edit or a changed pin of a followed account reaches Mention at the next
read, up to 6 hours later.

### Full history: paginated author feed, not the repository CAR

`advanceAtprotoHistoryBackfills` is the Bluesky half of
`syncRecentOutboxBackfills`. It pages `app.bsky.feed.getAuthorFeed`
(`HISTORY_PAGE_SIZE` items a page), `HISTORY_PAGES_PER_RUN` pages per account per
run, and stops at `HISTORY_MAX_PAGES` pages, the per-account cap, or at the end
of the feed. With `FEDERATION_IMPORT_ADMISSION=enforce`
([federation-behaviors](./federation-behaviors.md)), the walk of an account nobody
follows is one page of `PROBATION_POST_LIMIT` items; it is marked `complete` with its
cursor kept, which says it was cut short. A follow (of the account, or of its
Bridgy Fed actor) starts it again from the newest page, so what that page refused
is met again; with admission switched back, so does a profile view. Progress is in the `outbox_backfill_*` columns the ActivityPub walk
uses: the cursor holds the AppView's opaque cursor, and a lease stops two tasks
from walking the same account. An account is a candidate when someone follows
it, or when someone has opened it and its whole history is at most
`HISTORY_CHEAP_POSTS` posts. With `FEDERATION_PROFILE_VIEW_POLICY=enforce` the
walk takes followed accounts only: opening a profile reads its newest page, and
the history comes with a follow. A 400 (an account the AppView will never serve)
marks it `unavailable`; any other failure leaves it `failed`, retried on a later
run.

Reading the account's repository from its PDS (`com.atproto.sync.getRepo`, a CAR
file) was the alternative. It was rejected for four reasons:

- **The mapper reads views, not records.** A raw record has no Bluesky moderation
  labels (only self-labels), no CDN image URLs, no handle and no reply context.
  Every post would still have to be hydrated through `app.bsky.feed.getPosts`,
  25 to a call, which costs more requests than `getAuthorFeed`'s 100 to a page.
  Mapping raw records directly would be a second mapper.
- **A CAR cannot be bounded.** It is the whole repository: every like, follow,
  block and repost. That can be tens of megabytes for an active account, with no
  way to ask for posts only or for the newest N.
- **No maintained CAR/DAG-CBOR library is in the tree.** Neither Mention nor Move
  has one.
- **Move made the same choice.** It reads full histories with paginated
  `getAuthorFeed` (its Bluesky source, in OxyHQ/Move).

Pagination also brings reposts (stored as boosts) and the pinned post, which a
repository walk would have to re-derive.

## Live posts and deletes: Jetstream

`connectors/atproto/jetstream/` holds one WebSocket subscription to Bluesky's
[Jetstream](https://bsky.network/docs/jetstream/) v2
(`network.bsky.jetstream.subscribeEvents`; public, free, no authentication).
It is configured with `ATPROTO_JETSTREAM_ENABLED` (on with the connector) and
`ATPROTO_JETSTREAM_URL`: one or more comma-separated origins, by default
`wss://jetstream.us-west.bsky.network` (the backend's own region) then
`wss://jetstream.us-east.bsky.network`.

**Where it runs.** On the scheduler leader. It is started and stopped with the
other leader-gated jobs (`runtime/schedulers.ts`), so exactly one task in the
fleet holds the subscription. Today that is one of the `combined` API tasks.
Once the fleet is split (`MENTION_PROCESS_ROLE=worker`), the worker holds the
leadership and the stream moves with it, with no code change. It is not a
BullMQ job: it is one long-lived connection, not a unit of work.

**One connection, filtered by collection, not by account.** The subscription asks
for `kinds=commit` and the handlers' collections, and every handler filters
accounts itself. The lexicon allows 10,000 `dids` per subscription, but the
public instances refuse a request line over about 8 KB (measured 2026-11-04: a
414 from their proxy at about 215 DIDs). A DID filter would therefore need a
connection per ~200 accounts, re-sharding, and a reconnect on every follow. The
handlers that come next cannot be written as a DID filter either: a like or a
follow is ours when its subject is ours, whoever wrote it. The whole post stream
is about 70 events/s and 65 KB/s (about 6 GB a day), which costs little to read
and discard.

**What the post handler does** (`postHandler.ts`):

- A **create** by an account a local user follows is imported by its AT-URI
  (`importPostsByUri`): hydrated through `app.bsky.feed.getPosts` with the posts
  it replies to, then through the one post mapper. It therefore has the same
  moderation labels, media and links as an author-feed import. The author comes
  from the stored actor row, so no profile read is needed. The followed set is
  re-read from `federated_follows` every minute. An account nobody follows is
  left to the profile-view sync.
- A **delete** removes any stored Bluesky post with that AT-URI, whoever wrote it,
  through `deleteFederatedPostSubtree`, the cascade an ActivityPub `Delete` runs.
  It costs one indexed lookup. Before this, a post deleted on Bluesky stayed on
  Mention.
- An **update** is ignored. Bluesky has no post editing.

**Delivery and the cursor.** Delivery is at-least-once, so every handler is
idempotent on the record's AT-URI. A post that is already stored costs one query
and no AppView call. Commits are handed to handlers in stream order, in batches,
about once a second. The resume cursor is the `witnessedAt` of the newest frame
received before the batch, as unix microseconds. Jetstream reads a value of 1e15
or more as a timestamp and resumes from it inclusively, and unlike `seq` it is
valid on every instance. The cursor is stored in `jetstream_cursors` (row
`bluesky`), at most every few seconds and on stop. It only moves past work that
was handled:

- **One event never holds the stream.** A handler that throws on a batch is
  called again one commit at a time, so the rest of the batch is stored. A
  commit that still throws is retried in place, up to five attempts over about
  half a minute (enough for the AppView, Oxy or the database to come back), and
  is then dead-lettered: an error log `[jetstream] dead-lettered an event that
  kept failing` with its `did`, `collection`, `rkey`, `operation`, `timeUs` and
  `errorClass` (with the SQLSTATE of a database error), a count in
  `jetstream_dead_letter_total` (by collection and error class), and the
  handler's `skipped` hook: the post handler puts a followed account's skipped
  post back in the periodic read. The cursor then moves past it. Until 2026-12
  a throw dropped the connection and replayed the batch from the last cursor
  with no bound, so an event that always failed (a follow batch naming the same
  edge twice failed its upsert every time) stopped the cursor for good.
- **Nothing received is dropped.** A queue that reaches its bound (about a minute
  of events) pauses the stream: the connection is closed until the queue is
  handled, then reopened at once, on the same origin, after the newest frame
  received. A dropped connection also resumes after the newest frame received,
  and its queue is still handled. Until 2026-12 both dropped the queue and
  replayed it after a backoff that never reset, so a stream more than a minute
  behind advanced a few seconds of stream time a minute and never caught up.
- **Reconnects after a close or a stall back off** exponentially, up to a minute,
  and the backoff resets after a connection has stayed up. Each reconnect moves
  to the next origin, so a degraded instance is left behind; the timestamp
  cursor is valid on every one.
- **Lag is published and alerted.** Every second the leader sets
  `jetstream_lag_seconds` (how far the handled cursor is behind live), and while
  it is past 5 minutes (the lag at which the stream reads as unhealthy below) it
  logs the error `[jetstream] ingestion is behind live` once a minute, then
  `[jetstream] caught up with live`. Reconnects are counted in
  `jetstream_reconnect_total` by reason (`closed`, `stalled`, `backpressure`).
- **A stream that falls behind live is reconnected.** An instance can stay
  connected while delivering a trickle of old events (us-east on 2026-11-04: one
  event a second, then none, while us-west delivered fifty). Every two minutes
  the consumer checks that the stream's own clock, the newest `witnessedAt`,
  advanced by at least half the time that passed. A live tail advances one for
  one and a replay faster, so one that does not has stalled.
- **An outage longer than Jetstream's replay window** (36 h) starts at the oldest
  event it still has, with an `OutdatedCursor` notice in the log. The periodic
  author-feed sync covers the gap: it is back on its short cadence for as long as
  the stream is behind.

### Likes, reposts and follows

`engagementHandlers.ts` keeps the remote graph mirror and the Bluesky engagement
import ([fediverse](./fediverse.mdx)) current between their crawls. It works only
between accounts Mention already holds.

- **Every commit is matched in memory first.** These collections are most of
  Bluesky's traffic. On 2026-11-04 the like stream alone was about 330/s and
  210 KB/s, against about 50 posts/s. Each commit is matched against the
  Bluesky accounts known here (`createKnownBlueskyAccounts`). That set holds
  every `atproto` actor and every Bridgy Fed actor that is linked to an Oxy
  user and not suspended, keyed by DID. It is read with two index scans every
  five minutes. Only a commit by a known account reaches the database. Nothing
  is minted for a stranger.
- **Like.** A known account's like of a stored post is materialized with the
  like record's AT-URI as its id. The unlike tombstones that id. A like first
  read from `getLikes` has no record id, so its unlike waits for the next
  engagement import.
- **Repost.** A known account's repost of a stored post becomes a boost under
  the repost's AT-URI (`importAtprotoRepost`). A `getRepostedBy` sighting of the
  same repost is adopted first, so it is not stored twice. The unrepost deletes
  the boost through `deleteStoredAtprotoRecords`.
- **Follow.** An edge is added only when both hold:
  - its source is an account whose following the mirror crawls and may show
    (`remote_graph_crawls.following_state = 'visible'`);
  - its target is an account known here.

  Live edges are therefore a subset of what a crawl could store, between two
  accounts held here. An unfollow names only its record, so it deletes the edge
  by (source, `record_key`). An edge a crawl wrote has no record key and is left
  to the next crawl's prune.

Subscribing to the three collections adds about 20 GB a day of ingress to the
~4–6 GB the post stream costs. It still uses one connection.

### Our own accounts

Mention publishes its users on Bluesky from its own PDS
([bluesky-native](./bluesky-native.md)). What Bluesky does to those accounts
arrives on the same stream, through the same handlers, with no new
subscription. The set of our active DIDs (`atproto_accounts`, status `active`)
is held in memory (`connectors/atproto/ownAccounts.ts`) and re-read every minute;
`refresh()` makes the next read reload it. **While it is empty, none of the
paths below runs**: the handlers behave exactly as above.

- **Our own commits are skipped.** Every write Mention makes comes back on the
  stream; a commit authored by one of our DIDs is never imported, in any
  collection. The post mapper also never imports a post view authored by one of
  our DIDs, whatever asked for it.
- **Replies, quotes and mentions.** A post whose reply parent or root is our
  record, whose embed quotes our record, or whose `#mention` facet names our DID
  is imported by its AT-URI (`importPostsByUri`) whoever wrote it: with the
  followed import when its author is followed here, otherwise as `inbox_mention`,
  under Bluesky's moderation labels and the domain policy
  (`connectors/atproto/postPolicy.ts`, the rule a thread's replies meet). The
  mapper resolves an AT-URI of our record to the local post it was published
  from (`findStoredAtprotoPosts`, through `atproto_records`), so the reply joins
  the local thread and the quote links the local post; a mention of our DID
  resolves to its local user without a profile read. Our records are never read
  from the AppView as context. Then the notifications an ActivityPub reply,
  quote or mention sends (`connectors/shared/inboundNotifications.ts`), only for
  posts this call created. A post the AppView has not indexed yet throws, so the
  consumer tries the commit again.
- **Likes and reposts** of our record are stored as for a stored post (the like
  under the like record's AT-URI, the repost as a boost under its own), plus the
  like or boost notification when the row is new. Unlike and unrepost remove them
  by record.
- **Follows** of our DID: the Oxy edge is written as for an ActivityPub `Follow`
  (`bridgeFollowEdge`), the inbound follow is stored in `federated_follows`
  (network `atproto`, the follow record's AT-URI as `activity_id`), and the user
  is notified once per follow record. An unfollow (the delete of that record)
  removes the edge and the row. A follower who cannot be resolved yet throws, so
  the commit is tried again; a self-follow and a follower a community here banned
  write nothing.

Interacting with our content is what lets a stranger's account be created here,
the rule of an inbound ActivityPub activity: the author, liker, reposter or
follower is resolved through Oxy (`fetchAndUpsertAtprotoProfile`) unless Mention
suspended it or its handle is on a blocked domain, and is then remembered as a
known account so its later unlike, unrepost or unfollow matches in memory. An
account is `active` only while its user shares to the fediverse and Bluesky, so
the set is also the consent check. Blocks between the accounts are refused by
the notification writer, as for every notification.

### Adding a collection (the extension point)

To follow likes, reposts or follow edges, write a `JetstreamCollectionHandler`
(`JetstreamConsumer.ts`):

```ts
const likeHandler: JetstreamCollectionHandler = {
  collection: 'app.bsky.feed.like',
  async handle(commits) {
    // Every like and unlike, from every account, in stream order.
    // Filter to the ones that are ours; be idempotent on commit.uri.
  },
};
```

Then add it to `jetstreamHandlers()` in `connectors/atproto/jetstream/index.ts`.
That is all. The consumer subscribes to every listed collection (up to 100),
batches, retries, dead-letters, and shares the one cursor. A handler throws only
for a failure that may pass: a throw retries its commits one at a time, and one
that keeps failing is skipped (`skipped` is told). `deleteStoredAtprotoRecords`
(`postHandler.ts`) deletes a stored post or boost by the record's AT-URI, which
is what an unrepost needs: an author-feed import stores a repost as a boost under
the repost's own AT-URI. A new collection multiplies the stream's volume (likes
alone are several times the posts). Check the bandwidth before adding one.

### Deploying

No infrastructure change is needed. The stream runs inside the existing backend
service's leader task and leaves through the same NAT as every AppView read.

1. Merge. The deploy's migration one-shot creates `jetstream_cursors`
   (`0115_jetstream_cursors`, pre-deploy phase, a new empty table).
2. The new leader logs `[jetstream] connecting`, then `[jetstream] deleted posts`
   and `imported posts` lines. The first start has no cursor, so it begins at the
   live tip.
3. To turn it off, set `ATPROTO_JETSTREAM_ENABLED=false` on the task definition
   (the backend-config workflow) and redeploy. The periodic sync keeps working.
4. Optional, later: when the API and worker roles are split, nothing changes
   here. The stream follows the scheduler leadership onto the worker service.
