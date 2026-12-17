# Ethos on Mention

Ethos is Oxy's account-standing number, earned and lost through CrowdSource decisions. **Oxy owns every figure**:
the balance, the tier and the thresholds. Mention computes none of them. It reads an account's _standing_ and
applies a few rules. This page is what those rules are and how a service or app reads the same standing.

Code: `packages/backend/src/services/ethos/` (`standing.ts` reads Oxy, `gates.ts` decides, `folding.ts`,
`instanceEthos.ts` and `instanceEthosJob.ts`), `middleware/ethosLimits.ts`, `routes/ethosStanding.routes.ts`.

## Inert by default

Every rule below applies only while Oxy's Ethos scoring is **on** (`scoringEnabled` in the standing). While it
is off, which is how it ships, nothing is gated, limited, weighed, folded or announced, and the job only measures.

Mention also **fails open**. An unreachable Oxy, a 404, a timeout or an answer it cannot parse reads as "allowed":
`scoringEnabled: false`, `canPost: true`, every extra available. An Oxy outage can never lock anybody out. This is
deliberate; do the same in any consumer.

## Reading a standing (for other Oxy apps)

Under the existing Ethos router, with the service credential the app already holds:

| Endpoint                         | Answers                                                                                                                                                                                                            |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `GET /ethos/:userId/standing`    | `scoringEnabled`, the TRUE signed `balance` (negative allowed), `tier` (`negative`, `new`, `established`, `trusted`), `canPost`, `features` (`links`, `dmStrangers`, `createCommunity`), `thresholds`, `appealUrl` |
| `GET /ethos/thresholds` (public) | the current and pending thresholds, the formula's constants, `computedAt`, and the global `scoringEnabled`                                                                                                         |

Do not use a profile's public `ethosTotal` to gate: it hides a negative total on purpose. Cache a standing for
seconds (Mention keeps one for 30 s, a failed read for 15 s). Read `canPost` and `features`, never re-derive
them from the balance. Mention's own signed-in view of it is `GET /ethos/standing`, which carries no balance.

## What Mention does with it

| Rule           | Applies to                                                                                        | What happens                                                                                                                                                                                                                                                                                                                                                    |
| -------------- | ------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Posting gate   | Native posts (`PostCreationService.create`, and a scheduled post when it goes out)                | Ethos below 0 cannot post: `403 ETHOS_POSTING_RESTRICTED`, with the appeal link when Oxy names one (the decision that closed posting, `/moderation/appeal/<statementId>`; none otherwise, and none is made up). Checked for the account the post is published as and for the person who wrote it. **Never** a federated post: a remote author has no Oxy Ethos. |
| Extras         | Links in a post, a first message to a stranger (`POST /allo/chat-requests`), creating a community | Below the dynamic threshold: `403 ETHOS_FEATURE_LOCKED`, with `details.feature`, `requiredEthos` and any `pending` raise (`value`, `effectiveAt`) and the `appealUrl` when Oxy names one. Posting without a link is never gated: an account at 0 can always post. A message to someone who follows you, or whom you follow, is not to a stranger.               |
| Rate limits    | A negative account only                                                                           | Post writes 20/h, posts with a link 3/h, chat requests 5/h, federated follows 20/h. Everyone at or above 0 keeps the limits they had.                                                                                                                                                                                                                           |
| Folding        | `GET /feed/replies/:id`                                                                           | A reply by a negative-Ethos author carries `ethosFolded: true`; the app folds it under "Show more replies". Not for the reader's own reply, a pinned one or a federated author. Nothing is removed.                                                                                                                                                             |
| Instance Ethos | Ranked feeds                                                                                      | See below.                                                                                                                                                                                                                                                                                                                                                      |

### How the app tells an account

Every refusal above reaches the account as one notice, never a bare failure toast. `packages/frontend/state/Ethos`
reads the 403 (`ETHOS_POSTING_RESTRICTED`, `ETHOS_FEATURE_LOCKED`) and the locked extras of `GET /ethos/standing`
into one `EthosRestriction`, and `EthosNotice` / `showEthosRefusal` say it: why (the minimum Ethos, or an Ethos below
zero), the day a raised minimum starts when Oxy gives one, and the appeal link exactly as Oxy gave it. The composer
(links, and posting itself), the first message to a stranger and the create-community form all use it; its words are
the `ethos.notice.*` keys in every catalog. The appeal address is Oxy's `appealUrl`, opened as given: a standing is not
tied to one decision, so there is no `/moderation/appeal/<statementId>` to build.

A raised threshold gives a notice period: Oxy stores it as `pending` with `effectiveAt` seven days ahead, and
`GET /ethos/standing` reports such an extra as `ending` so the app can say so before it is lost. Decreases apply
at once. The threshold formula is Oxy's and published with `GET /ethos/thresholds`.

Mention enforces what it owns. Local follows and the delivery of an Allo message are Oxy's and Allo's: Mention
slows a negative account's follows of fediverse accounts and the chat-request notice that introduces a sender
to a stranger, and nothing more.

## Instance Ethos

A remote instance whose posts juries keep confirming as spam ranks a little lower in
ranked feeds. Soft by construction: never a block, never defederation, and never for an author the reader follows.

- **Evidence**: the standing jury rulings CrowdSource already delivers (`quality_signals`, source `jury`), only
  `integrity.spam` findings against the author, counted only while in force (`isRulingInForce`), so an appeal lifts a ruling at the next run.
- **Measure**: `rate = confirmed posts / posts the instance's accounts wrote in 30 days`. An instance needs at least
  5 confirmed posts **and** 100 posts in the window. `weight = 1` up to a 2 % rate, falling linearly to **0.7**
  at 20 %, never lower. The constants are `MtnConfig.feed.qualitySignals.instanceEthos`.
- **When**: once a day in quiet hours (03-05 UTC) by `InstanceEthosJob`, which replaces the table
  `federated_instance_ethos` (a domain and counts, no person). It measures whether or not scoring is on.
- **Applied**: `FeedRankingService.rankPosts` multiplies the score by the weight, only while scoring is on.
