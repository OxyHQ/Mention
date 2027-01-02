# Paid Boost

Boost lets a person pay Oxy Platforms, Inc. to increase the recommendation weight of their
own post or another author's eligible post. Every post has a Boost button, which shows
what the post has received from Boosts. The sheet lists who has paid, with one entry per payer and no contribution amounts.
Mention calls paid reach **promotion** internally. The legacy wire name `boost` still means
a free repost in existing fields and URLs.

Boost has no switch: the API, balances, paid ranking and their disclosure always run
together. What checkout needs before it can charge is configuration, listed under
[Billing and tax setup](#billing-and-tax-setup). Without it the sheet says payments are
unavailable, and everything else works.

The button is on every post in an action bar (feeds, profiles, post detail, Clips and
Watch), for every reader, and never depends on what the API sent. Whether this post or this
person may boost is answered with its reasons in the sheet, and enforced by the server. A
signed-out reader who presses it is asked to sign in.

The Boost terms are in Annex A, section A6 of the
[Unified Oxy Terms](https://oxy.so/transparency/legal/terms/#section-24-heading-6).

## Checking production without paying

1. Sign in with a known-adult account and request `GET /posts/:id/boost?currency=EUR`
   for an eligible public post. Expect HTTP 200 with the minimum amount and what it has received.
2. Confirm **Hide boosted recommendations** is present and defaults off on an
   account that has never changed it. Confirm the Boost button opens the payer
   sheet with both consents unticked. On a post that has a Boost, confirm the button
   shows its amount signed in and signed out, and the three-dots menu offers
   **Post info**.
3. Confirm `GET /transparency/boosts` returns HTTP 200. `GET /posts/:id/promotion/why`
   returns HTTP 401 signed out, and HTTP 404 for a viewer who was not served that post
   as paid. Leave the payment submission untested in production.

## Disclosure

The disclosure on a boosted post is its **Boost button**, in the action bar right
after Repost, showing the money the post has received as a like count is shown: everything
paid, minus what a payer withdrew. It does not fall as the money is spent, and it stays when
the Boost ends. There
is no separate ad label or badge on the post. The amount appears wherever the post
does: feeds, profiles, post detail, Clips and Watch, a quote of the post inside
another post, and the embedded player (`/embed/:id`), which has no action bar and
draws the same rocket and amount as a link to the post.

A compact card has no action bar and is itself the link to the post, so it draws the
rocket and amount without the button (`BoostAmount`), and adds them to what it reads
aloud. These are the media and video grids of a profile, the cards of the Watch
catalogue, its shelves, playlists, suggestions and history, and the quoted post in the
composer. The Android home-screen feed widgets draw them beside the author's name, as
of the widget's last refresh. They appear only while `paidPromotion` is present:
`promotionBalance` alone also arrives on posts no Boost is funding now.

- Hydration puts `promotionBalance` (the money received) on every post that has any, and
  `paidPromotion` (ad ID, payer, and whether someone other than the author paid) on every
  post a Boost is funding, for every reader: feeds, post detail and permalinks, nested posts, and
  signed-out requests, including pages served from the anonymous feed cache. A
  failed read of the Boost rows fails the request. If Oxy cannot name the payer, the
  amount stays and `payer` is absent.
- Paid ranking resolves the payer first: a Boost whose payer cannot be named gets no
  paid weight. The amount and payer are set in the same step that ranks the post.
- Paid weight applies only to a request that declares it draws this, with
  `boostAmount=1` on `GET /feed/mtn`. An older app build or open tab, and any other
  API client that does not declare it, receives the organic ranking.
- The app shows the button with its amount to signed-out readers too. On a boosted post
  pressing it opens **Post info**, which offers the sign-in.
- A boosted post's three-dots menu has **Post info**: the post has a Boost, who paid,
  why it is shown and the main parameters, and links to privacy settings (signed in),
  `GET /transparency/boosts` and the Boost terms.
- `GET /posts/:id/promotion/why` answers for a viewer with a delivery receipt, and
  `GET /transparency/boosts` publishes the repository.

## Eligibility and delivery

- Eligible posts are original, published, public, safety-eligible and classified, with an
  author whose audience is public. Reposts, replies, quotes, posts under review and posts
  subject to content warnings are excluded.
- A post with a live room is excluded when the room's radio station broadcasts under a licence
  that does not allow commercial use (CC BY-NC-SA), or one Mention does not recognise. Syra
  owns the licence. Every purchase and every opening of the sheet asks Syra, and no answer is
  a refusal (`room-license`). The answer is kept in `syra_room_licenses`, which delivery, ranking and the
  feed read, and is asked for again within the hour while the post is being shown. Such a post
  carries `promotionBarred` and no amount, so it has no Boost button, in installed apps either.
  A post that only links to a room is an ordinary post.
- Every purchase requires an explicit `political: false`. Mention rejects the classifier's
  `politics` topic and multilingual political, gambling and animal-sale matches. An edit
  or reclassification can exclude an existing Boost. A report immediately stops paid
  delivery. Policy refusals return machine-readable reasons and a private decision ID.
  The paid record keeps stop reasons. Mention's existing CrowdSource integration
  handles content cases, and Boost purchase decisions are stored separately.
- Only a known adult on Oxy's standard feed profile can purchase or receive paid reach.
  People with unknown age are excluded from both. The viewer can disable paid weight
  through `privacy.hideBoostedPosts` in profile settings. Buttons and balances are independent
  of that preference.
- Authors can set `privacy.allowBoostsFromOthers` to false. This rejects new third-party
  purchases and excludes existing third-party top-ups from delivery. Authors can also remove
  a post's current Boost. Removal is recorded as `removed_by_author` and does not issue
  an automatic refund.
- A top-up only adds weight to posts that the ordinary For You discovery sources already
  admitted. The weight depends on the campaign budget and pace, with a maximum multiplier
  of 3. It uses no personal targeting or sensitive data. Trends and search currently apply
  no paid weighting. The paid signal does not override organic eligibility, ACLs, mutes,
  content safety or the discovery share limit.
- A confirmed top-up can deliver for up to 14 days. The daily pacing budget uses one third
  of the top-up's remaining budget at the start of the UTC day. A pace-controlled top-up
  spends €2 per 1,000 counted impressions. Mention stores purchases in EUR cents and
  accounts for delivery in millionths of a euro. The first release accepts EUR only, from
  €5 to €500 in whole cents. Balances are returned in EUR, including for viewers using
  another currency. Historic FAIR contributions are retained for existing records
  and do not fund EUR delivery.
- A server receipt binds paid delivery to the authenticated feed viewer and post. A later
  For You impression report must match that receipt. The ledger admits one paid impression
  per viewer and post per UTC day. An author's own view never counts. The budget charge,
  deduplicated impression and aggregate counters update atomically.

## Checkout and withdrawal

Mention validates the post and the payer before issuing a contribution. The purchase
requires `political: false`, `immediateStartAcknowledged: true`, the reviewed
`termsVersion` and an exact EUR amount. The contribution persists the consent time,
acknowledgement, terms version and checkout key before making provider calls.
The embedded sheet reuses its request ID when retrying the same reviewed order.

Boost is Oxy Platforms, Inc.'s own sale, on the one Oxy merchant where every
first-party product is sold. Mention works there inside its own app scope, which
Oxy's first-party registry declares (`commerce: { merchant: 'oxy', app: 'mention' }`):
it opens, reads and refunds only the orders of its own products
([Peable ADR 0027](https://github.com/OxyHQ/Peable/blob/main/docs/adr/0027-peable-is-the-payments-platform-for-every-oxy-app.md)).
Mention uses `peableForOxyService` with its registered workload acting for the payer.
It creates an embedded, one-time payment session without a seller or connected
account. Peable treats this as a platform charge without an application fee or
transfer. Mention Plus subscriptions and grants are still managed by Oxy.
[Peable ADR 0015](https://github.com/OxyHQ/Peable/blob/main/docs/adr/0015-orbit-funds-flow.md)

### Billing and tax setup

The values are constants in `fixedEnvironment` (`packages/backend/src/config/index.ts`).
The webhook signing secret is the one backend variable: it comes from SSM, so its
parameter is written first and then bound in both backend deploy workflows. There is
no switch: a deployment without the secret answers `503 payment_unavailable`.

| Setting                       | Where    | Value                                                                                                                                       |
| ----------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `BOOST_PEABLE_MERCHANT_ID`    | constant | The Oxy merchant. Every payment must name it.                                                                                               |
| `BOOST_PEABLE_PRODUCT_ID`     | constant | The product "Mention Boost", in the `mention` app scope.                                                                                    |
| `BOOST_PEABLE_WEBHOOK_SECRET` | secret   | Signing secret of the Oxy merchant's endpoint `https://api.mention.org/webhooks/peable/boost` (`/oxy/mention/BOOST_PEABLE_WEBHOOK_SECRET`). |
| `BOOST_PEABLE_MODE`           | constant | `live`. The product and the session must match it, so another environment's workload cannot sell.                                           |
| `BOOST_PEABLE_RETURN_URL`     | constant | `https://mention.org/`, for payment methods that leave the page.                                                                            |
| `BOOST_PEABLE_TAX_CODE`       | constant | `txcd_10000000`, electronically supplied services. The product must carry it.                                                               |
| `BOOST_TERMS_VERSION`         | constant | The date of the published Terms. Change it when their Boost section changes.                                                                |

Oxy's registry also declares that Mention acts for a person on Peable (`write`).
Without either declaration, or when the product is archived or has another tax code,
checkout answers `503 payment_unavailable`.

The endpoint subscribes to `checkout.session.completed`,
`checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`,
`checkout.session.expired`, `refund.created`, `refund.updated` and `refund.failed`. It
belongs to the merchant, so other Oxy products' events reach it too; Mention answers
them `204` and acts only on its own references.

Boost sends the same tax parameters as Mention Plus: `automatic_tax` and a required
billing address. Peable keeps the address on the session. Neither product collects a
business VAT ID.

Peable asks Stripe Tax for a rate only where the Oxy merchant has an approved
registration **in Peable**. A registration that exists only on the Stripe account has
no effect: the sale is recorded as `not_registered` with no VAT. A person with
`billing:manage` on the merchant adds and approves it in Orbit, under Tax > Collection;
a service cannot. Approval links a matching Stripe registration that already exists.
The same page holds the countries where an unregistered sale is refused before payment
(`unregistered_consumer_sales.refuse_in`). Both settings apply to everything the Oxy
merchant sells. Boost needs no change when they change, because its price includes tax.
FairCoin refunds remain in manual review until Treasury has a repayment and
tax-reversal procedure.

### Business credit and settlement

Oxy owns the monthly Business grant and its fixed configured equivalents. Plus and
Creator do not receive this grant. The credit is Boost-only, expires at the billing
period end and has no rollover, refund or cash-out.

Mention reads `GET /billing/mention-boost-credits?currency=EUR` as the payer. It
freezes the period (including null), reviewed total and checkout key before calling
`POST /billing/mention-boost-credits/consume`. It replays the same request after a
lost reply. The receipt binds the period, key, currency, consumption ID, credit and
Peable-paid remainder. A currency mismatch stops checkout before payment. Only
the remainder goes to Peable. A fully credit-funded Boost settles without a session.

Mention persists the funding split and recovers a Peable session whose answer was
lost by repeating the same create with the checkout key. The provider's merchant, post,
payment and exact amount must match the saved order before funding. The embedded sheet shows Peable's tax-inclusive gross
remainder and uses that amount for its expected-price check. It requires the shared
Peable sheet release that uses confirmation responses and socket updates.
Mention processes signed checkout completion, async success, async failure, and
expiration events by rereading the exact merchant order. An authenticated socket
event tells the payer when Mention commits the result. A browser callback does
not fund delivery. For a held split, Mention calls
`POST /billing/mention-boost-credits/resolve` with `paid` after verified Peable
settlement, or `never_paid` after verified terminal nonpayment. An inconclusive lookup
leaves the hold in place. A released checkout cannot open another session.

### Withdrawal

Mention freezes the unused balance and request before calling Peable. The refund is the
proportional unused part of the Peable-paid amount, rounded half up in EUR cents.
A fully credit-funded withdrawal has a zero cash refund. Withdrawal never restores
grant credit. Card refunds use a durable Peable refund reference and receive signed refund
events. The lifecycle retries undelivered refund commands. A payer-only
account endpoint retains the withdrawal path when the originating post is deleted or
inaccessible. Author removal stops delivery without initiating a refund.

## API

These paths are relative to the Mention API mount.

- `GET /posts/:id/boost?currency=EUR` returns the minimum, purchase eligibility and reasons,
  remaining balance, `canRemove`, the payer list and the viewer's own withdrawable top-ups.
  Pass `cursor` for the payer list or `withdrawalsCursor` for top-ups. The response exposes
  `boostersNextCursor` and `withdrawalsNextCursor` when more rows exist. Payers blocked or
  muted by the viewer and identities Oxy no longer resolves are omitted.
- `GET /posts/:id/boost/checkout` returns the checkout review and `termsUrl` when billing
  is available.
- `POST /posts/:id/boost/contributions` validates the purchase and returns the pending
  contribution and checkout handoff when billing is available. Policy rejections return
  `422` and include `details.reasons` and `details.decisionId`.
- `DELETE /posts/boost/contributions/:id` abandons an unpaid contribution whose provider
  session never opened. Open sessions are reconciled with Oxy.
- `POST /posts/:id/boost/remove` stops the current paid weight for the post's author.
- `GET /posts/boost/contributions/withdrawable?cursor=` lists the authenticated payer's
  eligible top-ups, including top-ups on hidden or deleted posts. The next page uses
  `withdrawalsNextCursor`.
- `POST /posts/boost/contributions/:id/withdrawal` records a withdrawal. The response
  returns a withdrawal ID after Mention durably stops further spend.
- `GET /transparency/boosts?cursor=` reads the paginated disclosure dataset. The payer
  is shown by handle only.
- `GET /posts/:id/promotion/why` returns the payer, the parameters and the policy link
  to a viewer with a matching delivery receipt.

## Records and retention

Each settled contribution has a repository record carrying its post, author, payer,
amount, period, status, political declaration and ranking parameters. It carries UTC
daily impression counts, total impressions and unique reach. The ad record survives
post deletion. Viewer IDs are held separately for deduplication for up to 30 days and
are removed on post or viewer deletion. Redis delivery receipts expire after 30
minutes. Neither datastore exposes viewer identities publicly.

Mention retains delivery records for one year after delivery stopped and keeps
unresolved withdrawal records until billing resolves them. Account and channel erasure
clear author, payer and decision-requester identity references while retaining aggregate
counts. Peable holds the merchant’s fiscal payment records. The repository retains the post identifier
after deletion and does not archive deleted text or media. It implements Mention's
retention policy informed by the DSA repository period. Legal owns the determination of
which disclosure obligations apply to the release. [Digital Services Act, Articles 26,
28 and 39](https://eur-lex.europa.eu/eli/reg/2022/2065). [Political advertising
regulation](https://eur-lex.europa.eu/eli/reg/2024/900/oj/eng).

## Follow-up

Any future author payout requires the author's own Stripe connected account. The
current payment is Oxy revenue.
