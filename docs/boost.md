# Paid Boost

Boost lets a person pay Oxy Platforms, Inc. to increase the recommendation weight of their
own post or another author's eligible post. The post's Boost button shows its available
balance. The sheet lists who has paid, with one entry per payer and no contribution amounts.
Mention calls paid reach **promotion** internally. The legacy wire name `boost` still means
a free repost in existing fields and URLs.

## Release switches

| Backend environment variable | Default | Effect                                                                                                                                                            |
| ---------------------------- | ------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `BOOST_ENABLED`              | `false` | Enables the Boost API, balances and paid ranking. With the switch off, the paid endpoints return 404 and the feed skips paid weighting and impression accounting. |
| `BOOST_LABEL_ENABLED`        | `false` | Separately gates the dormant disclosure payload, why API and public transparency API. Keep this false for the approved Boost UI.                                  |

Keep `BOOST_ENABLED` and Oxy checkout off through deployment and initial smoke tests.
Before authorizing live purchasing, verify that Mention Annex A section A6 is live, the
frontend controls are deployed, and the Oxy billing gateway has been verified.
Keep `BOOST_LABEL_ENABLED` off after rollout.
[Unified Oxy Terms](https://oxy.so/transparency/legal/terms/#section-24-heading-6).

Oxy owns the separate `BILLING_MENTION_BOOST_CHECKOUT_ENABLED` switch for new purchases
and `BILLING_MENTION_BOOST_TERMS_VERSION` for the published terms. With Oxy checkout
unavailable, purchases return `503 payment_unavailable`. The Oxy workload declaration,
checkout contract and prerequisites are tracked in the billing PR.
[Oxy one-time Boost billing](https://github.com/OxyHQ/oxy/pull/2496).

### Production rollout

After the initial smoke tests and release checks pass, wait for the owner to confirm
the flag-flip order. When that order calls for enabling Mention Boost:

1. In the Mention GitHub repository, open **Settings → Secrets and variables →
   Actions → Variables**. Set the repository variable `BOOST_ENABLED` to
   `true`. Leave `BOOST_LABEL_ENABLED` unset or set it to `false`.
2. From **Actions**, run **Redeploy Mention Backend Configuration** on `main`
   and wait for the ECS rollout to complete. The workflow reuses the running
   backend image and renders both variables into its new task definition.
3. Before opening checkout, sign in with a known-adult account and request
   `GET /posts/:id/boost?currency=EUR` for a readable, eligible public post.
   Expect HTTP 200 with `enabled: true`, the minimum amount and the balance.
   Confirm that **Hide boosted recommendations** is present and defaults off on
   an account that has never changed it. Confirm that the Boost button opens
   the payer sheet.

To roll back, set `BOOST_ENABLED=false`, rerun the same configuration workflow
and verify the Boost endpoint returns HTTP 404.

## Eligibility and delivery

- Eligible posts are original, published, public, safety-eligible and classified, with an
  author whose audience is public. Reposts, replies, quotes, posts under review and posts
  subject to content warnings are excluded.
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
acknowledgement, reviewed terms and checkout idempotency key before asking Oxy to start
checkout. A pending session cannot fund a top-up. An authenticated Oxy settlement must
match the saved payer, post, amount and currency.

Mention calls Oxy's one-time checkout and status endpoints as its registered first-party
workload. The ADR 0066 `oxy:mention-boost` write declaration on the Oxy side covers review,
checkout, settlement polling, and withdrawals. Each call acts for the verified payer with
the `oxy-api` audience. Foreground checkout and withdrawal requests require the payer's
own signed-in session. Mention keeps the session bearer at the API boundary. Oxy and its
checkout show the gross total and applicable taxes before payment and on the order summary.
The consent text refers to Annex A section A6 under Mention's terms.

The leader polls Oxy by the stored operation key after the payment sheet closes. Only a
verified settlement matching the stored payer, post, amount, and currency funds delivery.
If the original response was lost, it checks that same key before replaying the frozen
checkout request. Oxy billing, tax and refund setup remain release prerequisites. Oxy's
FairCoin path also needs the approved Treasury repayment and tax reversal procedure.

The withdrawal endpoint records the consumer's request, freezes further delivery of that
top-up and records the unused amount. It uses the Oxy billing operation and a durable
withdrawal ID for idempotent refund and email acknowledgement. The billing request
reports the frozen undelivered share in EUR micros. Oxy rounds it to cents once, and
Mention verifies the echoed refund and request bindings before accepting the result. The original verified
payment timestamp sets a 14-day withdrawal deadline. Delivery stops on author removal
without initiating a refund, and the payer retains the withdrawal path for any eligible
unused balance. A payer-only account endpoint retains that path when the originating
post is deleted or inaccessible.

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
- `GET /transparency/boosts?cursor=` reads the paginated disclosure dataset when both
  switches are on. The payer is shown by handle only. The dormant
  `GET /posts/:id/promotion/why` requires the same flags and a matching viewer delivery
  receipt.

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
counts. Oxy billing owns fiscal records. The repository retains the post identifier
after deletion and does not archive deleted text or media. It implements Mention's
retention policy informed by the DSA repository period. Legal owns the determination of
which disclosure obligations apply to the release. [Digital Services Act, Articles 26,
28 and 39](https://eur-lex.europa.eu/eli/reg/2022/2065). [Political advertising
regulation](https://eur-lex.europa.eu/eli/reg/2024/900/oj/eng).

## Follow-up

Any future author payout requires the author's own Stripe connected account. The
current payment is Oxy revenue.
