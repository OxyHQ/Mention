import { getServiceOxyClient } from '../../utils/oxyHelpers';
import { logger } from '../../utils/logger';

/** Longer than this and the profile answers without the figure rather than waiting for it. */
const READ_DEADLINE_MS = 1500;

/**
 * The account's public reputation total: the figure Oxy serves anyone who is not
 * the subject (`GET /reputation/:userId/balance`, cached by the SDK for two
 * minutes and dropped when an award lands). Mention computes nothing; the stat
 * is Oxy's number, carried on the same response as the post counts so the
 * profile's stats arrive together.
 *
 * `undefined` for "nothing to show": no reputation yet (zero is not a figure),
 * and also a failed or slow read. FAIL-OPEN, since the stat is descriptive and
 * must never turn a profile into an error. Only `total` is read; the balance's
 * tier is never passed on (it doubles as the sanction marker).
 */
export async function loadPublicReputationTotal(oxyUserId: string): Promise<number | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const deadline = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), READ_DEADLINE_MS);
    });
    const balance = await Promise.race([
      getServiceOxyClient().reputation.balance(oxyUserId),
      deadline,
    ]);
    return balance && Number.isFinite(balance.total) && balance.total > 0
      ? balance.total
      : undefined;
  } catch (error) {
    logger.warn('[ProfileDesign] Reputation total unavailable', { oxyUserId, error });
    return undefined;
  } finally {
    if (timer) clearTimeout(timer);
  }
}
