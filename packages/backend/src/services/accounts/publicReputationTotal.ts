import { getServiceOxyClient } from '../../utils/oxyHelpers';
import { logger } from '../../utils/logger';
import { mget } from './userSummaryCache';

/** Longer than this and the profile answers without the figure rather than waiting for it. */
const READ_DEADLINE_MS = 1500;

/**
 * The handle Oxy's profile read is keyed by: the cached identity's when a feed
 * already resolved this account (ten minutes), otherwise one Oxy user read (the
 * SDK keeps it five). Oxy serves no profile by id.
 */
async function usernameOf(oxyUserId: string): Promise<string | undefined> {
  const cached = (await mget([oxyUserId])).get(oxyUserId)?.user.username;
  if (cached) return cached;
  return (await getServiceOxyClient().users.get(oxyUserId)).username;
}

async function readTotal(oxyUserId: string): Promise<number | undefined> {
  const username = await usernameOf(oxyUserId);
  if (!username) return undefined;
  // The profile read carries Oxy's public `reputationTotal`, the figure
  // `GET /reputation/:userId/balance` serves anyone but the subject, under
  // Mention's service identity (that balance route takes only a person's
  // session or no credential, and no credential shares one per-IP budget).
  const profile = await getServiceOxyClient().users.byUsername(username);
  return profile.reputationTotal;
}

/**
 * The account's public reputation total, Oxy's own number: Mention computes
 * nothing. Carried on the same response as the post counts so the profile's
 * stats arrive together.
 *
 * `undefined` for "nothing to show": no reputation yet (zero is not a figure),
 * and also a failed or slow read. FAIL-OPEN, since the stat is descriptive and
 * must never turn a profile into an error. Only the total is read; the account's
 * tier (which doubles as the sanction marker) is never passed on.
 */
export async function loadPublicReputationTotal(oxyUserId: string): Promise<number | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const deadline = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), READ_DEADLINE_MS);
    });
    const total = await Promise.race([readTotal(oxyUserId), deadline]);
    return typeof total === 'number' && Number.isFinite(total) && total > 0 ? total : undefined;
  } catch (error) {
    logger.warn('[ProfileDesign] Reputation total unavailable', { oxyUserId, error });
    return undefined;
  } finally {
    if (timer) clearTimeout(timer);
  }
}
