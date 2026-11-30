# Federation behaviors and edge cases

Deep detail behind the rules in `AGENTS.md` § Federation rules. Read
`docs/fediverse.mdx` first for the protocol surface and connector contract —
this file is the accumulated edge-case knowledge on top of it.

## Protocol support at a glance

What Mention speaks, compared with Mastodon 4.7. "Oxy" means the work belongs
to oxy-api or `@oxy.so/federation`, and Mention adapts once it ships.

| Feature                                             | Status                                                  | Where                                                                          |
| --------------------------------------------------- | ------------------------------------------------------- | ------------------------------------------------------------------------------ |
| HTTP signatures, draft-cavage `rsa-sha256`          | Supported                                               | `@oxy.so/federation`, signing in oxy-api                                       |
| HTTP signatures, RFC 9421                           | Not yet (Oxy)                                           | [OxyHQ/oxy#1502](https://github.com/OxyHQ/oxy/issues/1502)                     |
| FEP-521a keys (Ed25519 / ML-DSA-44)                 | Not yet (Oxy)                                           | [OxyHQ/oxy#1502](https://github.com/OxyHQ/oxy/issues/1502)                     |
| FEP-8b32 Object Integrity Proofs                    | Not yet (Oxy)                                           | [OxyHQ/oxy#1502](https://github.com/OxyHQ/oxy/issues/1502)                     |
| FEP-e232 quote `Link` tag, FEP-044f `quote`         | Supported, in and out                                   | `extractApQuoteUri`, `buildCreateNoteActivity`                                 |
| FEP-8967 link previews, inbound                     | Card text kept as a fallback                            | `apLinkPreview.ts`, `post_link_previews`                                       |
| FEP-8967 link previews, outbound                    | Not yet (Clarity)                                       | [OxyHQ/Clarity#74](https://github.com/OxyHQ/Clarity/issues/74)                 |
| `Move` to a local account                           | Supported (Oxy applies it)                              | `move.service.ts`                                                              |
| `Move` between two remote servers                   | Recorded and shown; follows not moved (Oxy)             | `recordRemoteMove`, [OxyHQ/oxy#1502](https://github.com/OxyHQ/oxy/issues/1502) |
| Remote handle changes                               | Supported                                               | `freeStaleHandle` in `actor.service.ts`                                        |
| FEP-1b12 communities (Lemmy, PieFed, Mbin), inbound | Posts and comments, as their writers'                   | `apRelay.ts`, `apCommunity.ts`                                                 |
| FEP-1b12 communities hosted here, outbound          | Members' posts relayed as `Announce`; removals and bans | `communityRelay.ts`, `communityPosting.ts`                                     |
| Private signing keys at rest                        | None stored in Mention (custody in oxy-api)             | migration 0061                                                                 |

## Inbound signature policy (`FEDERATION_SIGNATURE_POLICY`)

Beyond verifying, `@oxy.so/federation` can require a minimum an inbound HTTP
Signature covers; the `signaturePolicy` module there lists the minimum and what
each fediverse server signs. Mention applies it at both `/ap` inboxes
(`connectors/activitypub/inboundSignaturePolicy.ts`):

| Value              | Effect                                                               |
| ------------------ | -------------------------------------------------------------------- |
| `off`              | No minimum is applied or counted.                                    |
| `report` (default) | Every verdict is the same as `off`; each signature is counted.       |
| `enforce`          | A request short of the minimum is refused (401) before its key read. |

The hosts a signature may name are the federation domain, the actor domain
(every actor document advertises its inboxes there) and the host of
`MENTION_API_ORIGIN`, which serves the same routes directly. No actor document
points at a web or API alias host, so those are not listed; a delivery signed for
one would show as `host-unexpected`.

**Metrics** (CloudWatch EMF, `Mention/Backend`, log properties, so read them in
Logs Insights):

- `federation_signature_evaluation_total` by `mode`, `outcome`, `software`,
  `compliant`: one count per evaluated request. The denominator.
- `federation_signature_violation_total` by `mode`, `outcome`, `software`,
  `sender_host`, `violation`: one count per violation, so a request lacking two
  things counts twice.

Only `outcome=accepted` is authenticated. A rejected evaluation is whatever the
caller sent: its `sender_host` is `unauthenticated` and its `software` is only a
claim. Each backend process names the first 64 software/host pairs it sees fall
short; later ones are `other`.

```
filter ispresent(federation_signature_evaluation_total) and outcome = "accepted"
| stats sum(federation_signature_evaluation_total) as requests by software, compliant
```

```
filter ispresent(federation_signature_violation_total) and outcome = "accepted"
| stats sum(federation_signature_violation_total) as violations by software, sender_host, violation
| sort violations desc
```

**Before `enforce`:** at least 72 hours of `report` data, and every accepted
violation accounted for. What `enforce` would newly refuse is the
`outcome=accepted, compliant=false` share: it should be under 0.1 % of accepted
requests, with no software and no server people here follow among them (check
`software` rows one by one: a small server's whole traffic can hide in a low
total) and no unexplained `other` host. A `host-unexpected` for a host of ours
means the list above is wrong, not the sender.

In `enforce`, refusals show as `outcome=rejected, compliant=false`, without a
host. Switching is setting the repository variable `FEDERATION_SIGNATURE_POLICY`
and redeploying the configuration; going back is deleting it (the default,
`report`) the same way ([behaviour switches](./AWS_DEPLOYMENT.md#behaviour-switches)).
Every switch on this page is set that way.

## A handle that changed hands

`federated_actors.acct` and `(domain, username)` are unique. A remote account
can rename (a new `preferredUsername` on the same URI). Its old handle can then
be taken by another account, or a deleted account's handle can be reused. Either
way, the cache still has the OLD holder under that handle, and the new owner's
upsert collides.

On that collision, `upsertActorFreeingStaleHandle` (`actor.service.ts`)
re-fetches the stale holder and retries the upsert once:

- **It renamed**: the refresh moves it onto its new handle.
- **It is gone** (410, tombstoned): `releaseGoneActorHandle` moves its handle to
  `<name>~gone-<id>@<domain>`, a spelling no WebFinger handle can have. The row
  and everything keyed on its URI stay.
- **It still claims the handle, or is only unreachable** (404, timeout): the
  write is refused as before. Taking a handle a live actor holds would let one
  server hijack another's identity, which is what the constraints exist to stop.

## Our own handles on a separate domain (`FEDERATION_HANDLE_DOMAIN`)

Off by default. With `FEDERATION_HANDLE_DOMAIN=mention.org` and the account in
`FEDERATION_HANDLE_DOMAIN_ACCOUNTS` (usernames, or `all`), a local account's handle
is `@user@mention.org` while its actor id, inbox and keys stay
`https://mention.earth/ap/users/user`: Mastodon's `LOCAL_DOMAIN`/`WEB_DOMAIN` split
(docs/mention-org-domain-move.md, Phase 3). The one decision is
`federationHandleDomain.ts`, a pure function of the username and the configuration.

- **WebFinger** (`webfingerHandleDomain.ts`): for a switched account, on any host,
  `acct:user@mention.org`, `acct:user@mention.earth` and the actor URL all answer
  `subject: acct:user@mention.org`, aliases `[actor id, <web origin>/@user,
  acct:user@mention.earth]`, the `self` link unchanged and the profile page on the
  web origin. The engine still answers 404, 410 and 400; only its 200 answer for
  exactly that account is rewritten, after the Redis JRD cache, which keeps the
  engine's own answer. Everyone else answers as before.
- **Actor**: FEP-2c59 `webfinger: "user@mention.org"`, read by Mastodon 4.6+ (on
  fetch) and 4.7+ (on `Update`). `url` stays on mention.earth, because Mastodon
  drops a `url` whose host is not the actor id's.
- **Telling followers**: `scripts/announceFederationHandles.ts` sends one
  `Update(Person)` per account whose handle changed since it was last announced
  (a Redis hash), batched and paced against the delivery queue. The same run
  after unsetting the variable announces the old handle again (rollback).
- The config refuses a handle domain this service does not answer WebFinger on.
  The frontend shows the handle from `EXPO_PUBLIC_FEDERATION_HANDLE_DOMAIN`, which a
  build cannot vary per account, so it is set only once the backend is on `all`.

## A remote account that moved to another server

A `Move` whose target is another server cannot be applied by Oxy today. Oxy only
moves accounts onto local ones. Before forwarding the Move to Oxy,
`recordRemoteMove` (`move.service.ts`) makes the same bilateral check Mastodon
makes. The engine has already verified that the old actor signed the Move, and
the target, fetched fresh, must list the old actor in `alsoKnownAs`. If both
hold, it writes `federated_actors.moved_to`. The profile-design DTO carries it
as `remote.movedTo { handle, actorUri }`, and the profile shows "This account
has moved to @handle" (`ProfileMovedNotice`). The actor resolver cannot see
`movedTo`, so a profile refresh leaves the recorded move in place. Local follows
are not moved; that is OxyHQ/oxy#1502.

## A remote account that deleted itself

Mastodon announces an account deletion as `Delete { actor: X, object: X }`.
`handleDelete` (`inbox.service.ts`) tombstones the actor at once through the same
`tombstoneGoneActor` a `410` on its next fetch would reach: the row is suspended
and Oxy archives the linked identity. Only the verified signer can name itself, so
a `Delete` whose object is some other actor matches nothing. Its stored posts stay
until the purge below removes them.

## A post deleted at its origin

A removal that comes from a post's own network (an inbound `Delete`, a Bluesky or
Instagram deletion, the federated cleanup scripts) goes through
`deleteFederatedPostSubtree`, and takes back only what came from there:

- **Replies people here wrote stay.** A direct reply leaves with the post only
  when it carries federation provenance and Oxy says its author is federated (or
  it has no author). Any other one stays as a reply with no parent (`is_reply` keeps it out of the root
  feeds, as after an account erasure). A reply whose author Oxy does not answer
  for stays too. Boosts of the post still go with it.
- **Legacy rows stored with no actor URI** are matched when their activity id is
  under the signing actor's own path (`actorlessPostOfActorSql`; never for an
  actor at a host's root). The object id selects the row through its index and the
  path only filters it. A delivered transport copy does not make such a row the
  signer's.
- **A post a person here owns now stays as it is.** A Move or an identity
  projection re-owns a source's posts; an inbound ActivityPub `Delete` or a
  Jetstream record delete then removes nothing, and an inbound `Update` rewrites
  nothing. Oxy is asked first who owns the
  post (`isAccountHere`, 3 s), because the rows here miss a person with no
  signing key and no follow edge yet: a listed non-federated account, or an
  unlisted one with a signing key or follow edges of its own here, is a person
  here.
- **When Oxy cannot answer**, the post is removed only if the signer stamped it
  and its account has no signing key and no follow edge here. Anything else is
  kept and the activity fails, to be retried.
- **A removal job** (a `Delete`, direct or relayed; `queue/inboxRemoval.ts`)
  stores only the fields it needs, and waits longer than the ordinary five
  attempts for two failures: an owner Oxy could not name (13 waits over about
  three days) and a connection or timeout error (6 waits, under four hours).
  Anything else keeps the ordinary budget. At most `INBOX_REMOVAL_MAX_DELAYED`
  removals wait at once, each with at most `INBOX_REMOVAL_MAX_DATA_BYTES` of data;
  `federation_inbound_removal_retry_total` counts the waits and the refusals. A
  job that gives up stays `failed`, and a redelivery replaces it. With no queue
  the same schedules run in memory (`queue/inboxInline.ts`) and a restart loses
  them.
- A `Delete` naming an id that could never be stored here is ignored.
- Cached copies of the replies and continuations that stay are dropped.

## Purging a deleted account's content

`scripts/purgeGoneActorContent.ts`
(`connectors/activitypub/goneActorContentPurge.ts`) removes the posts of ActivityPub
actors that are tombstoned here and gone at their origin. Irreversible, and a dry
run unless `DRY_RUN=false` with
`CONFIRM_ADMIN_MUTATION=purgeGoneActorContent`. Nothing schedules it.

An actor is purged only when all of these hold at purge time:

- its row is `suspended`, has no `moved_to`, and has been untouched for
  `PURGE_MIN_TOMBSTONE_DAYS` (default 7);
- its origin answers the actor URI with `410 Gone` or a `Tombstone` naming it.
  `404`, `401`/`403`, `5xx`, a redirect, a timeout or a blocked domain keep
  everything;
- its account is federated: Oxy lists it as such, or, for the account Oxy
  archived (which no read lists), Oxy accepts the actor-gone report again. A dry
  run cannot ask the second and counts those actors in `actorsAccountPending`.

Of that actor's posts, one stays when anyone not provably federated authors or
co-authors it, or another transport also delivered it. No reply is swept along:
other people's replies stay with no parent. Not reached: legacy rows with neither
an actor URI nor an author. `PURGE_ACTOR_URI` narrows a run to one actor (set but
empty or not a URL, the run is refused); `PURGE_ACTOR_LIMIT` (100),
`PURGE_POST_LIMIT` (5000) and `PURGE_BATCH_SIZE` (25) bound it, the backfill
throttle paces it, and a live run resumes from its cursor. A dry run starts after
that same cursor and writes nothing; it is not bounded by `PURGE_POST_LIMIT`, so
its counts may span several live runs.

## A remote account's pinned post, live

A Mastodon pin is `Add { object: <status>, target: <featured> }` and an unpin is
`Remove`. When the target is the signer's own stored `featuredUrl`,
`handleFeaturedChange` re-reads that collection through `syncFeaturedPost`, so an
unpin falls back to the account's previous pin exactly as its profile shows it.
Any other collection (a Lemmy community's moderators or featured posts) is
ignored. The engine hands `Add`/`Remove` to the app from `@oxy.so/federation`
2.14.0; before that they are dropped as unhandled and the pin changes on the next
profile sync.

## A remote poll

A `Question` (Mastodon, Pleroma, Misskey, GoToSocial) is stored as a post that
carries a Mention poll, on every ingest road (`AP_POST_OBJECT_TYPES`). The shared
builder reads the choices (`oneOf`, or `anyOf` for several), each choice's
`replies.totalItems`, and the deadline (`closed`, else `endTime`; a poll with
neither never ends) in `apPoll.ts`; `syncFederatedPoll` (`pollRepository.ts`) is
the one writer. The origin's tally lives in `poll_options.federated_vote_count`
(NULL on a local poll, whose tally is its `poll_votes` rows) and is what readers
see. `votersCount` is not stored: a Mention poll shows per-option counts only.

- **Tally refresh.** An `Update(Question)` without `updated` (Mastodon stamps it
  only on an edit) overwrites the tallies and deadline and leaves the post as it
  was. One with `updated` is an edit: the body is re-applied, and a poll whose
  choices changed is replaced along with its ballots, as the origin resets them.
- **A local vote** is recorded as a ballot, counted into the origin's tally until
  the next refresh, and delivered to the poll's author as Mastodon's vote: a
  `Create(Note)` whose `name` is the option and whose `inReplyTo` is the
  `Question` (`federatePollVote`). The delivery policy accepts that shape only
  for one of a mirrored remote poll's own options, so a vote cannot carry free
  text. Best-effort, like a Like.
- **A vote from elsewhere** on a remote poll we mirror is the origin's to count,
  and is dropped.

## A federated post's own link card (FEP-8967)

A server implementing FEP-8967 attaches each previewed link as `{ type: 'Link',
href, preview: { name, summary, image, … } }`. `extractApLinkPreviews` keeps only
the card's text, from https links, as plain text, capped and deduplicated. All
three ingest paths store it in `post_link_previews` with
`storeRemoteLinkPreviews`, best-effort:

- the inbox `Create`;
- the inbox `Update`, which replaces the cards;
- the outbox backfill, for inserted rows only.

Hydration (`buildClarityDocumentMap`) shows a stored card only for a link
Clarity has NO document for, whether pending or given up on, and only on the
post that carried it. Two rules keep it safe:

- **No image.** A remote image URL would send every reader's request to a host
  the author chose.
- **Keyed by post, not URL.** Otherwise one server could rewrite the card of a
  link on everyone else's posts.

Seeding Clarity from these cards, and emitting `preview` on our own Notes, needs
Clarity: OxyHQ/Clarity#74.

## A reposted post: whether we can rebuild it depends on what arrived

Three shapes reach us and they are NOT interchangeable. The rule is the same
one every time — structure comes from structured fields, never from the body
— and the outcome differs only because what the sender chose to include
differs.

- **A real `Announce`** — an ordinary boost. Nothing special.
- **A quote** — the reference arrives in `quote` / `quoteUri` / `quoteUrl` /
  `_misskey_quote` or the FEP-e232 `Link` tag. `extractApQuoteUri` reads all
  of them, and a quoted post we do not hold is FETCHED through
  `ensureQuotedNote` → `ensureFederatedNote`, the same signed, SSRF-safe,
  depth-capped import a boost and a reply ancestor use. Mastodon ALSO renders
  such a post's body as `RE: <url>`; that is a rendering for clients that
  cannot show quotes, and it is never the source — a body carrying `RE: <url>`
  with no quote field yields no quote, and a test pins it.
- **A bridge-flattened retweet** — mastox.eu publishes a plain Note, authored
  by the RETWEETER, opening `RT: @original` (the author sometimes tagged as a
  mention), and carrying nothing else: `inReplyTo` null, no quote field, no
  link to the upstream post, no tweet id. There is nothing to rebuild from, so
  these are DROPPED at ingest (`isBridgeFlattenedRetweet`) rather than
  published under a byline that did not write them. The decision is made on
  the bridge's own text, a mention anchor counting as the `@handle` it shows,
  before Mention resolves anything; deciding on the stored body instead let
  every tagged retweet through as `RT: [mention:…]`. Reading the `RT:` prefix
  is the one place a body decides anything, and it is scoped to actors on a
  reviewed bridge because a false match destroys a real post.
  bird.makeup does NOT flatten: it sends a real `Announce` whose object is the
  original tweet, attributed to its author and fetchable by its tweet id, and
  `importAnnounce` stores it as a boost. That is the one verifiable source of an
  X retweet, which is why an X account should be followed through bird.makeup
  when bird.makeup carries it (the transport an identity is followed through is
  Oxy's to choose).

Do not "fix" the third case by parsing the prefix into an author and fetching
them — that reconstructs from prose a relationship the bridge already
destroyed, and it is the fragility that was deliberately removed from the
identity path.

## An inbound boost or edit nobody here asked for

`FEDERATION_INBOUND_GATE` (`off`, `shadow` (default) or `enforce`;
`connectors/activitypub/inboundGate.ts`) decides, from rows already held and
before anything is resolved, fetched or written, whether an inbound activity gets
that work:

- **A boost** (an `Announce` of an object): the booster is followed here, or the
  boosted post is a local one: written here, or federated in and now belonging to
  an account here (no remote actor row names its author, or the author holds a
  signing key or a follow edge of a local account; decided from those rows, without
  asking Oxy). A followed community that boosts by IRI is a followed booster, and a
  follow of a Bluesky account covers its Bridgy Fed actor. A pending follow is not
  a follow, as for a `Create`.
- **A relayed `Create`** (below): the community is followed, or the embedded
  copy's author is, or its object replies to or mentions a local user — the
  `Create`'s own grounds, asked before the activity is verified at its origin.
  An embedded copy that does not say who the post is for (no object, or neither
  `to` nor `cc`) is not judged: the `Create`'s own gate decides on the verified
  one. Relayed `Update`, `Delete`, `Like` and `Undo` are not asked: they only act on
  what is already held.
- **An `Update` of a post**: the post is looked up first and the sender resolved
  only when it is held. An unheld one takes the `Create` path, whose gate comes
  before the resolution.
- **An `Update` of an actor**: the actor is already held.

`shadow` counts every verdict in `federation_inbound_gate_total` (`activity`,
`decision`, `reason`, `mode`) and changes nothing. In Logs Insights:
`filter ispresent(federation_inbound_gate_total) and decision = "drop" | stats
sum(federation_inbound_gate_total) by activity, reason, mode`.

`Undo`, `Delete` and `Like` are not asked.

## A community relays its members (FEP-1b12)

A Lemmy, PieFed or Mbin community is an ActivityPub `Group`. Members address
their activities to it, and it re-sends each one to its followers wrapped in an
`Announce` it signs: `Announce { Create { Page } }` for a post,
`Announce { Create { Note } }` for a comment, and the same for `Update`,
`Delete` and every vote. Read as a boost, that is a boost of a `Create`, which
is not a post, so every community post was dropped.

`resolveAnnouncedActivity` (`apRelay.ts`) is the one reader of an `Announce`,
for the inbox and the outbox backfill alike. An embedded object whose type is an
activity is RELAYED: the inner activity is processed as if its own actor had
delivered it, so the post is the member's and every ownership check (an
`Update` or `Delete` of the post) scopes to the member, never to the community.
Anything else is a boost, as before.

- **Verification.** The embedded activity is trusted only when it, its actor and
  any object it embeds share the relaying community's origin, whose key signed
  the delivery: that server already speaks for every account on its origin, so
  the embedded copy grants it nothing it could not deliver directly (FEP-fe34's
  origin rule). Otherwise — a member of another instance, the common case in a
  big community — the activity is re-fetched by its id from its own origin
  through `fetchFromOrigin` (signed, SSRF-safe, redirects re-validated, the id
  must come back unchanged with an actor on the same origin), and that copy is
  processed. One that does not verify is dropped.
- **What is dropped before any fetch.** `Dislike` and `Undo(Dislike)` (Mention
  takes no downvote from the fediverse); `Lock`, `Add`/`Remove`, `Block` and
  `Flag` (community moderation Mention does not model); a nested `Announce`; and
  every vote on a post that is not LOCAL. A community relays every vote on every
  post and comment, which is most of what it sends, and Mention records
  engagement aimed at its own users' posts, never a mirror of a remote tally.
- **The follow gate.** A relayed `Create` is kept when the COMMUNITY is followed
  here, as well as on the usual grounds (its author is followed, or it replies to
  or mentions a local user). Deliveries only arrive for communities somebody
  follows.

A `Page` (a Lemmy post) is stored like a `Note` through the same builder, with
two fields a `Note` does not have, read only from `Page` and `Article` (a
`Note`'s `name` is a Mastodon poll vote):

- **Title** — the AS2 `name`, one plain-text line in `posts.content_title`. It is
  never folded into the body.
- **Link** — a link post's `attachment` of type `Link`, in
  `posts.content_link_url`. Hydration previews it like a link in the body, first,
  and the card's title links to it. A `Link` to an image or video (a Lemmy image
  post) is media instead.

Lemmy declares `language` as `{ identifier, name }`, and `und` declares nothing
(`declaredApLanguage`).

**The community a post was written in** is `posts.community_oxy_user_id`, the
community's Oxy account. `resolvePostCommunity` reads it from the object's
`audience` (or, for older Lemmy, a `to`/`cc` addressee that is already a known
community). Any server can write any `audience`, and a community's profile lists
its posts, so the claim is accepted only when the community vouches for the post:
it relayed it, or the post is on the community's own origin. A reply-ancestor or
boost import of a cross-instance post therefore stores none; the relayed copy
does. Whether an actor is a community is `communityAccountIds`
(`services/federation/community.ts`): Oxy's account kind, `community`, read
from the user-summary cache. Oxy records the kind with `@oxy.so/federation`'s
actor-type table (`accountKindForActor`), which also reads
`postingRestrictedToMods`: a PeerTube channel or a moderators-only `Group` is a
`channel`, not a community. Only a `Group` actor is looked up, since no other
type maps to `community`. The card renders the writer's byline with an
"in !name@instance" context row (`PostCommunityRow`); a reply does not repeat
its thread's community.

**A community's profile** lists the posts written in it: the profile feed's
third branch (`fetchAuthored`), on the partial `post_community_chrono_v1`
(migration 0087; build it `CONCURRENTLY` first on a large database, see the
migration). The outbox backfill of a community is bounded exactly like any
actor's: 20 candidates per profile view behind the 15-minute cooldown, 100
activities for the recent backfill, at most 100 items inspected per page. A
community's outbox lists its posts, never its comments, and Mention does not walk
a post's `replies`, so a view of a large community imports its latest posts and
nothing else. Comments arrive by delivery, to followers of the community.

**Following a community** puts its posts in the Following feed, chronological
and the For You following lane alike. A community is followed like any account,
but its posts are its members', so no author clause reaches them:
`mergeFederatedFollowIds` returns which accepted follows are communities
(`communityAccountIds` over the actor rows it already loads), and `followedCommunitiesSql` adds them as a
PUBLIC-only branch on `post_community_chrono_v1`, inside the same recency window.
A community follow, like a list, grants no followers-only access to the members.
The branch exists only for a viewer who follows a community. Blocks and mutes
still apply to the writer, and to the community itself
(`UserPrivacyManager.excludesPost`).

## A community hosted here (FEP-1b12, outbound)

A Mention community is an Oxy account of kind `community`, created like a
channel (`POST /accounts`, the creator its owner) and moderated by its ACTIVE
MEMBERS — the people Oxy lists at `GET /users/:id/moderators`. It is a `Group`
whose actor (`@oxy.so/federation`) names that list in `attributedTo` and
`moderators` and says `postingRestrictedToMods: false`; the engine serves the
collection at `/ap/users/<name>/moderators`. Joining is following it; a remote
`Follow` is accepted like any other.

- **Posting.** `POST /posts` with `communityOxyUserId` writes a post IN it: the
  post stays its author's and carries the community in
  `posts.community_oxy_user_id`, the same column the ingest fills, so the
  community's page, the "in" row and the members' Following feed need nothing
  new. A reply takes its thread's community and names none itself. The one gate
  is `resolveNativePostCommunity` (`services/communities/communityPosting.ts`):
  a ban is a 403; a boost, a post published as another account, a non-public
  post, a reply naming a community or an account that is not one hosted here is
  a 400. A community post may carry a title (`content.title`, one plain line,
  200 characters, Lemmy's cap); a titled top-level post federates as a `Page`
  with that `name`, everything else as a `Note`.
- **Relaying.** The member's own `Create` names the community as `audience` and
  in `cc`, goes to the member's followers as usual, and the community then
  re-sends it, wrapped in an `Announce` it signs, to the community's followers
  (`connectors/activitypub/communityRelay.ts`). The same for an edit's `Update`
  and a deletion's `Delete`. The outbox, `featured` and the per-post
  dereference carry the same `audience`.
- **Remote members.** A `Create` addressed to a community hosted here (its
  `audience`, or a `to`/`cc` naming it), or replying in one of its threads, is
  kept without a follower. A banned author's is dropped silently. It is relayed
  only when it speaks for its own actor alone (`isSelfConsistentActivity`: the
  activity and its object on the actor's origin, the object attributed to the
  actor; the inbox already verified the signature) — otherwise it is stored like
  any federated post, outside the community. A remote member's `Update` of a
  post in the community is relayed under the same rule (`Announce { Update }`),
  and their `Delete` reference-only.
- **The outbox.** A community's outbox is the posts members wrote here in it, as
  the `Announce { Create }` it relayed each as — what Lemmy and PieFed backfill a
  newly discovered community from (`communityOutboxScope`,
  `announceCommunityPosts`). A remote member's post is its own server's to serve.
- **The relay gate.** `authorizeFederationDelivery` admits an `Announce` of an
  activity only from a community hosted here, about a post still written in that
  community (and, for a local post, still federatable), or a reference-only
  `Delete` (the moderator's `summary` allowed); and a `Block` only from a
  community naming itself as `target`.
- **Moderation** (`routes/communities.routes.ts`, gated by
  `assertCanModerateCommunity` with the moderator's own bearer). Removing a post
  clears its community — it stays its author's — and the community relays a
  moderator's `Delete` with the reason as `summary` (Lemmy's removal). A ban is
  a `community_bans` row: the person's posts and replies in it are refused here
  and dropped from the fediverse, and the community sends them a `Block` (an
  `Undo` lifts it). A banned REMOTE follower stops being one — the follow row and
  its Oxy edge go, which is what the Block does on their side (Mastodon
  unfollows a blocker, Lemmy unsubscribes a banned member) — and a later Follow
  is answered with `Reject` (`refusesFollower`, `@oxy.so/federation` 2.7.0). A
  banned LOCAL member keeps their follow: Oxy lets nobody but the person move
  their own follow graph, and a ban takes away posting, not reading what the
  community publishes in public. A moderator cannot be banned. Reports on a
  community's posts are ordinary reports.
- **Following feed.** The communities a viewer follows are the followed accounts
  posts were written in (`communitiesAmong` in `services/feed/viewerFollowGraph.ts`,
  one probe of `post_community_chrono_v1` each), hosted here or remote alike.

## Posting into a remote community (FEP-1b12, outbound)

A post written here in a REMOTE community (Lemmy, PieFed, Mbin — any `Group`
Oxy records as a `community`) is the member's own `Create`, addressed the way a
Lemmy user's instance addresses one: `audience` and `cc` name the community, a
titled top-level post is a `Page` with that `name`, and the activity is
delivered to the community's inbox beside the member's followers
(`resolveCommunityAudience`). The community announces it to its followers; the
copy it announces back to us is dropped, because the post is already ours
(`resolveAnnouncedActivity`, `own-activity`). A reply in its thread takes the
thread's community and goes the same way, so a comment carries `inReplyTo`, the
community `audience` and the parent author's `Mention`. Its `Update` and `Delete`
go to the community inbox too. The composer offers the communities the viewer
joined (`GET /communities/joined`: Oxy follows plus accepted federated follows,
narrowed by kind). The remote server enforces its own bans and rules.

**A thread** may be written in a community (thread mode): the root names it and
may carry the title, and each continuation, being a reply, takes the thread's
community — in Lemmy terms a post and its author's own follow-up comments. A
beast batch is n independent posts and is refused (400).

## Oxy owns bridge identity and public biography normalization

Mention resolves each source through Oxy's verified identity endpoint. It does
not identify mirror accounts from biography prose, match handles across
networks, or maintain its own source-profile derivation list. The public name,
biography, network handle and active aliases all come from Oxy.

Mention's `repostTransportPolicy.ts` is limited to the content rule above: known
transports can flatten reposts into misleading `RT:` bodies. It does not carry
identity or profile-normalization rules. Domain blocking remains Mention's
separate delivery/content policy in `federationBlockPolicy.ts`.

## Handles in synced text are qualified only where the result resolves

A handle written on another network means the account THERE, so ingest
qualifies it (`@openai` → `@openai@x.com`) via `qualifyBareHandles`, keyed on
`identityDomainOfActor` — which reads `networkAcct`, NOT `domain`: a
re-labelled actor's `domain` still addresses the bridge.

It answers for re-labelled actors ONLY. An ordinary instance's `@alice`
already means alice there and already resolves, so qualifying it would
lengthen the body of every federated post to say what the reader could
already act on — measured before scoping it: 1,266 of 5,000 sampled posts,
all ordinary Mastodon content.

Mastodon negative-caches failed resolutions for minutes to hours. After
fixing a resolution bug, cache-bust by searching the full profile URL — a
different cache key than the plain `acct:` handle.

## A thread federates through `PostCreationService.federatePublishedPost`

A thread federates as N chained `Create(Note)`s from
`connectors/threadFederation.ts`, not from `PostCreationService` directly —
but `PostCreationService.federatePublishedPost` is now the ONE implementation
both the immediate-publish and scheduled-publish paths call. Before this,
`createThread` suppressed the whole side-effect stage (`skipNotifications`,
because it ran its own per-entry notifications and one socket emit), and the
federation stage sat behind the SAME early return — so a published thread
federated nothing while the identical thread SCHEDULED federated completely.
The named `skipFederationDelivery` flag was never the cause; removing it
alone was a no-op.

- **Root-only is not a smaller version of this.** All three AP author
  surfaces filter `parentPostId: null` (outbox count, outbox page,
  `featured`) and a Note we emit advertises no `replies` collection, so a
  continuation that is not PUSHED is unreachable by every other means.
- **Enqueues are ordered, arrivals are not, and that is accepted.** One
  BullMQ job per inbox at `DELIVERY_WORKER_CONCURRENCY` across several
  tasks. Measured against Mastodon's source: a continuation whose parent is
  not yet resolved is dropped from every home timeline (`feed_manager.rb`,
  `reply?` comes from `inReplyTo` being present regardless of resolution);
  `ThreadResolveWorker` then fetches the parent from our dereference route
  and, from v4.3.0 only, re-runs distribution — on 4.2 and older it stays
  out of home timelines permanently while remaining correct in the thread
  view. DISPLAY order is always safe (`Mastodon::Snowflake` derives the id
  from `created_at`). A same-account thread is the well-behaved case:
  `feed_manager.rb` exempts a self-reply from the "reply to somebody you do
  not follow" filter.
- **A chain STOPS at the first entry that does not go out**, consent
  included. Federating an answer to an entry that stayed home publishes that
  author's handle (`Mention` tag) and their post's URL (`inReplyTo`) to every
  receiving instance even though both 404 — a leak, not a gap — and it
  dangles besides. A beast batch has no chain, so one silent account removes
  only its own posts.
- **A cross-account thread also delivers each entry to the OTHER
  participants' remote followers.** That makes those instances HOLD the
  whole conversation; it does NOT put the entry in anyone's timeline —
  Mastodon fans out from the STATUS AUTHOR's own followers
  (`FanOutOnWriteService#deliver_to_all_followers!`). Do not read it as
  reach. Carried by the registry's local optional capability
  `deliverToExtraAudiences`.

## Cross-protocol merge

Oxy decides it. One Bluesky account held natively over atproto and again over
ActivityPub through Bridgy Fed resolves to ONE Oxy identity because every
connector asks Oxy's `/federation/identities/resolve` with the source actor
URI (`connectors/oxyIdentity.ts`) and takes the user and `canonicalAcct` it
returns. Mention keeps no merge, alias or equivalence logic of its own, so
discovery order cannot change the answer (OxyHQ/oxy#1253).

## Oversized objects

A note is refused whole, before its text is read, when its `content`, any `contentMap`
language, its `summary`, the `name` of a `Page`/`Article` or a link card's `name`/`summary`
is longer than `FEDERATION_MAX_CONTENT_LENGTH` (`isOversizedApNote`). A new one is not
stored, an `Update` carrying one leaves the post as it was, and the discovery screens drop it.

## Which accounts the discovery backfill copies (`importAdmission.ts`)

The discovery backfill (`FederationJobScheduler.runRecentOutboxBackfillForActor`)
walks resolved remote accounts and copies their recent posts. On 2026-11-24 it was
22% of all imports while accounts a local user follows were about 0.2%, on a
database that had run out of I/O credit. So:

- **An account a local user follows** (accepted outbound `federated_follows`) is copied in
  full, as before.
- **Any other account is on probation:** at most `PROBATION_POST_LIMIT` (20) posts, and each
  note is judged on its **content**, not on follower counts (see _Which screen judges_ below).
- **An X account through a bridge that nobody follows** is not copied by discovery at all.
- A reposted post still imports that one post and its author, never the author's other posts
  (the `boost_dependency` road is not touched). Profile views read their own page
  (_What a profile view spends_ below).

**Followed accounts have a share of each backfill run** (`findFollowedBackfillCandidates`, 10
accounts a run on top of the general 10; newest follow first for its first run). The general walk
orders every resolved account, so a followed one would wait behind all that never ran. The share
takes unfinished walks, and **a follow reopens a walk that finished short**: an account skipped or
capped here is marked `complete`, and one with fewer than 100 activities read before the follow
was accepted is walked again from its newest post (the 10-minute lease is allowed for a walk
already deciding how much to copy).

The share never writes `pending` or `failed`, so no empty profile starts polling because of it: a
reopened walk stays `complete`, with its saved cursor saying it is under way, and an unfinished
one keeps its status until it ends. A build without the share leaves a `complete` row alone and
resumes any other from its cursor. A Bluesky walk cut short on probation is started again from the
newest page by `resumeFollowedAtprotoHistories` (import admission below).

`FEDERATION_DISCOVERY_ADMISSION` is `off` (old behaviour), `shadow` (only logs
`[FedSync] discovery admission` lines, measured in Logs Insights) or `enforce` (default).

### Which screen judges a probation note

`FEDERATION_IMPORT_QUALITY` chooses it. Notes are only ever dropped while discovery admission
is `enforce`.

| Value              | Decides           | Measured                             |
| ------------------ | ----------------- | ------------------------------------ |
| `off`              | the text screen   | nothing                              |
| `shadow` (default) | the text screen   | the quality judge's answer beside it |
| `enforce`          | the quality judge | the judge                            |

- **The text screen** drops what scores as empty, emoji-only or link-only text (quality <=
  `discoveryGate.qualityRejectThreshold`) and confident spam (>= `spamRejectThreshold`). It
  reads nothing but the text, so it also drops every photo, drawing, comic or video posted
  without a caption.
- **The quality judge** (`packages/backend/src/services/quality/judge.ts`, [feed ranking](./feed-ranking.md#recommendation-quality))
  drops a failed scrape (`broken_body`), more hashtags than prose (`hashtag_stuffing`), a
  short-captioned image from an account that posts little else (`image_farm`), confident spam
  (`confident_spam`) and a note with no media, nothing attached and no word (`no_content`). A
  score a wordless picture or poll earned for its silence is not spam, and length alone never
  rejects. It reads each note as it would be stored, and counts an author's image history from
  their own non-reply notes in the same page; fewer than `imageFarm.minSample` rejects
  nothing.

**A note the judge cannot read** (its reading throws) is kept under `enforce`: unknown is
never junk, and the importer still decides about it.

**Measuring.** `federation_import_quality_total` (CloudWatch EMF, `Mention/Backend`) counts
one per judged note that is not already stored, with `mode`, `reason` (the judge's first,
`keep`, or `unreadable`) and `text_screen` (`keep`, `junk`, `not_run`). A note a screen drops
is not stored, so it is counted again if its page is read again. In Logs Insights:

```
filter ispresent(federation_import_quality_total)
| stats sum(federation_import_quality_total) by mode, reason, text_screen
```

**Rolling back** is `FEDERATION_IMPORT_QUALITY=shadow` (or `off`) and a restart. The text screen
goes away once `enforce` is the settled behaviour.

## What each import road admits, by who asked (`admissionPolicy.ts`)

`connectors/shared/admissionPolicy.ts` is one policy over every road a remote post is
written through, for ActivityPub and Bluesky. It is keyed on why the import happens: the
`FederationImportReason` the ledger records, or one of two values only the policy reads
(`custom_feed`, `anonymous_profile`; the ledger's CHECK constraint has no value for them).

| Why                                                                 | Treated as               |
| ------------------------------------------------------------------- | ------------------------ |
| `followed_outbox`, `inbox_*` (follow, mention, community, boost)    | asked for: always passes |
| `requested_profile` (a profile a signed-in person opened)           | asked for: always passes |
| `reply_dependency`, `quote_dependency`, `repost_dependency`         | context: always passes   |
| `discovery_backfill` (ActivityPub walk, unfollowed Bluesky history) | automatic: probation     |
| `custom_feed` (a Bluesky feed generator, read for its viewer)       | automatic: probation     |
| `anonymous_profile` (a profile read by somebody signed out)         | automatic: probation     |

An automatic read of an account a local user follows (accepted outbound
`federated_follows`, under either spelling of a bridged Bluesky account) passes like a
requested one. **Probation**, for every other account:

- **A cap:** at most `PROBATION_POST_LIMIT` (20) of its posts per read, counting posts
  already held. A Bluesky history walk is one read: it reads one page of 20 and stops,
  keeping its cursor to say it was cut short. A follow, direct or of the account's
  Bridgy Fed actor, starts it again from the newest page
  (`resumeFollowedAtprotoHistories`), so a post that page refused is met again.
- **The quality judge** drops junk, with each author's image history counted from the same
  read. A post it cannot read is kept. The ActivityPub discovery backfill is the exception:
  its notes stay with the screen below (`FEDERATION_DISCOVERY_ADMISSION` and
  `FEDERATION_IMPORT_QUALITY`) and are only counted here.
- **No new account for a mention.** A mention inside such a post, or inside the context it
  imports, names an account only when one is already held, under its actor URI or a profile
  URL of it. Otherwise it stays a link to the source profile (`[@@handle](https://…)`). A
  later requested read of an ActivityPub post resolves it; a Bluesky post keeps the link. A
  mention a stored body already renders is never turned back into a link.

A post already stored is never judged, dropped or counted. Context only a dropped post
needed is not imported; a dropped post that something imported needs is kept as its context,
with its own parent and quote. A reposted post is context: the repost and its original are
written as before.

**Where the signed-out signal comes from.** A profile view and `GET /federation/actor/posts`
pass `anonymousViewer`. A caller that reads a profile for a viewer passes it the same way
(`syncProfileOutbox`, or `fetchPosts` for Bluesky); without it a read counts as requested.

**Not covered:** Instagram Graph imports (followed accounts and profile views only).

`FEDERATION_IMPORT_ADMISSION` is `off`, `shadow` (default) or `enforce`. `shadow` stores
and resolves exactly what `off` does, and counts. In CloudWatch (`Mention/Backend`):

- `federation_import_admission_total`: one per new post offered, with `mode`, `road`
  (`activitypub_inbox`, `activitypub_outbox`, `activitypub_dependency`, `atproto`),
  `reason`, `decision` (`admit` or `drop`) and `rule` (`requested`, `followed`, `context`,
  `passed`, `unreadable`, `probation_cap`, `discovery_screen`, or the judge's reason). A
  dropped post is not stored, so it is counted again if it is read again.
- `federation_import_mention_held_total`: mentions of accounts not held, in posts nobody
  asked for (`mode`, `road`, `reason`).

```
filter ispresent(federation_import_admission_total)
| stats sum(federation_import_admission_total) by mode, road, reason, decision, rule
```

**Rolling back** is `FEDERATION_IMPORT_ADMISSION=shadow` (or `off`) and a restart. A post
dropped meanwhile is imported when a later read reaches it: the newest page of an account on
its next read, older Bluesky history when the walk cut short is reopened by a follow or by
opening the profile. A post that no read reaches again is not imported. Bluesky mentions
kept as links stay links.

## Media of posts nobody asked for (`originMedia.ts`)

An import copies a remote post's images and videos into Oxy.
`FEDERATION_UNREQUESTED_MEDIA` (`off`, `shadow` (default) or `enforce`;
`connectors/shared/originMedia.ts`) lets the media of a post nobody asked for stay
at its origin instead, served through `/media/proxy`.

**Who asked** is the admission policy above, and nothing else: the road and reason
of an `UnrequestedImport` (an automatic read of an account nobody here follows,
and the context it imports). So `FEDERATION_IMPORT_ADMISSION=off` also means
everything is copied. The author is checked once more per item, so an account
followed here that is quoted or replied to by a stranger is copied. A pending
follow counts here: somebody asked. What a followed member's note on an
unfollowed community's page replies to or quotes is asked for too.

Even then an item is copied, as before, when:

| Rule                 | Item                                                                      |
| -------------------- | ------------------------------------------------------------------------- |
| `requested`          | somebody asked for the post (or it names no author)                       |
| `followed`           | its author is followed here, or a follow is pending                       |
| `follows_unreadable` | the follows could not be read                                             |
| `expiring_url`       | a signed or time-limited URL, or a Meta, TikTok or Discord media host     |
| `video_format`       | a video that is not `.mp4`, `.m4v`, `.mov` or `.m3u8`                     |
| `video_geometry`     | a video with no declared width and height, which the Videos lanes require |

`video_format` covers every Bluesky video, and Bridgy Fed's copies: a PDS
`getBlob` answers a range request with the whole file, which iOS will not play.

**Under `enforce`** the remaining items (`unrequested`) are neither downloaded nor
queued. Each is stored under its remote URL with `remoteUrl` set and
`cachedFromFederation: false`, keeping the declared width, height, orientation,
duration and alt text. An edit of such a post leaves its media there too, until
its author is followed.

- **The proxy queues no copy** of a URL every holding post left at the origin,
  while nobody here follows or has asked to follow their authors
  (`post_media_media_id_idx`), nor of the segments of such a playlist (`origin=1`
  on the rewritten URIs). Following the author lets the next view cache it, as any
  remote media. So does a signed-in person opening the profile, for the posts that
  read meets again (`releaseOriginMedia`).
- **Request budgets.** `/media/proxy` takes 600 requests a minute from one address
  instead of 240, since the CDN no longer serves these files. Posters stay at 60:
  each one runs ffmpeg.
- **Blocked hosts.** `/media/proxy` and `/media/poster` answer 403 for a host on
  the published blocklist, redirects included. Matching is the blocklist's exact
  host, so a blocked instance's separate file host needs its own entry.

**What is given up** for those items, compared with a copy:

- The file lasts as long as the origin serves it. A deletion, a closed server or a
  moved account loses it. An item already gone at import is no longer detected and
  dropped: the post shows a broken item.
- No Oxy variants: a thumbnail is the full original. No Oxy HLS ladder: a video
  plays as uploaded.
- A video poster is extracted by `/media/poster` on each request that misses the
  client's own cache, and never stored.
- Each view fetches from the origin, from this API's addresses; nothing caches in
  front of it. An origin that rate-limits those addresses shows broken media.
- Oxy never holds the file, so Oxy's file takedown cannot reach it: removing the
  post, or blocking the host, is what stops it. Report evidence declares it as
  `not_rehosted`. Browsers may keep a proxied response for a day.
- A video that declares no duration stays eligible for the Videos lanes however
  short, since an unknown duration qualifies and Oxy never measures it.
- Nothing copies these later on its own: a copy is queued only by a view after a
  follow or a signed-in profile read, as above. A transport copy merged from a
  second network may still be hosted.

A domain purge needs nothing new: it removes the posts and any cache rows for
their URLs, and there is no Oxy file to delete.

**Measuring** (CloudWatch EMF, `Mention/Backend`):

- `federation_media_hosting_total`: one per remote item an import offered,
  with `mode`, `rule`, `media_type`, `road`, `reason` and `copied`.
- `federation_media_hosting_bytes_total`: bytes copied, with the same labels
  but `copied`. In `shadow`, `rule = "unrequested"` is what `enforce` would not
  copy. It is an upper bound on storage saved (Oxy stores identical files once),
  and it leaves out video posters and Oxy's own renditions. `enforce` downloads
  nothing, so it counts items only.
- `media_proxy_origin_only_total` and `media_proxy_blocked_host_total`
  (`enforce`): proxy requests streamed without queueing, and refused (the latter
  by `endpoint`, `proxy` or `poster`).

```
filter ispresent(federation_media_hosting_total)
| stats sum(federation_media_hosting_total) by mode, rule, media_type, reason, copied
```

```
filter ispresent(federation_media_hosting_bytes_total)
| stats sum(federation_media_hosting_bytes_total) by mode, rule, media_type, reason
```

**Rolling back** is `FEDERATION_UNREQUESTED_MEDIA=shadow` (or `off`) and a
restart: new imports are copied again and the proxy caches on view as before.
Items stored meanwhile keep their remote URLs; no backfill copies them, and one
whose origin has dropped it is gone.

## What a profile view spends (`connectors/profileViewAdmission.ts`)

Any request can open a profile, signed in or not, and a view is the only read an account nobody
follows gets. `FEDERATION_PROFILE_VIEW_POLICY` is `off`, `shadow` (default) or `enforce`.
Thresholds: `MtnConfig.federation.profileView`.

| Work                           | `off` and `shadow`              | `enforce`                                                              |
| ------------------------------ | ------------------------------- | ---------------------------------------------------------------------- |
| Actor refresh, one post page   | every view past the cooldown    | signed in: the same. Signed out: while the budget lasts                |
| Bridged X timeline             | up to 5 pages                   | one page for an account nobody follows                                 |
| Follow-graph crawl             | every profile or list view      | a followed account, or a signed-in view of its followers/following     |
| Bluesky starter packs, feeds   | every view past the cooldown    | a followed account, or a signed-in view                                |
| Bluesky history, small account | the walk, once anyone opened it | a followed account only (the walk): opening a profile reads no history |

- **Budget** (signed-out views only): 40 reads per 10 minutes across the fleet and 10 per server,
  with all of Bluesky counting as one server. A local profile spends nothing. A refused view
  serves what is stored and is not `pending`.
- **One claim per account** in Redis: while a read runs, and for 15 minutes after it ends,
  successful or not, no view starts another. Under `enforce`, `pending` is true only while a read
  is starting or running (an Instagram sync is queued, so it keeps its own pending rule).
- **Redis down:** signed-in views read as before (behind `last_outbox_sync_at`), signed-out ones
  are refused.
- **`GET /federation/actor/posts`** keeps the cooldown in every mode: the sync stamp, which its
  sync now writes, and the claim. `syncing` is true only for a sync starting or running. The
  signed-out budget applies under `enforce`.
- **A known crawler** (`utils/crawlerRequest.ts`), in every mode: a signed-out request whose
  User-Agent names a search, SEO, AI crawler or link unfurler, or that carries
  `CRAWLER_SIGNAL_HEADER` (default `x-verified-bot`, set by a Cloudflare Transform Rule on
  `cf.client.bot`) as `1` or `true`. It gets the stored profile and posts and starts none of the
  work above, nor a Bluesky post's engagement import; it is never `pending` or `syncing`, and its
  empty profile page is not kept in the anonymous feed cache. A spoofed match only costs its
  sender freshness.
- Unchanged: the inbox's crawl of an account that interacts with local content, the periodic
  sweep and syncs of followed accounts, and the discovery backfill.

**Measuring.** `federation_profile_view_total` (CloudWatch EMF) counts each question with `mode`,
`work` (`posts`, `graph_profile`, `graph_connections`, `starter_feeds`, `history`), `viewer`
(`signed_in`, `signed_out`, `crawler`) and `decision` (`run`, `running`, `cooling`, `over_global`,
`over_host`, `unavailable`, `not_requested`, `crawler`). In `shadow` a refused view still reads and stamps the account, so refusals are
counted once where `enforce` would count every later view of it.

```
filter ispresent(federation_profile_view_total)
| stats sum(federation_profile_view_total) by mode, work, viewer, decision
```

**Rolling back** is `FEDERATION_PROFILE_VIEW_POLICY=shadow` (or `off`) and a restart; the Redis
keys expire on their own.

## An imported post's engagement totals (`connectors/originEngagement/`)

What the post's own network reports is kept in `post_origin_engagement`, apart
from `posts.stats_*`, which count only what Mention holds. Ranking, floors, search
filters, popular ordering and insights read the stored counters and nothing here
writes them.

`FEDERATION_ORIGIN_TOTALS`: `off` does nothing; `shadow` (default) counts what an
import carried and takes the view claims, writing no row and sending no request;
`enforce` stores and re-reads.

Two ways in:

| Network                                 | Captured from payloads already fetched                                                                                               | Re-read for a viewed post                    |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------- |
| Bluesky (native, or through Bridgy Fed) | every imported `PostView`, quoted ones included                                                                                      | `app.bsky.feed.getPosts`, 25 posts a request |
| X (through bird.makeup)                 | the FxTwitter timeline page (a retweet carries the original's totals)                                                                | FxTwitter's status endpoint                  |
| ActivityPub                             | the object in an inbox `Create` or `Update`, an outbox page, a fetched dependency; Mastodon's account API listing (reply totals too) | the object, signed, from its own server      |
| Instagram                               | not stored: `source` has no value for it (needs a migration)                                                                         | not read                                     |
| Other mirrors (mastox, kilogram)        | not stored: their numbers are the mirror's own                                                                                       | not read                                     |

Only a public, published original has totals. Mastodon publishes likes and shares
on an object and no reply total; Lemmy publishes none.

Writing is deliberately sparse: a post gets a row once a total is above zero; a
row is written when a total, its source or its miss count changes; import payloads
rewrite one row at most every 6 h (24 h for a post older than a week) unless they
fill a total nobody knew; `observed_at` never moves alone. A total a read does not
carry is kept, and a post the origin no longer returns (Bluesky), or answers 404
or 410 for (ActivityPub), only raises `miss_count`, to at most 3.

Creating a row follows the locking in `db/posts/originEngagementRepository.ts`:
legacy mirrored likes are marked first, then the post is locked and the likes made
here counted. Only an unmarked upvote written before 2026-11-29 22:00 UTC (when
every mirrored like started being marked) can be a mirrored one. Its account is
counted as made here only if Oxy lists it as not federated or, unlisted (Oxy
lists no archived or restricted account), it left a signing key or a local follow
edge; every other one is marked `'origin'`. Oxy is asked before the transaction;
no complete answer, no row yet.

`included_likes` and `included_reposts` are the likes and reposts made here, by
accounts that share to the fediverse, at least a minute before the read, that
Mention actually sends the origin: all of them to an ActivityPub origin, and on a
Bluesky post stored through Bridgy Fed those of accounts that follow the bridge's
actor (`https://bsky.brid.gy/bsky.brid.gy`), whose interactions it carries over.
A native Bluesky post and an X one are sent nothing.

The view refresh is bounded fleet-wide in Redis, and fails closed without it.
Redis evicts keys with a TTL under memory pressure, so each process also holds the
same ceilings and host backoffs in memory (`localGuard.ts`, `hostHold.ts`): with the keys lost, a
host is sent at most this budget once per process, and a process told to wait
still waits. One budgeted read is one request (the AppView is asked once, a signed
fetch is not repeated unsigned; an ActivityPub read also costs one Oxy signature).
`shadow` and `enforce` claim under separate keys.

| Bound                | Value                                                                               |
| -------------------- | ----------------------------------------------------------------------------------- |
| Reads started        | 1,000 an hour (a post counts once per read)                                         |
| Requests a minute    | Bluesky 6, FxTwitter 5, one ActivityPub server 4, all of them 20                    |
| A post is read again | after 1 h under a day old, 6 h under a week, else a day                             |
| Redis, worst case    | 25,000 claim keys, the list claims and the host backoffs, under 12 MB, all expiring |

A 429 or 5xx rests that host for every task (for the `Retry-After` it named, 60 s
to 6 h) and gives the claim back, as does a request with no answer. A 401, 403, 404, a redirect or a document that is not the
post keeps that one post's claim and rests nothing. Metrics:
`federation_origin_totals_total` (per post) and `federation_origin_request_total`.

### Showing them (`FEDERATION_ORIGIN_TOTALS_DISPLAY`)

`off` (default) shows Mention's own counters. `on`, once totals are being stored,
composes them in one function (`services/engagement/shownEngagement.ts`) for post
DTOs, the vote response and the live post room:
`max(stored, origin - included + local)` for likes and reposts, the larger of the
two for replies and quotes. Every reader gets the same number, a reader's own
like or unlike moves it by exactly one, and the author's count hiding applies
after composing. Ranking, floors, search filters, popular ordering, insights and
`posts.stats_*` never see these totals. The likers list names the accounts
Mention holds a like of, and then, under `FEDERATION_ORIGIN_PEOPLE`, the people
the origin lists (below).

## Who liked or reposted an imported post (`connectors/originEngagement/people.ts`)

The lists show the people Mention holds first and then the people the post's own
network lists. `FEDERATION_ORIGIN_PEOPLE`: `off` (default) does nothing; `shadow`
takes, on a budget of its own, the claim the first page of an opened list would
cost, and sends nothing;
`enforce` marks such a list `origin: true`, and the app asks
`GET /posts/:id/likes/origin` (or `/reposts/origin`) once it has shown its own
rows.

| Origin                                  | Who liked                                       | Who reposted                      |
| --------------------------------------- | ----------------------------------------------- | --------------------------------- |
| Bluesky (native, or through Bridgy Fed) | `app.bsky.feed.getLikes`, 30 a page             | `app.bsky.feed.getRepostedBy`     |
| Mastodon, Hometown, Fedibird            | `/api/v1/statuses/:id/favourited_by`, 40 a page | `.../reblogged_by`                |
| X (through bird.makeup)                 | not published                                   | FxTwitter `/2/status/:id/reposts` |
| Any other ActivityPub server            | not read: its objects publish totals at most    | not read                          |
| Instagram and other mirrors             | not read: the post has no origin here           | not read                          |

A Mastodon-compatible server is asked only when its NodeInfo names that software,
its robots.txt leaves `/api/v1/statuses/` open and it answers without
credentials; a 401, 403 or 422 marks that list of that server unpublished for 6 h.
Pleroma and Akkoma, GoToSocial and Pixelfed want credentials or use ids the API
does not share with the object; Misskey and PeerTube publish lists that are not
read yet. A list that is not published says so ("this list is incomplete"), and
nothing is invented for it.

**Who is shown** (`services/engagement/originPeople.ts`, per viewer): nobody on a
blocked domain, none of our own users (their likes federate back and are in the
local list), nobody the viewer blocked, muted or restricted, and nobody the local
list already holds. Which Oxy account a listed person has, if any, is a
read-only `POST /federation/identities/lookup` of their id and handle (one call a
page, two for the largest); it creates nothing, and without its answer the page
is not shown. A person Oxy holds is drawn like any
account. Anybody else is the handle, name and picture the list gave; the account
is created when a reader opens or follows them (`/federation/resolve`,
`/federation/follow`). Bluesky accounts labelled `!hide` or `!takedown` are left
out and adult-labelled pictures are not shown; protected X accounts are left out.

A post or an author hiding its like counts hides the origin's likers, and one
hiding share counts hides its reposters.

**Cost.** Nothing is written to Postgres, and list pictures go through
`/media/proxy?cache=none`, which queues no copy of them or of anything a playlist
names.

| Bound             | Value                                                                                                            |
| ----------------- | ---------------------------------------------------------------------------------------------------------------- |
| Pages a list      | 5; a page cursor is signed with the post, the list and its number                                                |
| Cached page       | 5 min, shared by every viewer, at most 40 KB; under 17 MB at the rate ceilings                                   |
| Reads started     | 600 an hour fleet-wide (a page, a post check or a deletion confirmation), 60 of them for one person              |
| Requests a minute | their own, beside the view refresh's: Bluesky 14, FxTwitter 3, one server 6, all of them 20                      |
| One person        | also 30 origin list requests a minute                                                                            |
| Backoff           | 429/503 for `Retry-After`, other 5xx 5 min, per host, obeyed by refreshes and lists; a Bluesky 500 rests nothing |

A server's NodeInfo and robots.txt are read once a day, outside these counts; a
server that will not say what it runs costs nothing and is left for an hour.
Metric: `federation_origin_people_total`.

### Deletions and edits that read sees (`postCheck.ts`)

`FEDERATION_ORIGIN_CHANGES`: `off` (default), `shadow` (reads the post and counts
`would_delete` / `would_edit`), `enforce`. Only under
`FEDERATION_ORIGIN_PEOPLE=enforce`. When the first page of a list is asked, the
post is read in the background, at most once an interval (1 h, 6 h, a day, by its
age) and on the same budget.

A post is removed only when its origin says it is gone **and** its author still
answers from that server with a live actor document: ActivityPub `410` or a
`Tombstone`, or a Mastodon `404` repeated by the public REST API to an anonymous
request. A parked or broken domain says "gone" about its authors too, so it
removes nothing; a deleted account is left to its `Delete` and the purge below.
**Nothing is removed on Bluesky**: the AppView omits hidden and taken-down posts,
and a PDS answers `RecordNotFound` for a reversibly taken-down record as for a
deleted one, so a missing post is only counted (`unproven`); deletions arrive
through Jetstream. X is never checked. The removal is the one above ("A post
deleted at its origin"): local replies stay, and a post a person here owns stays.

An ActivityPub object is applied as an edit when it is publicly addressed, its
`updated` is later than the stored body, and it carries what the post holds (a
body; `attachment`, poll options and `sensitive`/`summary` where the post has
them) and some content of its own. It never removes the post. Nothing is relayed
to a community's followers, since no activity arrived. Metric:
`federation_origin_change_total`.

## What the periodic jobs spend on followed accounts

**Stale profiles** (`refreshStaleActors`, 50 a run every 6 h). Accounts local
users follow come first, then remote followers and any other resolved account,
each part longest-waiting first; suspended ones are left out. An ActivityPub account
is re-fetched, a Bluesky one is read through the Bluesky connector. A failed
attempt cannot stamp `last_fetched_at` (which says when the profile was READ), so
it is kept in Redis (`services/federation/actorRefreshBackoff.ts`): the account waits 6 h, doubling
per failure in a row up to 30 days. Without that, accounts that always fail
filled every batch. Without Redis nothing is remembered.

**A read with nothing new writes nothing.** The import-reason ledger is read
before any post is locked (a `FOR KEY SHARE` lock is a write), an unchanged
banner URL does not touch its mirror row, an unchanged Bluesky profile does not
rewrite its actor row for `unchangedActorTouchMs` (12 h), and a Bluesky post
already stored costs no profile read. `last_outbox_sync_at` is still stamped: it
is what makes the account not due.

**Poll backoff** (`FEDERATION_FOLLOWED_POLL_BACKOFF`: `off`, `shadow` (default)
or `enforce`; thresholds in `MtnConfig.federation.followedPollBackoff`). Push
already delivers followed accounts' posts; the periodic read is the net under it.
`shadow` reads at the 15-minute cadence and logs what `enforce` would skip. The
Bluesky half is in [bluesky-ingestion](./bluesky-ingestion.md). An ActivityPub
account (`connectors/activitypub/followedPollSchedule.ts`) waits longer than 15 minutes only while all of
these hold:

- the inbox accepted a `Create` or `Announce` from anyone in the last 30 minutes;
- one from its server in the last 6 hours;
- one from the account itself in the last 7 days;
- its last completed read found nothing push had missed.

Each such read doubles the wait, up to 24 hours. A read that comes after a wait
pages back to the previous read, up to 100 posts, so a missed post under newer
delivered ones is found. A read that stores a post published since the previous
one and more than 10 minutes ago counts it as missed: the account's wait and
evidence are forgotten. A read that fails, even after storing some posts, keeps
the previous completed read as the point to page back to (for up to 48 hours). A
failed read, a missing Redis or any missing evidence means every tick.

The remaining exposure: when push stops for ONE account while its server keeps
delivering others (a follow dropped on their side), its next posts can wait out
the current interval, at most 24 hours. A server that stops altogether is
noticed within 6 hours, our own inbox within 30 minutes.

Logs Insights: `[FedSync] followed poll backoff` (`followed`, `read`, `waiting`,
`missed`) and `[atproto] synced followed accounts` (`streamHealthy`, `wouldWait`,
`missed`). In `shadow`, `missed` against `waiting` or `wouldWait` is the share of
waits that would have delayed a post. A `shadow` read comes every tick and stores a
post before it is 10 minutes old, so no later read could count it: there every post
the read got first counts, and `missed` is an upper bound (it includes posts that
were still on their way).

## Federation Blocklist & Domain Purge

- **Blocklist**: `connectors/activitypub/federationBlockPolicy.ts` is the
  single committed policy — enforcement (`isBlockedDomain`) and the public
  transparency page read the SAME array. `FEDERATION_BLOCKED_DOMAINS` (env,
  comma-separated) unions in an urgent block that cannot wait on a deploy,
  published as `source: 'operational'`. Mention's own ActivityPub domains
  and the Oxy identity apex are excluded from the published list —
  enforcement-only, not a moderation decision.
- **Purge has two halves, each its own ECS Fargate one-shot workflow**
  (in-VPC, `main`-only, reuses the live service's role/secrets/subnets).
  `run-blocked-domain-content-purge.yml` drives `purgeBlockedDomainContent`
  — Mention's OWN posts, actor rows, engagement, and media cache.
  `run-blocked-domain-purge.yml` drives oxy-api's
  `POST /federation/domain-purge` — the federated identities and mirrored
  media OXY holds. Deletion is gated TWICE on the platform half:
  `confirm_write` must be the exact phrase in the workflow input, AND
  oxy-api separately requires `FEDERATION_DOMAIN_PURGE_ENABLED=true` on ITS
  OWN deployment (409 otherwise). `dry_run` defaults to `true` on both.
- Media-purge failures log the rejection REASON, not just a count —
  `purgeBlockedDomainContent`'s `Promise.allSettled` delete pass logs each
  failure's reason, and the `!isMediaCacheEnabled()` branch says so
  explicitly, since it is the one cause an operator can actually change.

## What the queues hold

The queues live in Redis memory (the numbers are in `queue/constants.ts`).

Always on:

- **Finished jobs** are kept up to a count and, except completed subscriber
  notifications, an age, with one short stack trace and message. Event streams are
  trimmed.
- **Metrics**: `queue_pending_jobs`, `queue_delayed_jobs`, `queue_failed_jobs`,
  `queue_pending_data_bytes`, `queue_pending_large_bytes`,
  `queue_failed_data_bytes` and `queue_fill_percent_max`.

`QUEUE_ADMISSION_MODE` decides what each queue's capacity does
(`queue/capacity.ts`): a ceiling on its unfinished jobs, and for inbox and
delivery data larger than the ordinary size a byte budget. A removal keeps room
of its own in the inbox. The periodic queue needs none: a schedule holds one job.

- **`shadow` (default)** adds every job and counts in
  `queue_admission_refused_total{mode="shadow"}` what would be refused. It changes
  no job's data and a failure to measure does not stop an add.
- **`off`** neither measures nor refuses.
- **`enforce`** refuses:
  - **inbox**: `503` with `Retry-After`, so the activity is delivered again later;
    nothing is processed outside the queue in its place
    (`queue/inboxBackpressure.ts`). A redelivery of a job already held is
    accepted. Data larger than any job may carry is answered `413`. A finished job
    with large data keeps only what identifies it, so it cannot be re-run by hand.
  - **delivery**: to `federation_delivery_queue`. While rows wait there, new
    deliveries follow them (`queue/deliveryOverflow.ts`), and the scheduler leader
    drains the table oldest first, into a reserve of its own above the bounds. A
    pass ends at the first refusal. Drained rows are deleted. A finished delivery
    with large data keeps only what identifies it.
  - **others**: subscriber notifications and sharing cleanup run in the calling
    process; an account erasure waits on its ledger for the sweep; an Instagram
    sync waits for its next trigger; a page purge is reported as failed, and a
    sweep with one is not marked as swept; a media metadata retry is not made.

Before `enforce`, check in production that each ceiling and budget stays well
above the peaks of the gauges, delayed jobs included, over at least the longest
retry schedule, and that the shadow refusal counter stays at zero. Retries that
alone fill the delivery queue and its reserve would hold the table until they end.

## How long imported posts are kept (`services/federation/retention/`)

Deleting is irreversible, so whatever cannot be determined keeps the post.

| Post                                                               | Kept                 |
| ------------------------------------------------------------------ | -------------------- |
| Native, or anything a person here interacted with                  | for good             |
| In the conversation around a post that is kept for good            | for good             |
| A reply linked to no parent and no thread                          | while it stays so    |
| By, or in a community of, an account someone here follows          | while it is followed |
| Nobody follows it; passes the quality minimum, or cannot be judged | 90 days from import  |
| Nobody follows it; below the quality minimum                       | 30 days from import  |

- **Interaction** is a like or downvote, bookmark, reply, quote, repost,
  mention, authorship, notification, report, label, enforcement, requested
  translation, community note (written, or drawn to be rated), quality signal,
  poll, event, article, gate, correction, boost (a pot, a contribution paid or
  not, a delivery), promotion, import or queued
  engagement, and any interaction-log entry but an impression: `click` (opening a
  post, which nothing else records), `like`, `reply`, `boost`, `repost`, `save`
  and `report`. An impression is a post scrolled past: it keeps the post only
  while the log entry lasts. Anything not public and published is kept too, and so
  is a reply linked to no parent and no thread: the other replies to what it
  answers cannot be found, so its conversation cannot be read.
- **Followed** is read from `federated_follows` (pending included, under any URI
  or handle the account is known by here or in Oxy's identity registry) and from
  Oxy's follower count for the author. An account with others linked to it counts
  as followed: Oxy counts only one of the group. Oxy is asked again just before
  a delete.
- **Age** counts from the import: the time in the post's id, or the import
  ledger's row, whichever is later. Never from the publication date.
- **Quality** is the shared judge run once on a post as it passes 30 days
  (broken body, hashtag stuffing, image farm). A stored `keep` verdict wins.
- **Conversation** is what the post answers (parent, quoted or reposted post,
  thread root, an unlinked parent found by URI as every import gate finds it) and
  what hangs under those, by thread and by parent link. One too large to read
  through is kept.
- A post is removed only once nothing replies to, quotes, reposts or threads
  under it, so a thread goes from its leaves inward, a layer per pass.

### Holds

`post_retention_holds` keeps what no record on the post shows. A row is a
reference (post id, activity id, web URL, upstream key, or the parent URI an
unlinked reply names) and names no account.

| Written                                                      | When                                                                                                            |
| ------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------- |
| A post with a community note                                 | before the note is sent to CrowdSource                                                                          |
| A post whose note a person is handed to rate                 | with the draw                                                                                                   |
| A post the interaction log says a person acted on            | before the entry expires (the expiry job), and before a live run deletes                                        |
| The parent URI of an unlinked reply somebody here touched    | read from likes, bookmarks, reports and native posts before a live run deletes, and again before every deletion |
| The same, for a reply the walk finds kept for another reason | as the walk passes it                                                                                           |

`posts.federation_in_reply_to` has no index, so an unlinked reply cannot be
found from its parent: this is why the hold is written from the reply's side.

Only a name a stored post answers to is held. Nothing is held while a request is
answered, except for a community note. The log is held whether or not retention
runs: its entries are the only record and they expire. `ExpirySweepJob` reads
what is new (at most 100 pages of 2 000 entries a run) and sweeps
`feed_interactions` only once it has read to the end.

### Community notes written before holds were

CrowdSource lists a note's subject to no app (its API answers only for subjects
or people already named, 50 at a time), so the earlier ones are imported from an
export. **A live run refuses to delete until that is done**
(`backfill-required`); a dry run is not affected.

1. After the release that records holds is serving, run on CrowdSource's
   database, in Mention's tenant context:

   ```sql
   SET app.organization_id = 'org_d7139127ac384a1da3963564cb592549';
   SET app.application_id = 'app_61e5372b942a493c94904a7d697c942b';

   SELECT DISTINCT external_subject_id FROM community_notes
   WHERE application_id = 'app_61e5372b942a493c94904a7d697c942b';
   ```

   **Both settings are required.** The table forces row-level security: without
   them the query returns no row and no error, which reads as an empty export.
   Check they are in effect (`SELECT current_setting('app.organization_id'),
   current_setting('app.application_id');`) in the same session as the export.

2. Run the retention workflow with phase `holds`, `dry_run` off,
   `community_note_subjects_total` set to the number of rows, and
   `community_note_subjects` the ids. Split a long export into several runs of
   about 150 ids, each with the **same total, the whole export's**, never the
   part's own size.
3. The import is complete when that many distinct ids are in; the run logs
   `complete: true`. A total of `0` also needs `community_note_export_is_empty`.
4. A part whose total differs from the one before, or is under what is already
   imported, closes deletion again, logs `contradicts: true` and fails the run.
   Importing any further part keeps deletion closed until that part completes it.

### The run

The walk reads each deadline's range of `posts.id` (import order, no index of its
own) with a cursor per deadline in `admin_script_cursors`. The 90-day pass starts
over when it finishes; the 30-day one only moves forward. A dry run saves no
cursor and reads twenty runs of posts spread over each deadline's range, so its
numbers speak for the whole of it. Each deadline reports the replies linked to
nothing (`unlinked.replies`, and `unlinked.share` of the external posts read) and
a dry run also `unlinked.onlyRule`: how many of them nothing but that rule keeps.

A night asks Oxy at most 10 000 times (100 accounts a request); a run that
reaches that stops.

**The nightly run** is a leader job. `FEDERATION_RETENTION_NIGHTLY` is `off`
(default), `shadow` (a dry run, logged per deadline, writing nothing) or
`enforce`. `FEDERATION_RETENTION_NIGHTLY_MAX_DELETES` (default 10 000, at most
100 000) caps a night, counted in the database and shared with the one-shot
(`scripts/pruneFederatedRetention.ts`). It works inside
`FEDERATION_RETENTION_NIGHTLY_WINDOW_UTC` (default `02-07`) and never from 01:00
to 02:00 UTC, rests at least as long as each batch took, backs off on slow or
failed batches and gives up the night after five in a row. To switch it off, set
the variable to `off` and redeploy.

## An erased account still has Deletes to deliver

When Oxy reports an account deleted, the erasure (`docs/account-erasure.md`)
queues a `Delete(Tombstone)` per public post and a `Delete` of the actor, then
removes the account's rows. The deliveries outlive the account by up to about 63
hours of retries, and two things they need would be gone by then:

- **The handle.** Actor, Note and key ids are minted from it and Oxy no longer
  resolves the user. The delivery worker (`resolveSenderUsername` in
  `queue/workers.ts`) and the fallback-queue retry both fall back to
  `account_erasures.username`, which the reconciliation job clears 14 days after
  the erasure completed.
- **The signing key.** Oxy signs on Mention's behalf from `federation_key_pairs`,
  keyed by key id rather than by user row, and does not delete it with the
  account. A future key purge in Oxy has to wait out the relying parties'
  delivery window, or these Deletes fail to sign.

A re-run of an erasure must not cancel the Deletes an earlier attempt queued, so
the drain step spares queued rows whose activity type is `Delete`, and the actor
Delete carries a deterministic id so a re-send dedupes per inbox.

## HLS media proxy — why it must rewrite, not relay

A federated `.m3u8` playlist is never relayed verbatim — it is buffered
(8 MiB cap) and REWRITTEN so every URI it contains comes back through
`/media/proxy` (`utils/hlsManifest.ts`, RFC 8216 line-oriented rewrite;
nested variant playlists rewrite recursively because fetching one re-enters
the proxy). Pass-through is not an option: real playlists (Bluesky's) use
RELATIVE URIs, which a client resolves against `/media/proxy?url=…` and
never finds. Each emitted URI carries an HMAC (`utils/hlsSignature.ts`, key
derived from `MENTION_PRIVATE_KEY`) — that signature is the ONLY thing
that lets `application/octet-stream` through the content-type gate, which is
how object-store segments (e.g. `video.cdn.bsky.app`) play without turning
the proxy into a general binary relay. Playlists are excluded from
`isAllowedMediaType`, so the S3 cache never stores one (a cached playlist
would be served back un-rewritten); `decideProxyServe` also refuses to serve
an HLS row from Oxy.

HLS playback is HALF backend, half frontend: Safari/iOS decode HLS, desktop
Chrome/Firefox do not, so on web the source goes to hls.js over MSE
(`packages/frontend/lib/hlsPlayback.web.ts`, matched by `utils/hlsSource.ts`
recognising the PROXIED spelling). It attaches to the same `<video>`
expo-video renders (`VideoView.nativeRef`), so play/pause/mute/timeUpdate
keep coming from expo-video and hls.js only supplies bytes; the source is
withheld from `useVideoPlayer` while hls.js is active. `hlsPlayback.native.ts`
is inert — ExoPlayer/AVPlayer decode HLS natively.

**Never gate HLS support on `canPlayType`** — Chromium answers `"maybe"` for
`application/vnd.apple.mpegurl` and then fails to actually play it; probe
`MediaSource.isTypeSupported` instead. `import('hls.js')` must stay a
SINGLE call site — a second dynamic import promotes the demuxer into the
eager `__common.js` chunk (see Metro web chunking in [build-and-runtime-traps](https://github.com/OxyHQ/oxy/blob/main/docs/engineering/build-and-runtime-traps.md)).

The SSRF guard for every media route above (`/media/proxy`, `/media/poster`,
`/media/gif`) is upstream — `assertSafePublicUrl`/`isBlockedIp` from
`@oxy.so/core/server` — never a local copy in `utils/mediaResolver.ts`.
`GET /media/poster` needs a `video/*` upstream content type; pointing it at
an HLS playlist URL 415s. The S3 activity cache is gated on
`FEDERATION_MEDIA_CACHE_WRITE_ENABLED`, which is ON by default; setting it to
`false` leaves the proxy working, it just never writes to S3.

**Profile sync-on-view does no network work inside the cooldown.** A cached
actor (ActivityPub or atproto) whose `lastOutboxSyncAt` is under 15 minutes old
skips the Oxy lookup, the actor document, the outbox or author feed and the
banner refresh altogether (`connectors/federatedProfileSync.ts`). A profile with
no actor row (every empty local profile) has no stamp to cool down on, so its
Oxy identity is cached for the same window (`FedSyncOxyIdentity`).

**A bad or missing federation service credential fails signed fetch
silently (0 posts imported)**, and the outbox-sync cooldown makes that
empty first sync permanent until `lastOutboxSyncAt` is cleared. Invisible
at `LOG_LEVEL=info` — service-token failures log at `error`/`warn` only.
