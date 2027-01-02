# Creator tips in FairCoin

A person can tip a creator in FAIR from the creator's posts and profile. The FAIR
goes from the tipper's wallet to the **creator's own Peable wallet** in one
transaction. Oxy, Peable and Mention never hold or convert anyone's FAIR, never
create a wallet for anyone, and Mention takes no fee: a tip carries no application
fee, no transfer and no platform address as an output. Nothing in the product or
its copy states a price or a value for FAIR in another currency. Payments go only
through Peable
([FairCoin sellers](https://github.com/OxyHQ/Peable/blob/main/packages/sdk/docs/connect-faircoin.mdx)).

## Nothing to link

A creator does nothing to receive tips. Mention names the creator's **Oxy user id**,
and Peable resolves their wallet from it: a Peable wallet is the Oxy account's own
identity key (the `#key-1` of its DID), or, for an account that signs in by email, a dedicated key its owner's device
made and registered (below). Either way the address a tip pays derives from a **public** key Peable
holds, and no secret is ever sent, stored or held by Mention, Oxy or Peable. A person who has a Commons
identity already has a wallet, and so can be tipped from the first day.

- **Peable is the authority for the recipient.** `POST /tips` opens (or finds) the
  creator's Peable connected account,
  `connectedAccounts.create({ external_ref: 'mention:tip-creator:<oxyUserId>', faircoin: { network, oxy_user_id } })`,
  and a `FAIR` Checkout Session on behalf of it. A first-party app's own people need
  no confirmation there (Peable ADR 0027 D2a): the account is `active` at once, and
  Peable refuses the session `409 faircoin_wallet_missing` while the Oxy account has
  published no identity key. Mention only ever holds the connected account's id, on
  the tip.
- **One setting: Accept tips.** Settings → Tips has one switch, `user_settings.tips_accept`,
  **on** for every native account, existing ones included. Off hides the Tip action on
  the creator's posts and profile, and `POST /tips` refuses a new tip to them
  (`creator-not-receiving`). A creator who had switched tips off in the earlier,
  link-based version stays off (migration 0248).
- **Federated accounts** have no Oxy account to hold a wallet: they never show the
  Tip action, and `POST /tips` refuses them (`creator-not-receiving`).

### A creator who has no wallet yet: their own device makes one

An account that signs in by email has no identity key, so no wallet. **Mention, Oxy and Peable never create
one and never hold a key**, and nothing here touches the account's sign-in methods (linking a Commons root, which
removes the email and password, is a different, deliberate act this feature never does). Instead **the
creator's own device makes a dedicated wallet on its own**, with nothing to set up:

- The next time a signed-in native account that takes tips opens Mention and has no wallet,
  `TipWalletProvisioner` (idle, after the first screen; the code and the FairCoin library load lazily) makes a
  BIP39 recovery phrase from the platform's secure random source, **stores it in the device's secure storage
  first** (iOS Keychain / Android Keystore, this device only and out of backups; on the web an AES-GCM-encrypted
  IndexedDB record under a non-extractable `CryptoKey`), reads it back, and only then registers.
- What is sent is only the wallet's **public key** and a **signature** proving the device holds the private half,
  bound to the signed-in account (`peable:receive-key:v1:<oxyUserId>:<publicKey>`): `POST /tips/wallet` →
  Peable `POST /v1/faircoin_wallets/receive_key`, for the account the call acts for. The phrase, seed and private key
  never leave the device: not to Mention, Oxy or Peable, a log or analytics.
- The receive key is the private key at `m/9001'/0'/0'` of the phrase's BIP39 seed (`TIP_WALLET_DERIVATION_PATH`), a
  branch no ordinary BIP44 wallet uses. Peable pays to addresses derived from its public key
  (`deriveSocialReceiveAddress`) and the holder spends with `deriveSocialReceiveSpendingKey(privateKey, index)` from
  `@fairco.in/core`.
- **Write-once, never overwritten.** A second registration of the same key is the same answer; of another key is
  refused `wallet-exists` and the device adopts the registered wallet: it discards only a wallet it generated and
  never registered (which holds no funds) and offers to restore the registered one from its phrase. A failed
  request retries with the **same** persisted wallet, never a second. Two tabs are serialised by a Web Lock, two
  devices by Peable's write-once answer.
- **An account with an Oxy identity key keeps it**: Peable refuses a registration beside one
  (`identity_wallet_exists`), the device never makes a wallet for it, and a real identity key wins over a registered
  one if it is ever linked.
- **Federated accounts** never get one: they have no Oxy account and never sign in.
- **Back up and restore.** Settings → Tips shows, for a wallet this device holds, "Show recovery phrase" (read from secure
  storage only when asked, shown on screen only, with a plain warning) and, on a device that does not hold the registered
  wallet, a restore field: the phrase is checked against the registered **public** key and stored only if it matches.
- **Until the wallet exists**, the Tip action is hidden for the creator (`GET /tips/creators/:accountId` says
  `{ tipsEnabled: false }`; `POST /tips` answers `wallet-missing` and opens nothing), and tips work as soon as it is
  registered: the wallet state is read again within 30 seconds, at once when the creator checks in Settings.
- **Spending, in the Peable app.** Settings → Tip wallet in the Peable wallet (web and devices) opens the wallet from
  its recovery phrase, entirely on the device: the phrase makes the receive key in memory, the account's addresses come
  from Peable's watch set and are re-derived locally, the balance and what was received are shown, and a send is built and
  signed on the device (each input with its own child key) and relayed as the signed transaction only. Nothing secret
  reaches Mention, Oxy or Peable. Mention's Settings → Tips backup points the creator there. The derivation is pinned by
  test vectors that both repos repeat (`03a11e45…8151` for the all-`abandon` phrase).
- **Never deleted.** A registered wallet's phrase is never deleted by Mention: not on sign-out or an account switch (it is
  scoped to its account on this device), and not when the account later gets an Oxy identity key, which becomes its wallet
  for new tips while the old wallet stays backed up here and importable in the Peable app (Peable keeps the registered key
  and the addresses handed out under it). Only a wallet this device generated and never registered, which holds nothing, is
  dropped.
- **No fallback for an account Oxy cannot answer for.** Peable uses the registered key only when Oxy answers that the
  account has no identity key; a deleted account or an Oxy outage resolves nothing, so nothing is paid to a registered key
  it should not be.

`GET /tips/settings` says which case it is (`wallet: 'ready' | 'missing' | 'unknown'`, `walletSource`, and the
registered **public** key so a device can tell whether it holds it). The wallet state always comes from **Peable**
(`GET /v1/faircoin_wallets/{oxyUserId}`, cached here for 30 s/5 min): Mention keeps no copy of Peable's wallet rules, and
Peable alone decides the recipient of every payment, again for every tip.

## How a tip is paid

**A tipper pays** in Peable's sheet. `POST /tips` opens a tip row and a `FAIR`
Checkout Session for `payment_method_types: ['faircoin']` with `connected_account`
set to the creator's account (embedded, one hour). The client hands its
`client_secret` to `PeableSheetCheckout`, which shows the FAIR amount and the wallet
request and never a card.

Peable decides, and Mention always reads Peable again:

- A tip settles only when Peable's read of its session is `complete` and `paid`
  **and** its payment is a succeeded FairCoin payment of exactly that amount to
  exactly that account with no application fee. A session that is not this tip's
  order (another amount, currency, account, network, extra payment methods)
  is refused, never settled.
- A webhook body, a return URL and a client's word decide nothing; each only says
  _when_ to read Peable (`tipService.reconcileTip`). That is why a replayed, late or
  out-of-order delivery is harmless.
- A tip Peable refuses for good (`faircoin_wallet_missing`, an amount below what the
  network relays) is closed `failed` at once, so the tipper's next attempt is a new
  one and nothing waits on it.

## Data

`tips` (tipper, creator, optional post, `amount_fair_base_units`, network, `status`
`pending|settled|failed|expired`, the tipper's `idempotency_key`, the Peable account,
session and payment ids, `settled_at`) and one column on `user_settings`,
`tips_accept`. Amounts are FAIR base units (1 FAIR = 10^8), 0.01–10,000 FAIR. A tip
is `(tipper, idempotency_key)`-unique, so a retried request finds the same tip and the
same session (Peable's idempotency key is the tip id). Deleting a post keeps its tips
(`post_id` is `ON DELETE SET NULL`).

`creator_tip_accounts` (the earlier opt-in: Peable account, state, `enabled`) is **no
longer read or written**. Migration 0248 copied what it held (`enabled = false` into
`tips_accept = false`, the Peable account into `tips.peable_account_id`); the table is
dropped in the release after the one that stopped reading it, because a running image
of the previous release still selects from it.

Erasing an account deletes every tip it sent or received
(`docs/account-erasure.md`); Peable keeps its own payment records.

## Settlement and the creator's notice

`POST /webhooks/peable/tips` (raw body, `WebhooksResource.constructEvent`, ahead of
the JSON parser) handles `checkout.session.completed | async_payment_succeeded |
async_payment_failed | expired`. It answers 503 when the read fails so Peable
redelivers, and 204 for anything that is not ours (`connected_account.updated`
included: an endpoint made before creators stopped linking is still subscribed to
it). The same reconcile also runs when the tipper reads the tip (`GET /tips/:id`,
which the payment sheet polls after the gateway closes the order) and when the creator
opens Settings → Tips, so a tip settles even if a delivery is late.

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

| Method | Path             |                                                                                         |
| ------ | ---------------- | --------------------------------------------------------------------------------------- |
| GET    | `/tips/settings` | The viewer's Accept tips switch, their wallet's state and received tips                 |
| PATCH  | `/tips/settings` | `{ acceptTips }`                                                                        |
| POST   | `/tips/wallet`   | `{ publicKey, proof }`: register the public key of a wallet the viewer's device made    |
| POST   | `/tips`          | `{ creatorId, amountFairBaseUnits, postId?, idempotencyKey }` → `{ tip, clientSecret }` |
| GET    | `/tips/:id`      | A tip, as its tipper or creator                                                         |

Public: `GET /tips/creators/:accountId` → `{ tipsEnabled }` (a native account that
takes tips and has a wallet). Posts carry the first half of that as `user.tipsEnabled`,
stamped in `buildUserMap` from the `user_settings` read the hydration **already makes** for
post authors' privacy (`loadGraphPrivacy` also selects `tips_accept`: no query of its own on the feed's hot
path, pinned by the statement-budget test), never inside the cached Oxy identity and never able to fail a
feed. Only post authors get the hint (a mention or a replier's menu is never opened). The wallet is **not** read for a
feed: a post's menu asks once, when it opens, through the same public route
(`useTipEligibility`, 60 seconds), and a profile asks once. No Peable call is ever made
per post. It is a hint: `POST /tips` re-checks, refuses a tip to yourself, a creator
who switched tips off, a federated account, a creator with no wallet, a post that is not
the creator's or not readable, and a block either way (`self-tip`,
`creator-not-receiving`, `wallet-missing`, `not-found`, `blocked`).

`POST /tips` reaches Peable, so it has a limit of 20 a minute per account
(`tipRateLimiter`); reads are not limited.

Errors answer `{ code }` with the closed codes in `@mention/shared-types/tips`;
Peable's own messages never reach a client.

## Client

Tip is a row in a post's ⋯ menu (built when pressed, so a feed row mounts nothing;
it appears once the author's wallet is confirmed) and an action on a profile, both
only for a native creator who takes tips and has a wallet, and never for yourself. The
amount sheet offers presets (1, 5, 10, 25 FAIR) and a typed amount parsed from digits,
never floats (`parseFairAmount`). It carries a short, plain note that FairCoin transfers
are peer-to-peer and cannot be undone once sent, and that the FAIR goes straight to the
creator's own wallet with no fee. `TipCheckoutHost` (one, in `AppProviders`) pays the
open tip in Peable's sheet.

## Production configuration

Mention has no Peable key and no merchant of its own. `peableForOxyService` acts for the person a call is about
(`actingFor`: the tipper) as the workload Peable binds to Mention's **app scope on the one Oxy merchant** (Peable
ADR 0027, docs/boost.md), where a scope sees only what it opened:

- **Creators** are connected accounts Mention opens at a first tip, named `mention:tip-creator:<Oxy user id>`. The
  name is only a rule against collisions; what makes an account Mention's is `connected_accounts.app`, which
  Peable sets from the verified scope at the insert (an account the merchant itself named `mention:…` is not
  Mention's).
- **Tips** are `FAIR` sessions for Mention's own "Mention tip" product (`price_data.product`; a scope cannot describe
  a product inline). The gateway finds it by its metadata mark, or makes it once, and the network follows it:
  `testnet` in test mode, `mainnet` in live mode.
- **The webhook endpoint** is Mention's own (`webhook_endpoints.app`): Peable sends it only the events of
  Mention's creators, never the merchant's other events or another app's.

Enabling it needed, in this order (all done; kept here for a rebuild):

1. **Oxy's registry** declares `on: PEABLE_APPLICATION_ID, effect: 'write'` for Mention (OxyHQ/oxy#2836, #2837).
2. **Peable supports it**: scoped Connect, FairCoin-only checkout for a scope's own sellers and scoped webhook
   endpoints (OxyHQ/Peable#410), and a first-party app's own people needing no confirmation. **Deploy Peable
   before Mention**: Mention's `POST /tips` relies on a scoped account being `active` at once.
3. **The tips webhook endpoint** is provisioned by one job of the release image, `provisionTipsPeable`
   (`packages/backend/src/scripts/provisionTipsPeable.ts`), with Mention's own workload identity: no key and no person
   at Orbit. It creates the endpoint `https://api.mention.org/webhooks/peable/tips` subscribed to the four
   `checkout.session.*` events. Peable shows a signing secret once, so the job **seals it to a public key the
   operator holds** and prints only the ciphertext (`SEALED_TIPS_WEBHOOK_SECRET=`). It is dry-run by default,
   refuses to create an endpoint without `--recipient-key`, and is idempotent (`--roll-secret` re-mints a lost secret).
4. **The operator opens the ciphertext** with the private key and writes the result straight to SSM as a
   `SecureString` at `/oxy/mention/TIPS_PEABLE_WEBHOOK_SECRET` (`aws ssm put-parameter`), never to a terminal, a
   file or a chat.
5. **The task binding** (`TIPS_PEABLE_WEBHOOK_SECRET` in both backend deploy workflows).
6. **Deploy Mention.** The migrations (0246–0248) run before the rollout.

| Setting                      | Where  | Requirement                                                                                                                                                             |
| ---------------------------- | ------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `TIPS_PEABLE_WEBHOOK_SECRET` | secret | The signing secret above. Absent: the route answers 404 and tips still settle when the tipper's or creator's client reads them (`GET /tips/:id`, `GET /tips/settings`). |

There is no switch to turn. Validate a tip's whole path (tip, settle, notice) between two of your own accounts
before announcing it; a tip is a real FAIR transfer once the merchant is live.
