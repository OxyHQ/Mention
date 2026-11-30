# Boost: paying to reach more people with a post

> **Direction (owner, 2026-11).** The model below (tiers bought by the author) is being replaced by a
> **pot per post**: anyone can add to any eligible post, the author's consent is not needed, nothing is
> refunded if the post is deleted, and delivery spends the pot. The button looks like the like button and shows
> what is left, in the viewer's own currency. The minimum is 5 EUR or its equivalent; Oxy's base currency
> is FairCoin, so amounts are stored in FAIR. The pot (`post_boost_pots`, `post_boost_contributions`, the
> `/posts/:id/boost` routes) is built; **delivery still reads the tiers** and moves to the pot in the next
> step, after which the tier code and `post_promotions` are removed.

A person can buy views for **their own post**. It is not an ad system: there are
no advertisers, campaigns or reserved slots. The promoted post travels through the
ordinary ranked feed, reaches people who would not otherwise see it, and carries a
small "Boosted" label.

In code and storage this is called **promotion** (`post_promotions`,
`services/promotion`, `MtnConfig.promotion`). "Boost" is what people read; it is
not used as an identifier because `boost` still means _repost_ in stored values
and in the deprecated wire names until that rename completes.

**Status: built behind an off switch.** `MtnConfig.promotion.enabled` is `false`.
Nothing is purchasable and nothing is delivered until the payment capability, the
merchant and the prices are approved (see "What has to exist outside Mention").

## What is bought

A **tier** from `MtnConfig.promotion.tiers`: a number of impressions to be spent
over at most `durationHours`. Prices are never in Mention: they come from the
payment catalogue, and a client never sends one.

## Who may promote what

`services/monetization/promotion/eligibility.ts` is one pure function; each rule is a reason
code a client maps to copy:

- `not-owner`: only the author's own post;
- `not-original`: not a repost, quote or reply (that would spend money on
  someone else's words);
- `not-public`, `not-published`;
- `content-restricted`: anything the feed itself keeps out of discovery
  (sensitive, NSFW, behind a content warning). Payment never widens a gate;
- `audience-closed`: the author keeps posts inside an audience (non-public profile);
- `buyer-protected`: the account is under the protected age profile (oxy ADR
  0068), which never sees ranked feeds and so is never a buyer either;
- `already-promoted`: one open promotion per post, enforced by a partial unique
  index, so two concurrent purchases cannot both succeed.

## Data

- `post_promotions`: the purchase. `pending_payment → active → completed`, or
  `paused`, `canceled`, `refunded`. `paymentRef` only names the Peable invoice;
  **Peable stays the fiscal system of record**.
- `post_promotion_impressions`: the ledger, one row per viewer per UTC day. Its
  primary key is what makes a repeated report count once, so the billable number
  stays honest; it is also the frequency cap.

Deleting the post ends its promotion (`ON DELETE CASCADE`); erasing an account
deletes the buyer's promotions and the viewer's ledger rows
(`services/accountErasure`, `services/channelDeletion`).

## The pot

- `post_boost_pots`: one row per post, `fundedFair` and `spentFair` in minor units of FairCoin (1 FAIR =
  10^8). Delivery spends it; a CHECK keeps `spent <= funded`.
- `post_boost_contributions`: one person's payment. Created `pending_payment`; the pot grows only when a
  confirmed invoice moves it to `paid`, in one transaction (`confirmContribution`), so a repeated confirmation
  adds nothing. There is no refund state: a contribution is never refunded.
- Anyone may contribute to an eligible post (`boostIneligibility`: the post rules and the contributor's
  protected-age rule; not "own post", not "one open promotion").
- `GET /posts/:id/boost?currency=EUR` returns what is left in FAIR and in the viewer's currency;
  `POST /posts/:id/boost/contributions {amount, currency}` records an unpaid contribution. Both answer 404
  while the switch is off.
- Rates: `fairRates.ts` is the one place a FAIR rate enters. Until Peable's is wired no rate exists: the
  amount is shown in FAIR only and no contribution can start (`rates-unavailable`), so nothing is ever priced
  from a guessed number. The minimum is `MtnConfig.promotion.minimumContribution` (5 EUR), converted at the
  rate of the moment.

## What has to exist outside Mention

Not done, and not Mention's to decide alone:

1. a charge and refund capability for Mention in oxy's first-party registry
   (`actsForPeople`, oxy ADR 0066), which is a PR in the oxy repo plus the seed
   workflow;
2. approval of Mention's merchant and offer binding in Peable;
3. the prices of the tiers.

No checkout, charge or test payment is created by this code while the switch is off.

## What can never be boosted

By the owner's rule a post about politics, gambling and casinos, or animal sales is not eligible, and neither is
anything else against Oxy's ethical standards. Payment never widens a gate, so the refusal is Mention's, decided
in `services/monetization/promotion/contentExclusions.ts` and applied by `promotionIneligibility` (`category-excluded`).

- **Politics** comes from the Stage-A classifier's own `politics` topic.
- **Gambling/casinos and animal sales** are not topics the classifier emits, so they are matched on the hashtags
  and the words of the post (English, Spanish, French, German, Italian). The matchers are conservative: a wrongful
  refusal costs the buyer a clearer post, a wrongful acceptance costs the product its standards.
- A post whose classification is still `pending` is refused (`not-classified`) rather than guessed.
- A matcher is a first line, not the last: a post that slips through is reportable, and a report pauses its promotion.
- Extending a category means adding words or a classifier topic; a new category is a new `ExcludedCategory`.
