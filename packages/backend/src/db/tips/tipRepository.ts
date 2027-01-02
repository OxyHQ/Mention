import { and, count, desc, eq, inArray, sql } from 'drizzle-orm';
import { isUniqueViolation } from '@oxy.so/db';
import { getDb } from '../postgres';
import {
  creatorTipAccounts,
  tips,
  type TipAccountState,
  type TipNetwork,
  type TipStatus,
} from '../schema/tips';

export type CreatorTipAccountRow = typeof creatorTipAccounts.$inferSelect;
export type TipRow = typeof tips.$inferSelect;

export async function findCreatorTipAccount(
  oxyUserId: string,
): Promise<CreatorTipAccountRow | undefined> {
  const [row] = await getDb()
    .select()
    .from(creatorTipAccounts)
    .where(eq(creatorTipAccounts.oxyUserId, oxyUserId))
    .limit(1);
  return row;
}

export async function findCreatorTipAccountByPeableId(
  peableAccountId: string,
): Promise<CreatorTipAccountRow | undefined> {
  const [row] = await getDb()
    .select()
    .from(creatorTipAccounts)
    .where(eq(creatorTipAccounts.peableAccountId, peableAccountId))
    .limit(1);
  return row;
}

/**
 * The creators among `oxyUserIds` whose profile and posts show the Tip action: wallet confirmed and tips
 * switched on. One indexed read; the hydration path calls it once per page of authors.
 */
export async function findReceivingCreatorIds(oxyUserIds: readonly string[]): Promise<string[]> {
  if (oxyUserIds.length === 0) return [];
  const rows = await getDb()
    .select({ oxyUserId: creatorTipAccounts.oxyUserId })
    .from(creatorTipAccounts)
    .where(
      and(
        inArray(creatorTipAccounts.oxyUserId, [...oxyUserIds]),
        eq(creatorTipAccounts.state, 'active'),
        eq(creatorTipAccounts.enabled, true),
      ),
    );
  return rows.map((row) => row.oxyUserId);
}

/**
 * Opens the creator's row, or returns the one that is there: two concurrent first taps answer the same
 * account. The network and Peable account of an existing row are kept; only the first write decides them.
 */
export async function insertCreatorTipAccount(input: {
  oxyUserId: string;
  peableAccountId: string;
  network: TipNetwork;
}): Promise<CreatorTipAccountRow> {
  const [inserted] = await getDb()
    .insert(creatorTipAccounts)
    .values(input)
    .onConflictDoNothing({ target: creatorTipAccounts.oxyUserId })
    .returning();
  if (inserted) return inserted;
  const existing = await findCreatorTipAccount(input.oxyUserId);
  if (!existing) throw new Error('creator tip account vanished after a conflicting insert');
  return existing;
}

/** Writes what Peable's own read of the account says. `confirmedAt` is kept once set. */
export async function applyCreatorTipAccountState(
  oxyUserId: string,
  state: TipAccountState,
  confirmedAt: Date | null,
  syncedAt: Date,
): Promise<CreatorTipAccountRow | undefined> {
  const [row] = await getDb()
    .update(creatorTipAccounts)
    .set({
      state,
      confirmedAt: state === 'active' ? (confirmedAt ?? syncedAt) : null,
      syncedAt,
    })
    .where(eq(creatorTipAccounts.oxyUserId, oxyUserId))
    .returning();
  return row;
}

export async function setCreatorTipsEnabled(
  oxyUserId: string,
  enabled: boolean,
): Promise<CreatorTipAccountRow | undefined> {
  const [row] = await getDb()
    .update(creatorTipAccounts)
    .set({ enabled })
    .where(eq(creatorTipAccounts.oxyUserId, oxyUserId))
    .returning();
  return row;
}

export async function findTip(id: string): Promise<TipRow | undefined> {
  const [row] = await getDb().select().from(tips).where(eq(tips.id, id)).limit(1);
  return row;
}

export async function findTipByPeableSession(sessionId: string): Promise<TipRow | undefined> {
  const [row] = await getDb()
    .select()
    .from(tips)
    .where(eq(tips.peableSessionId, sessionId))
    .limit(1);
  return row;
}

export async function findTipByKey(
  tipperOxyUserId: string,
  idempotencyKey: string,
): Promise<TipRow | undefined> {
  const [row] = await getDb()
    .select()
    .from(tips)
    .where(and(eq(tips.tipperOxyUserId, tipperOxyUserId), eq(tips.idempotencyKey, idempotencyKey)))
    .limit(1);
  return row;
}

/** The tip for this tipper and key: the one already opened by an earlier try, or a new pending one. */
export async function insertTip(input: {
  tipperOxyUserId: string;
  creatorOxyUserId: string;
  postId: string | null;
  amountFairBaseUnits: number;
  network: TipNetwork;
  idempotencyKey: string;
}): Promise<{ tip: TipRow; created: boolean }> {
  try {
    const [row] = await getDb().insert(tips).values(input).returning();
    return { tip: row, created: true };
  } catch (error) {
    if (!isUniqueViolation(error)) throw error;
    const existing = await findTipByKey(input.tipperOxyUserId, input.idempotencyKey);
    if (!existing) throw error;
    return { tip: existing, created: false };
  }
}

/** Remembers the session the tip is paid in. Only a tip with no session yet takes one. */
export async function attachTipSession(
  id: string,
  peableSessionId: string,
): Promise<TipRow | undefined> {
  const [row] = await getDb()
    .update(tips)
    .set({ peableSessionId })
    .where(and(eq(tips.id, id), sql`${tips.peableSessionId} is null`))
    .returning();
  return row;
}

/**
 * Moves a pending tip to its outcome. Only a `pending` tip moves, so the first reader of the outcome gets the
 * row back and every later one gets `undefined`: exactly one caller performs the settlement's side effects.
 */
export async function closeTip(
  id: string,
  status: Exclude<TipStatus, 'pending'>,
  settledAt: Date,
  peablePaymentIntentId: string | null,
): Promise<TipRow | undefined> {
  const [row] = await getDb()
    .update(tips)
    .set({
      status,
      settledAt: status === 'settled' ? settledAt : null,
      peablePaymentIntentId,
    })
    .where(and(eq(tips.id, id), eq(tips.status, 'pending')))
    .returning();
  return row;
}

/** A creator's settled tips, newest first, and their count and total. */
export async function receivedTipsFor(
  creatorOxyUserId: string,
  limit: number,
): Promise<{ count: number; fairBaseUnits: number; recent: TipRow[] }> {
  const db = getDb();
  const settled = and(eq(tips.creatorOxyUserId, creatorOxyUserId), eq(tips.status, 'settled'));
  const [[totals], recent] = await Promise.all([
    db
      .select({
        count: count(),
        fairBaseUnits: sql<string>`coalesce(sum(${tips.amountFairBaseUnits}), 0)`,
      })
      .from(tips)
      .where(settled),
    db.select().from(tips).where(settled).orderBy(desc(tips.settledAt), desc(tips.id)).limit(limit),
  ]);
  return { count: totals.count, fairBaseUnits: Number(totals.fairBaseUnits), recent };
}

/** A creator's tips still waiting on Peable, for the creator's own refresh to settle. */
export async function pendingTipsFor(creatorOxyUserId: string, limit: number): Promise<TipRow[]> {
  return getDb()
    .select()
    .from(tips)
    .where(
      and(
        eq(tips.creatorOxyUserId, creatorOxyUserId),
        eq(tips.status, 'pending'),
        sql`${tips.peableSessionId} is not null`,
      ),
    )
    .orderBy(desc(tips.createdAt))
    .limit(limit);
}

/** The settled tips behind a page of notifications, by id. */
export async function findSettledTipsByIds(ids: readonly string[]): Promise<TipRow[]> {
  if (ids.length === 0) return [];
  return getDb()
    .select()
    .from(tips)
    .where(and(inArray(tips.id, [...ids]), eq(tips.status, 'settled')));
}
