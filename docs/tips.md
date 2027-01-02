# Creator tips in FairCoin

A person can tip a creator in FAIR from the creator's posts and profile. The FAIR
goes from the tipper's wallet to the **creator's own Peable wallet** in one
transaction. Oxy, Peable and Mention never hold or convert anyone's FAIR, and
Mention takes no fee: a tip carries no application fee, no transfer and no
platform address as an output. Nothing in the product or its copy states a price
or a value for FAIR in another currency. Payments go only through Peable
([FairCoin sellers](https://github.com/OxyHQ/Peable/blob/main/packages/sdk/docs/connect-faircoin.mdx)).

## The two halves

**A creator opts in** in Settings → Tips. Mention opens a Peable _connected
account_ (`ca_…`) that names the creator's **own Oxy account** as the receiver
(`connectedAccounts.create({ external_ref, faircoin: { network, oxy_user_id } })`)
and mints Peable's onboarding page (`createAccountLink(id, { rail: 'faircoin' })`).
The creator opens it signed in as themselves and confirms that tips paid to them
go to their Peable wallet. No key is sent or stored; Mention only ever holds the
connected account's id. Confirmation is refused by Peable while the account has
no Peable wallet (`faircoin_wallet_missing`), and the creator then creates the
wallet in Peable and confirms again.

**A tipper pays** in Peable's sheet. `POST /tips` opens a tip row and a `FAIR`
Checkout Session for `payment_method_types: ['faircoin']` with
`connected_account` set to the creator's account (embedded, one hour). The client
hands its `client_secret` to `PeableSheetCheckout`, which shows the FAIR amount
and the wallet request and never a card.

## What decides what

Peable decides, and Mention always reads Peable again:

- A creator is eligible only when Peable's own read of their connected account
  says `faircoin.status === 'active'` for the same Oxy user and network.
- A tip settles only when Peable's read of its session is `complete` and `paid`
  **and** its payment is a succeeded FairCoin payment of exactly that amount to
  exactly that account with no application fee. A session that is not this tip's
  order (another amount, currency, account, network, extra payment methods)
  is refused, never settled.
- A webhook body, a return URL and a client's word decide nothing; each only says
  _when_ to read Peable (`tipService.reconcileTip`). That is why a replayed,
  late or out-of-order delivery is harmless.

## Data

`creator_tip_accounts` (one row per creator: Peable account, network, `state`
`pending|active`, the creator's own `enabled` switch, `confirmed_at`) and `tips`
(tipper, creator, optional post, `amount_fair_base_units`, network, `status`
`pending|settled|failed|expired`, the tipper's `idempotency_key`, Peable session
and payment ids, `settled_at`). Amounts are FAIR base units (1 FAIR = 10^8),
0.01–10,000 FAIR. A tip is `(tipper, idempotency_key)`-unique, so a retried
request finds the same tip and the same session (Peable's idempotency key is the
tip id). Deleting a post keeps its tips (`post_id` is `ON DELETE SET NULL`).

Erasing an account deletes its opt-in and every tip it sent or received
(`docs/account-erasure.md`); Peable keeps its own payment records.

## Settlement and the creator's notice

`POST /webhooks/peable/tips` (raw body, `WebhooksResource.constructEvent`, ahead of
the JSON parser) handles `connected_account.updated` and
`checkout.session.completed | async_payment_succeeded | async_payment_failed |
expired`. It answers 503 when the read fails so Peable redelivers, and 204 for
anything that is not ours. The same reconcile also runs when the tipper reads the
tip (`GET /tips/:id`, which the payment sheet polls after the gateway closes the
order) and on the creator's refresh (`POST /tips/settings/sync`), so a tip
settles even if a delivery is late.

Exactly one caller moves a `pending` tip to its outcome. Settling creates one
`tip` notification for the creator (actor: the tipper, entity: the tip) through
the ordinary notification writer: row, socket event, push. A settled tip seen
again re-attempts the notification, which is unique per tip, so a crash between
the two never loses it. The inbox reads the amount from the tip when it is listed
(`tip: { amountFairBaseUnits, postId }`); the tipper sees the confirmation in the
payment sheet, driven by `GET /tips/:id`, and the creator sees the received
total and recent tips in Settings → Tips.

## API

Authenticated (`/tips`, the signed-in person themselves, never a service app, a
capability or MCP):

| Method | Path                  |                                                                                         |
| ------ | --------------------- | --------------------------------------------------------------------------------------- |
| GET    | `/tips/settings`      | The viewer's opt-in status and received tips                                            |
| POST   | `/tips/settings/link` | Peable's onboarding URL (a new one each time)                                           |
| POST   | `/tips/settings/sync` | Read the account and any waiting tip from Peable now                                    |
| PATCH  | `/tips/settings`      | `{ enabled }`                                                                           |
| POST   | `/tips`               | `{ creatorId, amountFairBaseUnits, postId?, idempotencyKey }` → `{ tip, clientSecret }` |
| GET    | `/tips/:id`           | A tip, as its tipper or creator                                                         |

Public: `GET /tips/creators/:accountId` → `{ tipsEnabled }`. Posts carry the same
fact as `user.tipsEnabled`, stamped in `buildUserMap` with one indexed read per
page of authors and a 30 second per-task memory (`services/tips/tipEligibility`),
never inside the cached Oxy identity and never able to fail a feed. It is a hint:
`POST /tips` re-checks the account, refuses a tip to yourself, a creator who is not
receiving, a post that is not the creator's or not readable, and a block either
way (`self-tip`, `creator-not-receiving`, `not-found`, `blocked`).

`POST /tips`, `POST /tips/settings/link` and `POST /tips/settings/sync` each reach Peable, so they share a limit
of 20 a minute per account (`tipRateLimiter`); reads are not limited.

Errors answer `{ code }` with the closed codes in `@mention/shared-types/tips`;
Peable's own messages never reach a client.

## Client

Tip is a row in a post's ⋯ menu (built when pressed, so a feed row mounts nothing)
and an action on a profile, both only for a creator who receives tips and never
for yourself. The amount sheet offers presets (1, 5, 10, 25 FAIR) and a typed
amount parsed from digits, never floats (`parseFairAmount`). It carries a short,
plain note that FairCoin transfers are peer-to-peer and cannot be undone once
sent, and that the FAIR goes straight to the creator's own wallet with no fee.
`TipCheckoutHost` (one, in `AppProviders`) pays the open tip in Peable's sheet.

## Production configuration

Mention has no Peable key. `peableForOxyService` acts for the person a call is
about (`actingFor`) as the workload Peable binds to Mention's merchant
(docs/boost.md), and the network follows that merchant: `testnet` in test mode,
`mainnet` in live mode. The one setting is the webhook's signing secret:

| Setting                      | Where  | Requirement                                                                                                                                                                                                                                                                                                                                                      |
| ---------------------------- | ------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `TIPS_PEABLE_WEBHOOK_SECRET` | secret | The signing secret of a Peable webhook endpoint for `https://<api>/webhooks/peable/tips` with `connected_account.updated` and the four `checkout.session.*` events. Absent: the route answers 404 and tips still settle when the tipper's or creator's client reads them. SSM `/oxy/mention/TIPS_PEABLE_WEBHOOK_SECRET`, bound in both backend deploy workflows. |

Peable must be able to open FairCoin connected accounts for Mention's merchant
and must have opened FairCoin on `mainnet` (`faircoin_network_closed` otherwise,
shown to the creator as "tips are unavailable"). Validate onboarding, a tip's
payment, settlement and the creator's notice in test mode (testnet) first.
