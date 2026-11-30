# Boost: paying to reach more people with a post

Anyone can put money behind a post so more people see it. It is not an ad system: there are no advertisers,
campaigns or reserved slots. A funded post travels through the ordinary ranked feed, reaches people who would
not otherwise see it, and carries a small "Boost" label.

The owner's rules for it:

- **A pot per post.** Money is added to the post, and delivery spends it. Whoever adds does not need the author's
  consent (more reach harms no one), and if the post is deleted nothing is refunded.
- **The button looks like the like button** and shows what is left in the pot, in the viewer's own currency
  (euros, dollars, FairCoin...).
- **The minimum is 5 EUR or its equivalent.** Oxy's base currency is FairCoin, so amounts are stored in FAIR.
- **Never boostable:** politics, gambling and casinos, animal sales, and anything else against Oxy's ethical
  standards (see "What can never be boosted").

In code and storage this is called **promotion** (`MtnConfig.promotion`, `services/monetization/promotion`) and the
tables are `post_boost_*`. "Boost" is what people read; it is not used as an identifier because `boost` still means
_repost_ in stored values and in the deprecated wire names until that rename completes.

**Status: built behind an off switch.** `MtnConfig.promotion.enabled` is `false`. Nothing can be paid and nothing
is delivered until the payment capability, the merchant, the rate and the price per impression exist (see "What has
to exist outside Mention").

## Who may receive a boost

`services/monetization/promotion/eligibility.ts` is one pure function (`boostIneligibility`); each rule is a reason
code a client maps to copy:

- `not-original`: not a repost, quote or reply (that would spend money on someone else's words);
- `not-public`, `not-published`;
- `content-restricted`: anything the feed itself keeps out of discovery (sensitive, NSFW, behind a content
  warning). Payment never widens a gate;
- `category-excluded`, `not-classified`: see below;
- `audience-closed`: the author keeps posts inside an audience (non-public profile);
- `buyer-protected`: the contributor is under the protected age profile (oxy ADR 0068), which never sees ranked
  feeds and so never pays for them either.

## Data

- `post_boost_pots`: one row per funded post. `fundedFair` and `spentFair` in minor units of FairCoin (1 FAIR =
  10^8). A CHECK keeps `spent <= funded`. `deliveryPaused` stops delivery while a report is looked at; the money
  stays.
- `post_boost_contributions`: one person's payment. Created `pending_payment`; the pot grows only when a confirmed
  invoice moves it to `paid`, in one transaction (`confirmContribution`), so a repeated confirmation adds nothing.
  There is no refund state: a contribution is never refunded. An unpaid one is cancelled after an hour.
  **Peable stays the fiscal system of record**; `paymentRef` only names the invoice.
- `post_boost_impressions`: the delivery ledger, one row per viewer per post per UTC day. Its primary key makes a
  repeated report count once, and it is also the frequency cap. Each row costs the pot one impression price, in the
  same statement (`recordBoostImpression`).

Deleting a post deletes its pot, contributions and ledger (`ON DELETE CASCADE`) without a refund; erasing an account
deletes what the person contributed and viewed (`services/accounts/accountErasure`, `channelDeletion`).

`post_promotions` and `post_promotion_impressions` (the earlier "tiers bought by the author" model) are no longer
read or written; they are dropped in a later release, after no running pod names them.

## How it is delivered

- **Source** (`mtn/feed/engine/sources/promotionSource.ts`): a funded, unpaused post enters the candidate pool of a
  ranked feed. It is a discovery source, so it passes the discovery gate and `capDiscoveryShare` like any post from
  someone the viewer does not follow, which also bounds how much of a page can be paid for.
- **Pace** (`pacing.ts`): a pot is meant to last `drainDays`, so a post may spend about a third of what the pot held
  when the UTC day began. Behind the day's linear schedule it is lifted in the ranking up to `maxMultiplier`; on pace
  it is not; well ahead it sits out until the day catches up.
- **Counting** (`impressions.ts`): the client already reports what it showed; a report for a post with money in its
  pot is written to the ledger and charges one price. The author's own views never count.
- **No price, no delivery.** The price per impression comes from the payment catalogue through
  `impressionPrice.ts`. Until it is wired nothing is counted, nothing is spent and the source returns nothing.

## The API

All of it answers 404 while the switch is off.

- `GET /posts/:id/boost?currency=EUR`: what is left in FAIR and in `currency` (`remaining` is `null` when there is
  no rate for that currency; the client then shows FAIR).
- `POST /posts/:id/boost/contributions {amount, currency}`: records an unpaid contribution. `currency` is what the
  person typed (`FAIR` or an ISO 4217 code). Refused below the minimum (`422`), without a rate (`503`) or for an
  ineligible post (`422` with reasons).
- `DELETE /posts/boost/contributions/:id`: abandon an unpaid contribution of yours.

A report against a boosted post pauses its delivery (`pauseBoostForReportedPost`).

## What has to exist outside Mention

Not done, and not Mention's to decide alone:

1. a charge capability for Mention in oxy's first-party registry (`actsForPeople`, oxy ADR 0066), which is a PR in
   the oxy repo plus the seed workflow, and a way to confirm an invoice back into `confirmContribution`;
2. approval of Mention's merchant and offer binding in Peable;
3. the FAIR rate source (`fairRates.ts`, `setFairRateSource`);
4. the price per impression (`impressionPrice.ts`, `setImpressionPriceSource`).

No checkout, charge or test payment is created by this code while the switch is off, and none may be made without the
owner's explicit OK to an exact amount.

## What can never be boosted

By the owner's rule a post about politics, gambling and casinos, or animal sales is not eligible, and neither is
anything else against Oxy's ethical standards. Payment never widens a gate, so the refusal is Mention's, decided in
`services/monetization/promotion/contentExclusions.ts` and applied by `boostIneligibility` (`category-excluded`).

- **Politics** comes from the Stage-A classifier's own `politics` topic.
- **Gambling/casinos and animal sales** are not topics the classifier emits, so they are matched on the hashtags and
  the words of the post (English, Spanish, French, German, Italian). The matchers are conservative: a wrongful
  refusal costs the buyer a clearer post, a wrongful acceptance costs the product its standards.
- A post whose classification is still `pending` is refused (`not-classified`) rather than guessed.
- A matcher is a first line, not the last: a post that slips through is reportable, and a report pauses delivery.
- Extending a category means adding words or a classifier topic; a new category is a new `ExcludedCategory`.
