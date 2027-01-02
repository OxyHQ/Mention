import type { HydratedPost } from '@mention/shared-types';
import { eq } from 'drizzle-orm';
import { getDb } from '../../../db/postgres';
import { mutes } from '../../../db/schema/engagement';
import { postBoostAds } from '../../../db/schema/promotions';
import { encodeChronoCursor, type ChronoAnchor } from '../../../utils/chronoCursor';
import { getBlockedUserIds, type OxyClient } from '../../../utils/privacyHelpers';
import { euroBalance } from './disclosure';
import { findPromotionReceipt, whyPromotion } from './impressions';
import { listBoosters, resolvePayers } from './transparency';
import { MtnConfig } from '@mention/shared-types';
import { loadPostRecord } from '../../../db/posts/postRepository';
import {
  getPotBalances,
  hasBoostBlockingReport,
  hasRemovableBoost,
  listWithdrawableContributions,
  readBoostDisclosures,
} from '../../../db/promotions/potRepository';
import { loadUserSettings } from '../../../db/userProfile/userSettingsRepository';
import { accountsWithClosedAudience } from '../../../db/userProfile/profileAudience';
import { roomMayBePromoted } from '../../rooms/roomLicense';
import { filmPostBarredFrom } from '../../watch/filmPermissions';
import { boostIneligibility } from './eligibility';

export {
  cancelPendingContribution as cancelContribution,
  recordBoostDecision,
  removeBoostByAuthor,
  pauseDelivery as pauseBoostForReportedPost,
} from '../../../db/promotions/potRepository';

export async function inspectBoost(postId: string, buyer: string, buyerIsProtected: boolean) {
  const post = await loadPostRecord(postId);
  if (!post) return null;
  const roomId = post.content?.room?.roomId;
  const [closed, reported, authorSettings, filmBarred, roomAllowed] = await Promise.all([
    accountsWithClosedAudience(post.oxyUserId ? [post.oxyUserId] : []),
    hasBoostBlockingReport(postId),
    post.oxyUserId && post.oxyUserId !== buyer ? loadUserSettings(post.oxyUserId) : undefined,
    filmPostBarredFrom('promotion', postId),
    roomId === undefined || roomMayBePromoted(roomId),
  ]);
  const reasons = boostIneligibility(post, {
    buyerIsProtected,
    authorAudienceClosed: closed.has(post.oxyUserId ?? ''),
  });
  // A film or a live room whose license allows no promotion says so first, whatever else is wrong
  // with the post.
  if (!roomAllowed) reasons.unshift('room-license');
  if (filmBarred) reasons.unshift('film-license');
  if (reported) reasons.push('reported');
  if (authorSettings?.privacy.allowBoostsFromOthers === false)
    reasons.push('others-boost-disabled');
  return { post, reasons };
}

export async function boostPotView(postId: string, buyer: string, buyerIsProtected: boolean) {
  const inspected = await inspectBoost(postId, buyer, buyerIsProtected);
  if (!inspected) return null;
  const { post, reasons } = inspected;
  const [balances, disclosures] = await Promise.all([
    getPotBalances([postId]),
    readBoostDisclosures([postId]),
  ]);
  const remaining = euroBalance(balances.get(postId) ?? 0);
  return {
    // Installed app builds hide Boost unless this is true. The current client ignores it.
    enabled: true,
    canRemove: post.oxyUserId === buyer && (await hasRemovableBoost(postId)),
    eligible: reasons.length === 0,
    ineligibleReasons: reasons,
    minimum: MtnConfig.promotion.minimumContribution,
    remaining,
    received: euroBalance(disclosures.get(postId)?.receivedMicros ?? 0),
    ...(remaining.amount > 0 ? { activeBoost: { remaining } } : {}),
  };
}

/**
 * Zero on the posts of a signed-in page that have received nothing; hydration put the amount on
 * the rest (`discloseBoosts`). It says nothing about who may boost what: `inspectBoost` answers
 * that when the sheet opens. Installed app builds draw the Boost button only on a post that
 * carries an amount, so a post that may never be boosted carries none.
 */
export function attachPromotionBalances(posts: HydratedPost[]): void {
  for (const post of posts) {
    if (!post.promotionBarred) post.promotionBalance ??= euroBalance(0);
  }
}

export async function listPayerWithdrawals(
  payer: string,
  cursor: ChronoAnchor | undefined,
  postId?: string,
) {
  const { items, hasMore } = await listWithdrawableContributions(postId, payer, cursor);
  const last = items.at(-1);
  return {
    withdrawableContributions: items,
    withdrawalsNextCursor:
      hasMore && last ? encodeChronoCursor(last.contributedAt, last.id) : undefined,
  };
}

export async function listVisibleBoosters(
  postId: string,
  viewer: string,
  client: OxyClient | undefined,
  cursor: ChronoAnchor | undefined,
) {
  const [blocked, muted] = await Promise.all([
    getBlockedUserIds(client, viewer),
    getDb().select({ id: mutes.mutedId }).from(mutes).where(eq(mutes.userId, viewer)),
  ]);
  return listBoosters(postId, new Set([...blocked, ...muted.map(({ id }) => id)]), cursor);
}

export async function getWhyPromotion(postId: string, viewer: string) {
  const [adId, settings] = await Promise.all([
    findPromotionReceipt(viewer, postId),
    loadUserSettings(viewer),
  ]);
  if (!adId || settings?.privacy.hideBoostedPosts) return null;
  const [ad] = await getDb().select().from(postBoostAds).where(eq(postBoostAds.id, adId));
  if (
    ad?.status !== 'active' ||
    ad.postId !== postId ||
    ad.endsAt <= new Date() ||
    !ad.payerOxyUserId
  ) {
    return null;
  }
  const inspected = await inspectBoost(postId, ad.payerOxyUserId, false);
  if (!inspected || inspected.reasons.length) return null;
  const payer = (await resolvePayers([ad.payerOxyUserId])).get(ad.payerOxyUserId);
  if (!payer) return null;
  return {
    ...whyPromotion,
    payer: { oxyUserId: payer.oxyUserId, handle: payer.handle, displayName: payer.displayName },
  };
}
