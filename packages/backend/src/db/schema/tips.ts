/**
 * Creator tips in FairCoin (docs/tips.md).
 *
 * A tip is paid by the tipper's wallet straight into the Peable wallet of the creator's own Oxy
 * account. Neither Oxy nor Peable ever holds or converts the coins, and Mention takes no fee, so
 * nothing here is a balance: these tables hold the creator's opt-in and a record of each tip so the
 * two people can see it settled. Peable keeps the payment record.
 */
import { sql } from 'drizzle-orm';
import { bigint, boolean, check, index, pgTable, text, uniqueIndex } from 'drizzle-orm/pg-core';
import { createdAt, generatedId, inList, timestamptz, updatedAt } from '@oxy.so/db';
import { posts } from './posts';

/** The FairCoin network a tip is paid on: Peable's `testnet` in test mode, `mainnet` in live mode. */
export const TIP_NETWORKS = ['testnet', 'mainnet'] as const;
export type TipNetwork = (typeof TIP_NETWORKS)[number];

/** Whether the creator has confirmed, on Peable's page, that tips reach their own Peable wallet. */
export const TIP_ACCOUNT_STATES = ['pending', 'active'] as const;
export type TipAccountState = (typeof TIP_ACCOUNT_STATES)[number];

/**
 * A creator's opt-in: their Peable connected account (`ca_…`, opened by Mention as the platform, naming
 * the creator's OWN Oxy account as the receiver) and whether they want to receive tips now.
 *
 * `state` mirrors Peable's `faircoin.status` and is only ever written from a read of the account, never
 * from an event payload. `enabled` is the creator's own switch: a creator who turns tips off keeps the
 * confirmed wallet link, and turning them back on needs no second confirmation.
 */
export const creatorTipAccounts = pgTable(
  'creator_tip_accounts',
  {
    id: generatedId(),
    /** The creator's Oxy account, which is also the account whose Peable wallet receives. One row each. */
    oxyUserId: text().notNull(),
    /** Peable's connected account (`ca_…`). Also the tip checkout's `connected_account`. */
    peableAccountId: text().notNull(),
    network: text({ enum: TIP_NETWORKS }).notNull(),
    state: text({ enum: TIP_ACCOUNT_STATES }).notNull().default('pending'),
    enabled: boolean().notNull().default(true),
    /** When the creator confirmed their wallet link on Peable's page. */
    confirmedAt: timestamptz(),
    /** When Mention last read the account from Peable. */
    syncedAt: timestamptz(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('creator_tip_accounts_oxy_user_key').on(t.oxyUserId),
    // Peable's webhook names the account, never the creator.
    uniqueIndex('creator_tip_accounts_peable_account_key').on(t.peableAccountId),
    check(
      'creator_tip_accounts_network_check',
      sql`${t.network} in (${sql.raw(inList(TIP_NETWORKS))})`,
    ),
    check(
      'creator_tip_accounts_state_check',
      sql`${t.state} in (${sql.raw(inList(TIP_ACCOUNT_STATES))})`,
    ),
    // A creator is never `active` without the moment they confirmed.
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
