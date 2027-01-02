import { and, count, desc, eq, inArray, sql } from 'drizzle-orm';
import { isUniqueViolation } from '@oxy.so/db';
import { getDb } from '../postgres';
import { tips, type TipNetwork, type TipStatus } from '../schema/tips';
import { userSettings } from '../schema/userProfile';

export type TipRow = typeof tips.$inferSelect;

/**
 * The accounts among `oxyUserIds` that switched tips off. Everyone else accepts them: the default, for native
 * accounts that never opened Settings → Tips included. One indexed read; the hydration path calls it once per
 * page of authors.
 */
export async function findTipDecliningIds(oxyUserIds: readonly string[]): Promise<string[]> {
  if (oxyUserIds.length === 0) return [];
  const rows = await getDb()
    .select({ oxyUserId: userSettings.oxyUserId })
    .from(userSettings)
    .where(
      and(inArray(userSettings.oxyUserId, [...oxyUserIds]), eq(userSettings.tipsAccept, false)),
    );
  return rows.map((row) => row.oxyUserId);
}

/** Whether `oxyUserId` takes tips: on unless they switched them off. */
export async function acceptsTips(oxyUserId: string): Promise<boolean> {
  return (await findTipDecliningIds([oxyUserId])).length === 0;
}

/** The creator's own switch. Creates the settings row when they never had one, with every other setting at its default. */
export async function setAcceptsTips(oxyUserId: string, accept: boolean): Promise<void> {
  await getDb()
    .insert(userSettings)
    .values({ oxyUserId, tipsAccept: accept })
    .onConflictDoUpdate({ target: userSettings.oxyUserId, set: { tipsAccept: accept } });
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

/** Remembers the Peable account the tip's session names. Only a tip with none yet takes one. */
export async function attachTipAccount(
  id: string,
  peableAccountId: string,
): Promise<TipRow | undefined> {
  const [row] = await getDb()
    .update(tips)
    .set({ peableAccountId })
    .where(and(eq(tips.id, id), sql`${tips.peableAccountId} is null`))
    .returning();
  return row;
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
