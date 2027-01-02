/**
 * Who shows a Tip action: creators with a confirmed Peable wallet and tips switched on.
 *
 * Read on the feed's hot path (every hydrated author), so it costs one indexed query per page of authors and
 * nothing for authors answered in the last {@link TIP_ELIGIBILITY_TTL_MS}. The answer is a hint: the tip
 * route re-checks the account before anything is charged, so a creator who switched tips off still refuses a
 * tip whatever a client or this cache says. A failed read answers "no Tip action" for that page and is not
 * remembered, so the feed never waits on, or breaks for, this.
 */
import type { PostUser } from '@mention/shared-types';
import { findReceivingCreatorIds } from '../../db/tips/tipRepository';
import { LocalTtlCache } from '../../utils/localTtlCache';
import { logger } from '../../utils/logger';

/** Long enough to absorb a scroll, short enough that turning tips on or off shows on the next few pages. */
export const TIP_ELIGIBILITY_TTL_MS = 30_000;

const newCache = () =>
  new LocalTtlCache<boolean>({ ttlMs: TIP_ELIGIBILITY_TTL_MS, maxEntries: 20_000 });
let eligibility = newCache();

/** Forgets what this task knows about one creator: their own settings change shows at once on this task. */
export function invalidateTipEligibility(oxyUserId: string): void {
  eligibility.delete(oxyUserId);
}

export function resetTipEligibility(): void {
  eligibility = newCache();
}

/** Which of `ids` receive tips. Unknown ids are asked in one query. */
export async function receivingCreatorIds(ids: readonly string[]): Promise<Set<string>> {
  const receiving = new Set<string>();
  const unknown: string[] = [];
  for (const id of new Set(ids)) {
    const known = eligibility.get(id);
    if (known === undefined) unknown.push(id);
    else if (known) receiving.add(id);
  }
  if (unknown.length === 0) return receiving;
  try {
    const found = new Set(await findReceivingCreatorIds(unknown));
    for (const id of unknown) {
      const yes = found.has(id);
      eligibility.set(id, yes);
      if (yes) receiving.add(id);
    }
  } catch (error) {
    logger.warn('[Tips] Tip eligibility could not be read; showing no Tip action for this page', {
      reason: error instanceof Error ? error.message : 'unknown',
    });
  }
  return receiving;
}

/**
 * The resolved authors of a page with `tipsEnabled` stamped on the ones that receive tips. Returns new objects
 * for those only: a summary is shared with the identity cache and is never written to.
 */
export async function stampTipEligibility(
  users: Map<string, PostUser>,
): Promise<Map<string, PostUser>> {
  // An account Oxy could not resolve, or a remote one, has no Peable wallet link here.
  const candidates = [...users.values()]
    .filter((user) => user.username && !user.isFederated)
    .map((user) => user.id);
  if (candidates.length === 0) return users;
  const receiving = await receivingCreatorIds(candidates);
  if (receiving.size === 0) return users;
  const stamped = new Map(users);
  for (const [id, user] of users) {
    if (receiving.has(user.id)) stamped.set(id, { ...user, tipsEnabled: true });
  }
  return stamped;
}
