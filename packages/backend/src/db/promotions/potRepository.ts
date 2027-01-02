import { and, eq, inArray, or, sql } from 'drizzle-orm';
import { MtnConfig } from '@mention/shared-types';
import { loadPostRecord } from '../posts/postRepository';
import type { PostRecord } from '../posts/postRecord';
import { getDb } from '../postgres';
import { postBoostAds, postBoostContributions, postBoostDecisions } from '../schema/promotions';
import { posts } from '../schema/posts';
import { postRestrictions } from '../../services/monetization/promotion/eligibility';
import type {
  BoostPayment,
  BoostWithdrawal,
  BoostWithdrawalState,
} from '../../services/monetization/promotion/checkoutGateway';
import { isAheadOfSchedule } from '../../services/monetization/promotion/pacing';

export type BoostContributionRow = typeof postBoostContributions.$inferSelect;
export type BoostAd = typeof postBoostAds.$inferSelect;
export const BOOST_PARAMETERS =
  'Paid ranking weight for eligible ranked discovery posts. No personal targeting or sensitive data.';

const { impressionPriceMicros, deliveryDays } = MtnConfig.promotion;
const DAY_MS = 86_400_000;

export function utcDay(at: Date): string {
  return at.toISOString().slice(0, 10);
}

export function remainingMicros(amountMinor: number, impressions: number): number {
  return amountMinor * 10_000 - impressions * impressionPriceMicros;
}

// Used for purchase, ranking, impressions and lifecycle. Reports take effect even if
// the immediate pause write fails, and new contributions cannot bypass an old report.
const unreported = sql`not exists (
  select 1 from reports r where r.reported_type = 'post'
    and r.reported_id = ${posts.id} and r.status <> 'dismissed'
)`;

const notAnAuthor = (viewer: string) => sql`${posts.oxyUserId} <> ${viewer}
  and not exists (select 1 from post_authorships a where a.post_id = ${posts.id}
    and a.oxy_user_id = ${viewer} and a.status = 'accepted')`;

// A catalog film whose license does not allow promotion (`post_films.allows_promotion`: noncommercial,
// locked, or no written permission naming it) is never bought, ranked, delivered or kept funded. Nor is
// a post with a live room whose licence does not allow it or is not confirmed (`syra_room_licenses`).
const activePost = sql`${posts.visibility} = 'public'
  and ${posts.status} = 'published'
  and ${posts.classificationStatus} in ('baseline', 'classified')
  and not ('politics' = any(coalesce(${posts.classificationTopics}, '{}'::text[])))
  and not exists (select 1 from post_films pf where pf.post_id = ${posts.id} and not pf.allows_promotion)
  and (${posts.contentRoomId} is null or exists (select 1 from syra_room_licenses rl
    where rl.room_id = ${posts.contentRoomId} and rl.allows_promotion))
  and not exists (select 1 from user_settings us
    where us.oxy_user_id = ${posts.oxyUserId} and us.privacy_profile_visibility <> 'public')
  and ${unreported}`;

// SQL aliases below use `ad` where a write needs it and the table name for reads.
const payerPermitted = (payer: ReturnType<typeof sql>) => sql`(
  ${payer} = ${posts.oxyUserId} or not exists (select 1 from user_settings us
    where us.oxy_user_id = ${posts.oxyUserId} and not us.privacy_allow_boosts_from_others)
)`;

export async function hasBoostBlockingReport(postId: string): Promise<boolean> {
  const [row] = await getDb()
    .select({ unreported: sql<boolean>`(${unreported})` })
    .from(posts)
    .where(eq(posts.id, postId));
  return row?.unreported === false;
}

export async function getPotBalances(postIds: readonly string[]): Promise<Map<string, number>> {
  if (postIds.length === 0) return new Map();
  const rows = await getDb()
    .select({
      postId: postBoostAds.postId,
      remaining: sql<string>`sum(amount_minor::bigint * 10000 - impressions::bigint * ${impressionPriceMicros})`,
    })
    .from(postBoostAds)
    .innerJoin(posts, eq(posts.id, postBoostAds.postId))
    .where(
      and(
        inArray(postBoostAds.postId, [...postIds]),
        eq(postBoostAds.status, 'active'),
        sql`${postBoostAds.endsAt} > now() and ${postBoostAds.payerOxyUserId} is not null`,
        activePost,
        payerPermitted(sql`${postBoostAds.payerOxyUserId}`),
      ),
    )
    .groupBy(postBoostAds.postId);
  return new Map(rows.map(({ postId, remaining }) => [postId, Number(remaining)]));
}

/**
 * What the Boosts of each post say in public, in one statement: a feed page asks for all its posts.
 *
 * `receivedMicros` is everything the post has received, ended Boosts included. Money a payer took
 * back was not received: a withdrawal returns what was unspent when it was asked for. `funding` is
 * the Boost delivery draws from first, the earliest funded one, while one can deliver right now.
 */
export async function readBoostDisclosures(postIds: readonly string[]) {
  const disclosures = new Map<
    string,
    {
      receivedMicros: number;
      funding?: { id: string; authorOxyUserId: string; payerOxyUserId: string };
    }
  >();
  if (postIds.length === 0) return disclosures;
  const rows = await getDb()
    .select({
      id: postBoostAds.id,
      postId: postBoostAds.postId,
      authorOxyUserId: sql<string>`${postBoostAds.authorOxyUserId}`,
      payerOxyUserId: sql<string>`${postBoostAds.payerOxyUserId}`,
      receivedMicros: sql<string>`${postBoostAds.amountMinor}::bigint * 10000
        - coalesce(${postBoostAds.withdrawalAmountMicros}, 0)`,
      fundedPostId: posts.id,
    })
    .from(postBoostAds)
    // The join holds only for a Boost that can deliver, so its post is null on every other one.
    .leftJoin(
      posts,
      and(
        eq(posts.id, postBoostAds.postId),
        eq(postBoostAds.status, 'active'),
        sql`${postBoostAds.endsAt} > now()`,
        sql`${postBoostAds.payerOxyUserId} is not null and ${postBoostAds.authorOxyUserId} = ${posts.oxyUserId}`,
        sql`${postBoostAds.amountMinor}::bigint * 10000
          - ${postBoostAds.impressions}::bigint * ${impressionPriceMicros} >= ${impressionPriceMicros}`,
        activePost,
        payerPermitted(sql`${postBoostAds.payerOxyUserId}`),
      ),
    )
    .where(inArray(postBoostAds.postId, [...postIds]))
    .orderBy(postBoostAds.postId, postBoostAds.startsAt, postBoostAds.id);
  for (const { postId, receivedMicros, fundedPostId, ...ad } of rows) {
    const disclosure = disclosures.get(postId) ?? { receivedMicros: 0 };
    disclosure.receivedMicros += Number(receivedMicros);
    if (fundedPostId) disclosure.funding ??= ad;
    disclosures.set(postId, disclosure);
  }
  return disclosures;
}

export async function createPendingContribution(input: {
  postId: string;
  contributorOxyUserId: string;
  authorOxyUserId: string;
  amountMinor: number;
  checkoutKey: string;
  termsVersion: string;
}): Promise<BoostContributionRow | null> {
  return getDb().transaction(async (tx) => {
    // The post row serializes reservations, so repeat submissions cannot open
    // a second provider session for this payer/post while a checkout is pending.
    const [post] = await tx
      .select({ id: posts.id })
      .from(posts)
      .where(eq(posts.id, input.postId))
      .for('update');
    if (!post) return null;
    const sameRequest = eq(postBoostContributions.checkoutKey, input.checkoutKey);
    const [existing] = await tx
      .select()
      .from(postBoostContributions)
      .where(
        and(
          eq(postBoostContributions.postId, input.postId),
          eq(postBoostContributions.contributorOxyUserId, input.contributorOxyUserId),
          sql`${postBoostContributions.checkoutKey} is not null`,
          or(sameRequest, eq(postBoostContributions.status, 'pending_payment')),
        ),
      )
      .orderBy(sql`case when ${sameRequest} then 0 else 1 end`, postBoostContributions.createdAt)
      .limit(1);
    if (existing) return existing;
    const [row] = await tx
      .insert(postBoostContributions)
      .values({
        ...input,
        currency: 'EUR',
        political: false,
        consentAt: new Date(),
        immediateStartAcknowledged: true,
      })
      .returning();
    return row;
  });
}

export async function findBoostCheckout(payer: string, key: string) {
  const [record] = await getDb()
    .select()
    .from(postBoostContributions)
    .where(
      and(
        eq(postBoostContributions.contributorOxyUserId, payer),
        eq(postBoostContributions.checkoutKey, key),
      ),
    )
    .limit(1);
  return record;
}

/** Webhook keys come from a verified Peable reference, never from a payer request. */
export async function findBoostCheckoutForEvent(key: string) {
  const rows = await getDb()
    .select()
    .from(postBoostContributions)
    .where(eq(postBoostContributions.checkoutKey, key))
    .limit(2);
  return rows.length === 1 ? rows[0] : undefined;
}

export async function advanceBoostCheckout(
  order: BoostContributionRow,
  context: NonNullable<BoostContributionRow['checkoutContext']>,
  status: 'pending_payment' | 'canceled' = 'pending_payment',
) {
  const [updated] = await getDb()
    .update(postBoostContributions)
    .set({ checkoutContext: context, status })
    .where(
      and(
        eq(postBoostContributions.id, order.id),
        eq(postBoostContributions.status, 'pending_payment'),
        sql`${postBoostContributions.checkoutContext} is not distinct from
        ${order.checkoutContext === null ? null : JSON.stringify(order.checkoutContext)}::jsonb`,
      ),
    )
    .returning();
  return updated;
}

/** Apply only a result obtained from the authenticated payment gateway. */
export async function applyPayment(id: string, payment: BoostPayment): Promise<boolean> {
  return getDb().transaction(async (tx) => {
    const [contribution] = await tx
      .select()
      .from(postBoostContributions)
      .where(eq(postBoostContributions.id, id))
      .for('update');
    if (
      contribution?.status !== 'pending_payment' ||
      contribution.political !== false ||
      contribution.immediateStartAcknowledged !== true ||
      contribution.contributorOxyUserId !== payment.accountId ||
      contribution.postId !== payment.postId ||
      contribution.currency !== payment.currency ||
      contribution.amountMinor !== Math.round(payment.amount * 100) ||
      payment.amount !== contribution.amountMinor / 100 ||
      (contribution.operationKey ?? contribution.checkoutKey) !== payment.operationKey
    )
      return false;

    const now = new Date();
    const paidAt = payment.state === 'fulfilled' ? new Date(payment.paidAt) : null;
    const withdrawalDeadline =
      payment.state === 'fulfilled' ? new Date(payment.withdrawalDeadline) : null;
    if (
      payment.state === 'fulfilled' &&
      (!paidAt ||
        !withdrawalDeadline ||
        !Number.isFinite(paidAt.getTime()) ||
        withdrawalDeadline.getTime() !== paidAt.getTime() + 14 * DAY_MS)
    )
      return false;
    await tx
      .update(postBoostContributions)
      .set({
        operationKey: payment.operationKey,
        updatedAt: now,
        ...(payment.state === 'fulfilled' ? { status: 'paid', paymentRef: payment.intentId } : {}),
        ...(payment.state === 'closed' ? { status: 'canceled' } : {}),
      })
      .where(eq(postBoostContributions.id, id));
    if (payment.state !== 'fulfilled') return true;

    await tx
      .select({ id: posts.id })
      .from(posts)
      .where(eq(posts.id, contribution.postId))
      .for('update');
    const post = await loadPostRecord(contribution.postId, tx);
    const reasons = post ? postRestrictions(post) : ['post-unavailable'];
    const [permitted] = await tx
      .select({ id: posts.id })
      .from(posts)
      .where(
        and(
          eq(posts.id, contribution.postId),
          activePost,
          payerPermitted(sql`${contribution.contributorOxyUserId}`),
        ),
      );
    const eligible =
      Boolean(permitted && post?.oxyUserId === contribution.authorOxyUserId) &&
      reasons.length === 0;
    await tx.insert(postBoostAds).values({
      id,
      postId: contribution.postId,
      authorOxyUserId: contribution.authorOxyUserId,
      payerOxyUserId: contribution.contributorOxyUserId,
      amountMinor: contribution.amountMinor,
      currency: contribution.currency,
      political: false,
      parameters: BOOST_PARAMETERS,
      status: eligible ? 'active' : 'paused',
      startsAt: now,
      endsAt: new Date(now.getTime() + deliveryDays * DAY_MS),
      endedAt: eligible ? null : now,
      stopReason: eligible ? null : (reasons[0] ?? 'post-ineligible'),
      withdrawalDeadline,
    });
    return true;
  });
}

/** Abandon only an unpaid contribution whose provider checkout never opened. */
export async function cancelPendingContribution(id: string, contributorOxyUserId: string) {
  const rows = await getDb()
    .update(postBoostContributions)
    .set({ status: 'canceled', updatedAt: new Date() })
    .where(
      and(
        eq(postBoostContributions.id, id),
        eq(postBoostContributions.contributorOxyUserId, contributorOxyUserId),
        eq(postBoostContributions.status, 'pending_payment'),
        sql`${postBoostContributions.checkoutKey} is null`,
      ),
    )
    .returning({ id: postBoostContributions.id });
  return rows.length > 0;
}

export async function expirePendingContributions(before: Date): Promise<number> {
  const rows = await getDb()
    .update(postBoostContributions)
    .set({ status: 'canceled', updatedAt: new Date() })
    .where(
      and(
        eq(postBoostContributions.status, 'pending_payment'),
        sql`${postBoostContributions.checkoutKey} is null`,
        sql`${postBoostContributions.createdAt} < ${before.toISOString()}::timestamptz`,
      ),
    )
    .returning({ id: postBoostContributions.id });
  return rows.length;
}

export interface DeliverableBoost {
  id: string;
  postId: string;
  authorOxyUserId: string;
  payerOxyUserId: string;
  remainingMicros: number;
  deliveredToday: number;
}

/** One funded top-up per eligible post, earliest first, for this already discovered pool. */
export async function listDeliverablePots(
  candidates: readonly PostRecord[],
  viewer: string,
  now: Date,
): Promise<DeliverableBoost[]> {
  const ids = candidates.filter((post) => post.oxyUserId !== viewer).map((post) => post.id);
  if (!ids.length) return [];
  const day = utcDay(now);
  return getDb()
    .selectDistinctOn([postBoostAds.postId], {
      id: postBoostAds.id,
      postId: postBoostAds.postId,
      authorOxyUserId: sql<string>`${postBoostAds.authorOxyUserId}`,
      payerOxyUserId: sql<string>`${postBoostAds.payerOxyUserId}`,
      remainingMicros: sql<number>`(${postBoostAds.amountMinor} * 10000 - ${postBoostAds.impressions} * ${impressionPriceMicros})`,
      deliveredToday: sql<number>`coalesce((${postBoostAds.impressionsByDay} ->> ${day})::int, 0)`,
    })
    .from(postBoostAds)
    .innerJoin(posts, eq(posts.id, postBoostAds.postId))
    .where(
      and(
        inArray(postBoostAds.postId, ids),
        eq(postBoostAds.status, 'active'),
        sql`${postBoostAds.endsAt} > ${now.toISOString()}::timestamptz`,
        sql`${postBoostAds.payerOxyUserId} is not null and ${postBoostAds.authorOxyUserId} = ${posts.oxyUserId}`,
        notAnAuthor(viewer),
        sql`${postBoostAds.amountMinor} * 10000 - ${postBoostAds.impressions} * ${impressionPriceMicros} >= ${impressionPriceMicros}`,
        activePost,
        payerPermitted(sql`${postBoostAds.payerOxyUserId}`),
        sql`not exists (select 1 from post_boost_impressions i
        where i.post_id = ${posts.id} and i.viewer_oxy_user_id = ${viewer} and i.day = ${day}::date)`,
      ),
    )
    .orderBy(postBoostAds.postId, postBoostAds.startsAt, postBoostAds.id);
}

/** Deduplication, spend, and durable day/total counts stand or fall in one transaction. */
export async function recordBoostImpression(input: {
  adId: string;
  postId: string;
  viewer: string;
  now: Date;
}): Promise<boolean> {
  const day = utcDay(input.now);
  return getDb().transaction(async (tx) => {
    const [eligible] = await tx.execute<{
      amount_minor: number;
      impressions: number;
      delivered_today: number;
    }>(sql`
      select ad.amount_minor, ad.impressions,
        coalesce((ad.impressions_by_day ->> ${day})::int, 0) as delivered_today
      from post_boost_ads ad join posts on posts.id = ad.post_id
      where ad.id = ${input.adId} and ad.post_id = ${input.postId}
        and ad.status = 'active' and ad.ends_at > now()
        and ad.payer_oxy_user_id is not null and ad.author_oxy_user_id = posts.oxy_user_id
        and ${notAnAuthor(input.viewer)}
        and ad.amount_minor * 10000 - ad.impressions * ${impressionPriceMicros} >= ${impressionPriceMicros}
        and ${activePost} and ${payerPermitted(sql`ad.payer_oxy_user_id`)}
      for update of ad
    `);
    if (
      !eligible ||
      isAheadOfSchedule(
        {
          remainingMicros: remainingMicros(eligible.amount_minor, eligible.impressions),
          spentTodayMicros: eligible.delivered_today * impressionPriceMicros,
        },
        input.now,
        MtnConfig.promotion,
      )
    )
      return false;
    const post = await loadPostRecord(input.postId, tx);
    if (!post || postRestrictions(post).length) return false;
    const rows = await tx.execute<{ ad_id: string }>(sql`
      with prior as (
        select exists(select 1 from post_boost_impressions
          where post_id = ${input.postId} and viewer_oxy_user_id = ${input.viewer}
            and ad_id = ${input.adId}) as seen
      ), counted as (
        insert into post_boost_impressions (post_id, viewer_oxy_user_id, day, ad_id)
        values (${input.postId}, ${input.viewer}, ${day}::date, ${input.adId})
        on conflict do nothing returning ad_id
      )
      update post_boost_ads as ad set
        impressions = ad.impressions + 1,
        reach = ad.reach + (case when prior.seen then 0 else 1 end),
        impressions_by_day = jsonb_set(ad.impressions_by_day, array[${day}::text],
          to_jsonb(coalesce((ad.impressions_by_day->>${day})::int, 0) + 1)),
        status = case when ad.amount_minor * 10000 - (ad.impressions + 1) * ${impressionPriceMicros}
          < ${impressionPriceMicros} then 'completed' else ad.status end,
        ended_at = case when ad.amount_minor * 10000 - (ad.impressions + 1) * ${impressionPriceMicros}
          < ${impressionPriceMicros} then now() else ad.ended_at end
      from counted, prior where ad.id = counted.ad_id returning counted.ad_id
    `);
    return rows.length > 0;
  });
}

export async function pauseDelivery(postId: string): Promise<void> {
  await getDb()
    .update(postBoostAds)
    .set({ status: 'paused', stopReason: 'reported', endedAt: new Date() })
    .where(and(eq(postBoostAds.postId, postId), eq(postBoostAds.status, 'active')));
}

export async function settleBoostAds(): Promise<void> {
  await getDb().execute(sql`
    update post_boost_ads ad set
      status = case when ad.ends_at <= now() then 'completed' else 'paused' end,
      ended_at = least(now(), ad.ends_at),
      stop_reason = case when ad.ends_at <= now() then 'delivery-period-ended' else 'post-ineligible' end
    where ad.status = 'active' and (ad.ends_at <= now() or ad.payer_oxy_user_id is null or not exists (
      select 1 from posts where posts.id = ad.post_id and posts.oxy_user_id = ad.author_oxy_user_id
        and ${activePost} and ${payerPermitted(sql`ad.payer_oxy_user_id`)}
    ))
  `);
  await getDb().execute(sql`
    with expired as (
      delete from post_boost_ads where ended_at <= now() - interval '1 year'
        and coalesce(withdrawal_state, '') not in ('pending', 'manual_review') returning id
    )
    delete from post_boost_contributions where id in (select id from expired)
  `);
  await getDb().execute(sql`
    delete from post_boost_decisions where created_at <= now() - interval '1 year'
  `);
  await getDb().execute(sql`
    delete from post_boost_impressions i using (
      select post_id, viewer_oxy_user_id, day from post_boost_impressions
      where day < (now() at time zone 'UTC')::date - 30 limit 1000
    ) old where (i.post_id, i.viewer_oxy_user_id, i.day) =
      (old.post_id, old.viewer_oxy_user_id, old.day)
  `);
}

export async function recordBoostDecision(
  postId: string,
  requesterOxyUserId: string,
  reasons: string[],
) {
  const [decision] = await getDb()
    .insert(postBoostDecisions)
    .values({ postId, requesterOxyUserId, reasons })
    .returning({ id: postBoostDecisions.id });
  return decision.id;
}

/** Serializes removal with confirmation, and with an impression on any affected top-up. */
export async function removeBoostByAuthor(postId: string, authorId: string): Promise<boolean> {
  return getDb().transaction(async (tx) => {
    const [post] = await tx
      .select({ id: posts.id })
      .from(posts)
      .where(and(eq(posts.id, postId), eq(posts.oxyUserId, authorId)))
      .for('update');
    if (!post) return false;
    await tx
      .update(postBoostAds)
      .set({
        status: 'removed_by_author',
        stopReason: 'removed_by_author',
        endedAt: new Date(),
      })
      .where(
        and(
          eq(postBoostAds.postId, postId),
          inArray(postBoostAds.status, ['active', 'paused']),
          sql`${postBoostAds.endsAt} > now()`,
        ),
      );
    return true;
  });
}

function withdrawableFor(payer: string) {
  return and(
    eq(postBoostAds.payerOxyUserId, payer),
    sql`${postBoostAds.withdrawalDeadline} > now() and ${postBoostAds.withdrawalId} is null`,
    sql`${postBoostAds.amountMinor} * 10000 - ${postBoostAds.impressions} * ${impressionPriceMicros} >= ${impressionPriceMicros}`,
  );
}

export async function listWithdrawableContributions(
  postId: string | undefined,
  payer: string,
  cursor: { createdAt: Date; id: string } | undefined,
) {
  const size = 25;
  const rows = await getDb()
    .select({
      id: postBoostAds.id,
      postId: postBoostAds.postId,
      amountMinor: postBoostAds.amountMinor,
      contributedAt: postBoostAds.startsAt,
    })
    .from(postBoostAds)
    .where(
      and(
        postId ? eq(postBoostAds.postId, postId) : undefined,
        withdrawableFor(payer),
        cursor
          ? sql`(${postBoostAds.startsAt}, ${postBoostAds.id}) <
      (${cursor.createdAt.toISOString()}::timestamptz, ${cursor.id})`
          : undefined,
      ),
    )
    .orderBy(sql`${postBoostAds.startsAt} desc`, sql`${postBoostAds.id} desc`)
    .limit(size + 1);
  const items = rows.slice(0, size).map(({ amountMinor, ...row }) => ({
    ...row,
    amount: amountMinor / 100,
    currency: 'EUR' as const,
  }));
  return { items, hasMore: rows.length > size };
}

/** Freeze the balance exactly once before we call billing. Retries reuse the frozen request. */
export async function reserveWithdrawal(
  id: string,
  payer: string,
  withdrawalId: string,
): Promise<BoostWithdrawal | null> {
  return getDb().transaction(async (tx) => {
    const [row] = await tx
      .select({
        ad: postBoostAds,
        operationKey: postBoostContributions.operationKey,
      })
      .from(postBoostAds)
      .innerJoin(postBoostContributions, eq(postBoostAds.id, postBoostContributions.id))
      .where(and(eq(postBoostAds.id, id), eq(postBoostAds.payerOxyUserId, payer)))
      .for('update', { of: postBoostAds });
    if (!row?.operationKey) return null;
    const { ad, operationKey } = row;
    if (ad.withdrawalId && ad.withdrawalAmountMicros !== null && ad.withdrawalRequestedAt) {
      return {
        operationKey,
        withdrawalId: ad.withdrawalId,
        undeliveredAmountMicros: ad.withdrawalAmountMicros,
        requestedAt: ad.withdrawalRequestedAt.toISOString(),
      };
    }
    const now = new Date();
    const remaining = remainingMicros(ad.amountMinor, ad.impressions);
    if (
      !ad.withdrawalDeadline ||
      ad.withdrawalDeadline <= now ||
      remaining < impressionPriceMicros
    ) {
      return null;
    }
    await tx
      .update(postBoostAds)
      .set({
        status: 'withdrawn',
        stopReason: 'withdrawn',
        endedAt: ad.endedAt ?? now,
        withdrawalRequestedAt: now,
        withdrawalState: 'requested',
        withdrawalAmountMicros: remaining,
        withdrawalId,
      })
      .where(eq(postBoostAds.id, id));
    return {
      operationKey,
      withdrawalId,
      undeliveredAmountMicros: remaining,
      requestedAt: now.toISOString(),
    };
  });
}

export async function saveWithdrawalState(id: string, state: BoostWithdrawalState) {
  await getDb()
    .update(postBoostAds)
    .set({ withdrawalState: state })
    .where(
      and(
        eq(postBoostAds.id, id),
        inArray(
          postBoostAds.withdrawalState,
          state === 'refunded'
            ? ['requested', 'pending', 'manual_review']
            : state === 'manual_review'
              ? ['requested', 'pending']
              : ['requested'],
        ),
      ),
    );
}

function withdrawalRequests() {
  return getDb()
    .select({
      id: postBoostAds.id,
      payer: postBoostAds.payerOxyUserId,
      operationKey: postBoostContributions.operationKey,
      withdrawalId: postBoostAds.withdrawalId,
      undeliveredAmountMicros: postBoostAds.withdrawalAmountMicros,
      requestedAt: postBoostAds.withdrawalRequestedAt,
    })
    .from(postBoostAds)
    .innerJoin(postBoostContributions, eq(postBoostAds.id, postBoostContributions.id));
}

export function listBoostWithdrawalDispatches() {
  return withdrawalRequests()
    .where(eq(postBoostAds.withdrawalState, 'requested'))
    .orderBy(postBoostContributions.updatedAt, postBoostAds.id)
    .limit(25);
}

export async function findBoostWithdrawalForEvent(withdrawalId: string) {
  const [request] = await withdrawalRequests()
    .where(
      and(
        eq(postBoostAds.withdrawalId, withdrawalId),
        inArray(postBoostAds.withdrawalState, ['requested', 'pending', 'manual_review']),
      ),
    )
    .limit(1);
  return request;
}

export async function noteWithdrawalDispatch(id: string) {
  await getDb()
    .update(postBoostContributions)
    .set({ updatedAt: new Date() })
    .where(and(eq(postBoostContributions.id, id), eq(postBoostContributions.status, 'paid')));
}

export async function hasRemovableBoost(postId: string) {
  const [row] = await getDb()
    .select({ id: postBoostAds.id })
    .from(postBoostAds)
    .where(
      and(
        eq(postBoostAds.postId, postId),
        inArray(postBoostAds.status, ['active', 'paused']),
        sql`${postBoostAds.endsAt} > now()`,
      ),
    )
    .limit(1);
  return Boolean(row);
}
