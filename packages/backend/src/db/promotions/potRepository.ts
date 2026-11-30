/**
 * Reads and writes of a post's pot and the contributions paid into it.
 *
 * Money moves only here, and only in whole statements: a contribution becomes
 * `paid` and raises the pot in one transaction, and delivery spends with a
 * single clamped update, so neither a repeated confirmation nor two concurrent
 * spenders can create or lose money.
 */

import { and, eq, sql } from 'drizzle-orm';
import { getDb } from '../postgres';
import { postBoostContributions, postBoostPots } from '../schema/promotions';

export type BoostContributionRow = typeof postBoostContributions.$inferSelect;

/** What is left to spend on a post, in minor units of FairCoin. */
export interface PotBalance {
  fundedFair: number;
  spentFair: number;
  remainingFair: number;
}

export async function getPotBalance(postId: string): Promise<PotBalance | null> {
  const [row] = await getDb()
    .select({ fundedFair: postBoostPots.fundedFair, spentFair: postBoostPots.spentFair })
    .from(postBoostPots)
    .where(eq(postBoostPots.postId, postId))
    .limit(1);
  return row ? { ...row, remainingFair: row.fundedFair - row.spentFair } : null;
}

/** Start a contribution: unpaid, and the pot is untouched until payment confirms. */
export async function createPendingContribution(input: {
  postId: string;
  contributorOxyUserId: string;
  amountFair: number;
}): Promise<BoostContributionRow> {
  const [row] = await getDb().insert(postBoostContributions).values(input).returning();
  return row;
}

/**
 * Payment confirmed: `pending_payment` -> `paid` and the pot grows by the same amount, together.
 * `false` when the contribution was not pending, so a repeated confirmation adds nothing.
 */
export async function confirmContribution(input: {
  id: string;
  paymentRef: string;
}): Promise<boolean> {
  return getDb().transaction(async (tx) => {
    const [paid] = await tx
      .update(postBoostContributions)
      .set({ status: 'paid', paymentRef: input.paymentRef, updatedAt: new Date() })
      .where(
        and(
          eq(postBoostContributions.id, input.id),
          eq(postBoostContributions.status, 'pending_payment'),
        ),
      )
      .returning({
        postId: postBoostContributions.postId,
        amountFair: postBoostContributions.amountFair,
      });
    if (!paid) return false;
    await tx
      .insert(postBoostPots)
      .values({ postId: paid.postId, fundedFair: paid.amountFair })
      .onConflictDoUpdate({
        target: postBoostPots.postId,
        set: {
          fundedFair: sql`${postBoostPots.fundedFair} + ${paid.amountFair}`,
          updatedAt: new Date(),
        },
      });
    return true;
  });
}

/** Abandon an unpaid contribution. `false` if it is not the contributor's or is no longer pending. */
export async function cancelPendingContribution(input: {
  id: string;
  contributorOxyUserId: string;
}): Promise<boolean> {
  const rows = await getDb()
    .update(postBoostContributions)
    .set({ status: 'canceled', updatedAt: new Date() })
    .where(
      and(
        eq(postBoostContributions.id, input.id),
        eq(postBoostContributions.contributorOxyUserId, input.contributorOxyUserId),
        eq(postBoostContributions.status, 'pending_payment'),
      ),
    )
    .returning({ id: postBoostContributions.id });
  return rows.length > 0;
}

/** Spend up to `amountFair` from the pot; returns what was actually spent (never more than is left). */
export async function spendFromPot(postId: string, amountFair: number): Promise<number> {
  const rows = await getDb().execute<{ spent: string }>(sql`
    with prior as (
      select spent_fair from post_boost_pots where post_id = ${postId} for update
    )
    update post_boost_pots as pot
    set spent_fair = least(pot.funded_fair, pot.spent_fair + ${amountFair}), updated_at = now()
    from prior
    where pot.post_id = ${postId}
    returning pot.spent_fair - prior.spent_fair as spent
  `);
  return Number(rows[0]?.spent ?? 0);
}
