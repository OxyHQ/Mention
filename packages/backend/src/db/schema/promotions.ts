/**
 * Paid distribution of a post (the "Boost" a person buys for their own post).
 *
 * A promotion is a purchase of `purchasedImpressions` views, spent over a window,
 * delivered through the ordinary ranked feed (see `docs/boost.md`). Nothing here
 * is a billing record: Peable stays the fiscal system of record and `paymentRef`
 * only names the invoice, so a refund or an audit starts from Peable's side.
 *
 * Named `promotion` in code because "boost" still means "repost" in stored
 * values and old wire names until that rename completes; the word people see is
 * a client concern.
 */
import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  check,
  date,
  index,
  integer,
  pgTable,
  primaryKey,
  text,
  uniqueIndex,
} from 'drizzle-orm/pg-core';
import { createdAt, generatedId, timestamptz } from '@oxy.so/db';
import { posts } from './posts';

/** Where a promotion is in its life. The CHECK below is the union of these. */
export const PROMOTION_STATUSES = [
  'pending_payment',
  'active',
  'paused',
  'completed',
  'canceled',
  'refunded',
] as const;
export type PromotionStatus = (typeof PROMOTION_STATUSES)[number];

/** The statuses in which a post already holds a promotion, so it cannot buy a second. */
export const OPEN_PROMOTION_STATUSES = ['pending_payment', 'active', 'paused'] as const;

export const postPromotions = pgTable(
  'post_promotions',
  {
    id: generatedId(),
    /** The promoted post. Deleting the post ends its promotion (the app settles a refund first). */
    postId: text()
      .notNull()
      .references(() => posts.id, { onDelete: 'cascade' }),
    /** Whoever bought it; always the post's author (checked at purchase). */
    authorOxyUserId: text().notNull(),
    /** The tier bought, a key of `MtnConfig.promotion.tiers`. Prices come from the payment catalogue. */
    tier: text().notNull(),
    purchasedImpressions: integer().notNull(),
    /** Rolled up from the impression ledger by the lifecycle job; the ledger is the truth. */
    deliveredImpressions: integer().notNull().default(0),
    status: text({ enum: PROMOTION_STATUSES }).notNull().default('pending_payment'),
    /** Set when payment confirms. */
    startsAt: timestamptz(),
    endsAt: timestamptz(),
    /** Peable's reference for the paid invoice. Set when payment confirms. */
    paymentRef: text(),
    createdAt: createdAt(),
    updatedAt: timestamptz().notNull().defaultNow(),
  },
  (t) => [
    // One open promotion per post: a second purchase must wait for the first to end.
    uniqueIndex('post_promotions_one_open_per_post_key')
      .on(t.postId)
      .where(sql`${t.status} in ('pending_payment', 'active', 'paused')`),
    // The lifecycle job: what is active and when does it end.
    index('post_promotions_status_ends_idx').on(t.status, t.endsAt),
    index('post_promotions_author_idx').on(t.authorOxyUserId, t.createdAt),
    check(
      'post_promotions_status_check',
      sql`${t.status} in ('pending_payment', 'active', 'paused', 'completed', 'canceled', 'refunded')`,
    ),
    check('post_promotions_purchased_check', sql`${t.purchasedImpressions} > 0`),
    check('post_promotions_delivered_check', sql`${t.deliveredImpressions} >= 0`),
    check('post_promotions_window_check', sql`${t.endsAt} is null or ${t.endsAt} > ${t.startsAt}`),
    // A promotion that is running has a window and a payment behind it.
    check(
      'post_promotions_active_paid_check',
      sql`${t.status} <> 'active' or (${t.startsAt} is not null and ${t.endsAt} is not null and ${t.paymentRef} is not null)`,
    ),
  ],
);

/**
 * One row per viewer, per promotion, per UTC day on which the post was seen. It
 * is both the billing ledger (the unique key is what makes a repeated report
 * count once) and the frequency cap (a viewer already counted today is not
 * shown it again).
 */
export const postPromotionImpressions = pgTable(
  'post_promotion_impressions',
  {
    promotionId: text()
      .notNull()
      .references(() => postPromotions.id, { onDelete: 'cascade' }),
    viewerOxyUserId: text().notNull(),
    day: date({ mode: 'string' }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({
      name: 'post_promotion_impressions_pk',
      columns: [t.promotionId, t.viewerOxyUserId, t.day],
    }),
    // "What has this viewer already been shown": the feed's exclusion lookup.
    index('post_promotion_impressions_viewer_idx').on(t.viewerOxyUserId, t.day),
  ],
);

/**
 * The pot of a post: the money people have put behind its reach (docs/boost.md).
 *
 * Amounts are minor units of FairCoin (1 FAIR = 10^8), Oxy's base currency; what a
 * person reads in euros or dollars is a conversion made when it is shown, never
 * stored. Delivery spends the pot (`spentFair`); the balance is `fundedFair -
 * spentFair`. Anyone may add to any eligible post, the author's consent is not
 * needed, and deleting the post ends the pot without a refund (owner's rule), so the
 * pot cascades with its post and Peable keeps the fiscal record of what was paid.
 */
export const postBoostPots = pgTable(
  'post_boost_pots',
  {
    postId: text()
      .primaryKey()
      .references(() => posts.id, { onDelete: 'cascade' }),
    /** Paid in so far. Only a confirmed payment raises it. */
    fundedFair: bigint({ mode: 'number' }).notNull().default(0),
    /** Spent by delivery so far. */
    spentFair: bigint({ mode: 'number' }).notNull().default(0),
    /** A report against the post stops its delivery while it is looked at; the money stays in the pot. */
    deliveryPaused: boolean().notNull().default(false),
    createdAt: createdAt(),
    updatedAt: timestamptz().notNull().defaultNow(),
  },
  (t) => [
    check('post_boost_pots_funded_check', sql`${t.fundedFair} >= 0`),
    // Delivery never spends what was not paid in.
    check(
      'post_boost_pots_spent_check',
      sql`${t.spentFair} >= 0 and ${t.spentFair} <= ${t.fundedFair}`,
    ),
  ],
);

/** Where a contribution is: unpaid, paid into the pot, or abandoned before payment. */
export const BOOST_CONTRIBUTION_STATUSES = ['pending_payment', 'paid', 'canceled'] as const;
export type BoostContributionStatus = (typeof BOOST_CONTRIBUTION_STATUSES)[number];

/**
 * One person's payment into a post's pot. Created `pending_payment` and moved to
 * `paid` only when the payment integration confirms an invoice; there is no
 * refund state because a contribution is never refunded.
 */
export const postBoostContributions = pgTable(
  'post_boost_contributions',
  {
    id: generatedId(),
    postId: text()
      .notNull()
      .references(() => posts.id, { onDelete: 'cascade' }),
    contributorOxyUserId: text().notNull(),
    amountFair: bigint({ mode: 'number' }).notNull(),
    status: text({ enum: BOOST_CONTRIBUTION_STATUSES }).notNull().default('pending_payment'),
    /** Peable's reference for the paid invoice. Set when payment confirms. */
    paymentRef: text(),
    createdAt: createdAt(),
    updatedAt: timestamptz().notNull().defaultNow(),
  },
  (t) => [
    index('post_boost_contributions_post_idx').on(t.postId, t.createdAt),
    index('post_boost_contributions_contributor_idx').on(t.contributorOxyUserId, t.createdAt),
    // A payment confirms one contribution, once.
    uniqueIndex('post_boost_contributions_payment_ref_key')
      .on(t.paymentRef)
      .where(sql`${t.paymentRef} is not null`),
    check(
      'post_boost_contributions_status_check',
      sql`${t.status} in ('pending_payment', 'paid', 'canceled')`,
    ),
    check('post_boost_contributions_amount_check', sql`${t.amountFair} > 0`),
    check(
      'post_boost_contributions_paid_check',
      sql`${t.status} <> 'paid' or ${t.paymentRef} is not null`,
    ),
  ],
);

/**
 * One row per viewer, per post, per UTC day on which the post was seen while its pot had money.
 * It is the delivery ledger (the primary key makes a repeated report count once, so what the pot
 * pays for stays honest) and the frequency cap (a viewer already counted today is not shown the
 * post again). Each row cost the pot one impression price (`spentFair`).
 */
export const postBoostImpressions = pgTable(
  'post_boost_impressions',
  {
    postId: text()
      .notNull()
      .references(() => posts.id, { onDelete: 'cascade' }),
    viewerOxyUserId: text().notNull(),
    day: date({ mode: 'string' }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({
      name: 'post_boost_impressions_pk',
      columns: [t.postId, t.viewerOxyUserId, t.day],
    }),
    // "What has this viewer already been shown": the feed's exclusion lookup.
    index('post_boost_impressions_viewer_idx').on(t.viewerOxyUserId, t.day),
    // How much a post has delivered today: the pacing read.
    index('post_boost_impressions_post_day_idx').on(t.postId, t.day),
  ],
);
