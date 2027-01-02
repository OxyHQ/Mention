/**
 * Creator tips in FairCoin (docs/tips.md).
 *
 * A tip is paid by the tipper's wallet straight into the Peable wallet of the creator's own Oxy
 * account. Neither Oxy nor Peable ever holds or converts the coins, and Mention takes no fee, so
 * nothing here is a balance: the table holds a record of each tip so the two people can see it
 * settled. Peable keeps the payment record.
 */
import { sql } from 'drizzle-orm';
import { bigint, boolean, check, index, pgTable, text, uniqueIndex } from 'drizzle-orm/pg-core';
import { createdAt, generatedId, inList, timestamptz, updatedAt } from '@oxy.so/db';
import { posts } from './posts';

/** The FairCoin network a tip is paid on: Peable's `testnet` in test mode, `mainnet` in live mode. */
export const TIP_NETWORKS = ['testnet', 'mainnet'] as const;
export type TipNetwork = (typeof TIP_NETWORKS)[number];

/**
 * Legacy, no longer read or written. A creator used to link their own Peable wallet (a connected account and
 * its confirmation) before anyone could tip them; a tip now resolves the creator's wallet from their Oxy user
 * id (docs/tips.md), so nothing here is needed: the creator's one setting is `user_settings.tips_accept`
 * (their `enabled = false` rows were copied into it by 0248) and a tip records the Peable account it paid
 * (`tips.peable_account_id`, backfilled from here by 0248). The table is dropped in the release after the one
 * that stopped reading it: a running image of the previous release still selects from it.
 */
export const TIP_ACCOUNT_STATES = ['pending', 'active'] as const;
export const creatorTipAccounts = pgTable(
  'creator_tip_accounts',
  {
    id: generatedId(),
    oxyUserId: text().notNull(),
    peableAccountId: text().notNull(),
    network: text({ enum: TIP_NETWORKS }).notNull(),
    state: text({ enum: TIP_ACCOUNT_STATES }).notNull().default('pending'),
    enabled: boolean().notNull().default(true),
    confirmedAt: timestamptz(),
    syncedAt: timestamptz(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('creator_tip_accounts_oxy_user_key').on(t.oxyUserId),
    uniqueIndex('creator_tip_accounts_peable_account_key').on(t.peableAccountId),
    check(
      'creator_tip_accounts_network_check',
      sql`${t.network} in (${sql.raw(inList(TIP_NETWORKS))})`,
    ),
    check(
      'creator_tip_accounts_state_check',
      sql`${t.state} in (${sql.raw(inList(TIP_ACCOUNT_STATES))})`,
    ),
    check(
      'creator_tip_accounts_confirmed_check',
      sql`${t.state} <> 'active' or ${t.confirmedAt} is not null`,
    ),
  ],
);

/** Where a tip is: `pending` until Peable settles its checkout, then one of the terminal states. */
export const TIP_STATUSES = ['pending', 'settled', 'failed', 'expired'] as const;
export type TipStatus = (typeof TIP_STATUSES)[number];

/**
 * One tip. `amountFairBaseUnits` is in FAIR base units (1 FAIR = 10^8), what Peable's `FAIR` currency
 * counts in; nothing is converted.
 *
 * The row is created before the checkout opens, keyed by the tipper's idempotency key, and settled
 * idempotently from Peable's own record of the session (`settleTip`). `postId` is the post the tip was
 * sent from, when it was: deleting the post keeps the tip (the money moved) and clears the pointer.
 */
export const tips = pgTable(
  'tips',
  {
    id: generatedId(),
    tipperOxyUserId: text().notNull(),
    creatorOxyUserId: text().notNull(),
    postId: text().references(() => posts.id, { onDelete: 'set null' }),
    amountFairBaseUnits: bigint({ mode: 'number' }).notNull(),
    network: text({ enum: TIP_NETWORKS }).notNull(),
    status: text({ enum: TIP_STATUSES }).notNull().default('pending'),
    /** The tipper's key for this attempt: a retried request finds this row instead of opening a second checkout. */
    idempotencyKey: text().notNull(),
    /** The creator's Peable connected account (`ca_…`) the tip's session names. Null only before it is opened. */
    peableAccountId: text(),
    /** Peable's Checkout Session (`cs_…`). Null only in the instant before it is created. */
    peableSessionId: text(),
    /** Peable's payment (`pi_…`), known once the tipper's wallet has broadcast. */
    peablePaymentIntentId: text(),
    settledAt: timestamptz(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('tips_tipper_idempotency_key').on(t.tipperOxyUserId, t.idempotencyKey),
    uniqueIndex('tips_peable_session_key')
      .on(t.peableSessionId)
      .where(sql`${t.peableSessionId} is not null`),
    // The creator's received-tips summary and list: newest settled first.
    index('tips_creator_idx').on(t.creatorOxyUserId, t.createdAt.desc()),
    index('tips_tipper_idx').on(t.tipperOxyUserId, t.createdAt.desc()),
    index('tips_post_idx').on(t.postId).where(sql`${t.postId} is not null`),
    check('tips_status_check', sql`${t.status} in (${sql.raw(inList(TIP_STATUSES))})`),
    check('tips_network_check', sql`${t.network} in (${sql.raw(inList(TIP_NETWORKS))})`),
    check('tips_amount_check', sql`${t.amountFairBaseUnits} > 0`),
    // A person does not tip themselves: the route refuses it and the table says so too.
    check('tips_not_self_check', sql`${t.tipperOxyUserId} <> ${t.creatorOxyUserId}`),
    // A settled tip carries the moment it settled and the session that paid it.
    check(
      'tips_settled_check',
      sql`${t.status} <> 'settled' or (${t.settledAt} is not null and ${t.peableSessionId} is not null)`,
    ),
  ],
);
