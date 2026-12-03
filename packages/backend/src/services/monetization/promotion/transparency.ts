import { and, eq, gt, isNotNull, isNull, max, notInArray, or, sql } from 'drizzle-orm';
import { getDb } from '../../../db/postgres';
import { postBoostAds } from '../../../db/schema/promotions';
import { getServiceOxyClient } from '../../../utils/oxyHelpers';
import { type decodeChronoCursor, encodeChronoCursor } from '../../../utils/chronoCursor';

const PAGE_SIZE = 25;

export const promotionParameters = {
  rankingWeight: 'paid_promotion',
  usesSensitiveData: false,
  personalTargeting: false,
} as const;

export async function resolvePayers(ids: string[]) {
  if (!ids.length)
    return new Map<
      string,
      {
        oxyUserId: string;
        handle: string;
        displayName?: string;
        avatar?: string;
      }
    >();
  const { found } = await getServiceOxyClient().users.lookupMany(ids);
  return new Map(
    found.flatMap((user) =>
      user.username
        ? [
            [
              user.id,
              {
                oxyUserId: user.id,
                handle: user.username,
                displayName: user.name?.displayName,
                avatar: user.avatar ?? undefined,
              },
            ] as const,
          ]
        : [],
    ),
  );
}

export async function listBoosters(
  postId: string,
  excluded: ReadonlySet<string>,
  cursor: ReturnType<typeof decodeChronoCursor>,
) {
  const latest = max(postBoostAds.startsAt);
  const rows = await getDb()
    .select({
      id: sql<string>`${postBoostAds.payerOxyUserId}`,
      contributedAt: latest,
    })
    .from(postBoostAds)
    .where(
      and(
        eq(postBoostAds.postId, postId),
        isNotNull(postBoostAds.payerOxyUserId),
        excluded.size ? notInArray(postBoostAds.payerOxyUserId, [...excluded]) : undefined,
      ),
    )
    .groupBy(postBoostAds.payerOxyUserId)
    .having(
      cursor
        ? sql`(${latest}, ${postBoostAds.payerOxyUserId}) <
      (${cursor.createdAt.toISOString()}::timestamptz, ${cursor.id})`
        : undefined,
    )
    .orderBy(sql`${latest} desc`, sql`${postBoostAds.payerOxyUserId} desc`)
    .limit(PAGE_SIZE + 1);
  const page = rows.slice(0, PAGE_SIZE);
  const payers = await resolvePayers(page.map((row) => row.id));
  const last = page.at(-1);
  return {
    boosters: page.flatMap(({ id, contributedAt }) => {
      const payer = payers.get(id);
      return payer && contributedAt ? [{ ...payer, contributedAt }] : [];
    }),
    boostersNextCursor:
      rows.length > PAGE_SIZE && last?.contributedAt
        ? encodeChronoCursor(last.contributedAt, last.id)
        : undefined,
  };
}

export async function listTransparencyBoosts(cursor?: string) {
  const rows = await getDb()
    .select()
    .from(postBoostAds)
    .where(
      and(
        cursor ? gt(postBoostAds.id, cursor) : undefined,
        or(isNull(postBoostAds.endedAt), sql`${postBoostAds.endedAt} > now() - interval '1 year'`),
      ),
    )
    .orderBy(postBoostAds.id)
    .limit(PAGE_SIZE + 1);
  const page = rows.slice(0, PAGE_SIZE);
  const payers = await resolvePayers(
    page.flatMap((ad) => (ad.payerOxyUserId ? [ad.payerOxyUserId] : [])),
  );
  return {
    boosts: page.map((ad) => ({
      adId: ad.id,
      postId: ad.postId,
      authorOxyUserId: ad.authorOxyUserId,
      payer: ad.payerOxyUserId ? (payers.get(ad.payerOxyUserId)?.handle ?? null) : null,
      amount: ad.amountMinor / 100,
      currency: ad.currency,
      status: ad.status === 'active' && ad.endsAt <= new Date() ? 'completed' : ad.status,
      political: ad.political,
      stopReason: ad.stopReason,
      startsAt: ad.startsAt,
      endsAt: ad.endedAt ?? ad.endsAt,
      parameters: { ...promotionParameters, summary: ad.parameters },
      impressions: ad.impressions,
      reach: ad.reach,
      impressionsByDay: ad.impressionsByDay,
      // One paid impression per viewer and post per UTC day.
      reachByDay: ad.impressionsByDay,
    })),
    nextCursor: rows.length > PAGE_SIZE ? page.at(-1)?.id : undefined,
  };
}
