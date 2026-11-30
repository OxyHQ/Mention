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

/** The UTC calendar day of an instant, as the ledger stores it. */
export function utcDay(at: Date): string {
  return at.toISOString().slice(0, 10);
}

/**
 * Count one viewer's sight of a post for one UTC day and charge the pot for it, in ONE statement:
 * the ledger row and the spend stand or fall together, so a repeated report from the same viewer
 * on the same day (the primary key), a pot with less than one price left, a paused pot and the
 * author looking at their own post all count nothing and spend nothing.
 */
export async function recordBoostImpression(input: {
  postId: string;
  viewerOxyUserId: string;
  at: Date;
  priceFair: number;
}): Promise<boolean> {
  const rows = await getDb().execute<{ post_id: string }>(sql`
    with eligible as (
      select pot.post_id
      from post_boost_pots pot
      join posts p on p.id = pot.post_id
      where pot.post_id = ${input.postId}
        and not pot.delivery_paused
        and pot.funded_fair - pot.spent_fair >= ${input.priceFair}
        and p.oxy_user_id is distinct from ${input.viewerOxyUserId}
      for update of pot
    ),
    counted as (
      insert into post_boost_impressions (post_id, viewer_oxy_user_id, day)
      select post_id, ${input.viewerOxyUserId}, ${utcDay(input.at)}::date from eligible
      on conflict do nothing
      returning post_id
    )
    update post_boost_pots
    set spent_fair = spent_fair + ${input.priceFair}, updated_at = now()
    where post_id in (select post_id from counted)
    returning post_id
  `);
  return rows.length > 0;
}

/** A pot that can still pay for views, with what it has already delivered today. */
export interface DeliverablePot {
  postId: string;
  remainingFair: number;
  deliveredToday: number;
}

/** Pots with at least one price left and delivery on, the richest first. */
export async function listDeliverablePots(
  now: Date,
  priceFair: number,
  limit: number,
): Promise<DeliverablePot[]> {
  const rows = await getDb().execute<{ post_id: string; remaining: string; delivered: number }>(sql`
    select pot.post_id, (pot.funded_fair - pot.spent_fair) as remaining, t.n as delivered
    from post_boost_pots pot
    cross join lateral (
      select count(*)::int as n from post_boost_impressions i
      where i.post_id = pot.post_id and i.day = ${utcDay(now)}::date
    ) t
    where not pot.delivery_paused and pot.funded_fair - pot.spent_fair >= ${priceFair}
    order by remaining desc
    limit ${limit}
  `);
  return rows.map((row) => ({
    postId: row.post_id,
    remainingFair: Number(row.remaining),
    deliveredToday: row.delivered,
  }));
}

/** Stop a post's delivery while a report against it is looked at. Returns whether a pot was paused. */
export async function pauseDelivery(postId: string): Promise<boolean> {
  const rows = await getDb()
    .update(postBoostPots)
    .set({ deliveryPaused: true, updatedAt: new Date() })
    .where(and(eq(postBoostPots.postId, postId), eq(postBoostPots.deliveryPaused, false)))
    .returning({ postId: postBoostPots.postId });
  return rows.length > 0;
}

/** Give up unpaid contributions older than `before`. Returns how many. */
export async function expirePendingContributions(before: Date): Promise<number> {
  const rows = await getDb()
    .update(postBoostContributions)
    .set({ status: 'canceled', updatedAt: new Date() })
    .where(
      and(
        eq(postBoostContributions.status, 'pending_payment'),
        sql`${postBoostContributions.createdAt} < ${before.toISOString()}::timestamptz`,
      ),
    )
    .returning({ id: postBoostContributions.id });
  return rows.length;
}
