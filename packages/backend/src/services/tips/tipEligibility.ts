/**
 * Who shows a Tip action: native accounts that take tips and have a Peable wallet.
 *
 * Two facts, each cheap and neither a Peable call:
 *
 * - `tips_accept` (Settings → Tips), on for everyone until they switch it off. On the feed's hot path it rides the
 *   `user_settings` read the hydration already makes for author privacy (`loadGraphPrivacy`), so it costs no query
 *   of its own; any other caller asks one indexed query per page of authors, nothing for authors answered in the
 *   last {@link TIP_ELIGIBILITY_TTL_MS}, and a failed read answers "no Tip action" for that page and is not
 *   remembered, so no feed waits on, or breaks for, this;
 * - whether the account has a wallet (`tipWallet.ts`), read only where one account is asked about (a profile, or
 *   a post's menu when it opens), never per post.
 *
 * The answer is a hint: the tip route re-checks both before anything is charged, and Peable refuses an order for
 * an account with no wallet, so a creator who switched tips off still refuses a tip whatever a client or this
 * cache says. Federated accounts have no Oxy wallet and are never shown a Tip action.
 */
import type { PostUser } from '@mention/shared-types';
import { findTipDecliningIds } from '../../db/tips/tipRepository';
import { LocalTtlCache } from '../../utils/localTtlCache';
import { logger } from '../../utils/logger';
import { walletStateOf } from './tipWallet';

/** Long enough to absorb a scroll, short enough that turning tips on or off shows on the next few pages. */
export const TIP_ELIGIBILITY_TTL_MS = 30_000;

const newCache = () =>
  new LocalTtlCache<boolean>({ ttlMs: TIP_ELIGIBILITY_TTL_MS, maxEntries: 20_000 });
/** `true`: takes tips. */
let acceptance = newCache();

/** Forgets what this task knows about one creator: their own settings change shows at once on this task. */
export function invalidateTipEligibility(oxyUserId: string): void {
  acceptance.delete(oxyUserId);
}

export function resetTipEligibility(): void {
  acceptance = newCache();
}

/** Which of `ids` take tips (have not switched them off). Unknown ids are asked in one query. */
export async function tipAcceptingIds(ids: readonly string[]): Promise<Set<string>> {
  const accepting = new Set<string>();
  const unknown: string[] = [];
  for (const id of new Set(ids)) {
    const known = acceptance.get(id);
    if (known === undefined) unknown.push(id);
    else if (known) accepting.add(id);
  }
  if (unknown.length === 0) return accepting;
  try {
    const declining = new Set(await findTipDecliningIds(unknown));
    for (const id of unknown) {
      const yes = !declining.has(id);
      acceptance.set(id, yes);
      if (yes) accepting.add(id);
    }
  } catch (error) {
    logger.warn('[Tips] Tip eligibility could not be read; showing no Tip action for this page', {
      reason: error instanceof Error ? error.message : 'unknown',
    });
  }
  return accepting;
}

/**
 * Whether one account shows the Tip action: takes tips and has a wallet. What a profile and a post's menu ask.
 * Federated accounts are the caller's to rule out (`isFederated` is on the profile and the post's author).
 */
export async function showsTipAction(oxyUserId: string): Promise<boolean> {
  if ((await tipAcceptingIds([oxyUserId])).size === 0) return false;
  return (await walletStateOf(oxyUserId)) === 'ready';
}

/**
 * The resolved authors of a page with `tipsEnabled` stamped on the ones that take tips. Returns new objects for
 * those only: a summary is shared with the identity cache and is never written to. It says the author takes tips
 * and is a native account; whether they have a wallet yet is asked when a menu or a profile opens.
 */
export async function stampTipEligibility(
  users: Map<string, PostUser>,
  /**
   * What the hydration's own `user_settings` read already answered: who it covered and who among them switched tips
   * off. With it, the hint costs NO query: the feed's hot path reads settings once, and a tip hint that asked again
   * would be a second read of the same table per page. Accounts it did not cover (a mention, a replier) are not
   * post authors, their menu is never opened, and they get no hint.
   */
  answered?: { known: ReadonlySet<string>; declining: ReadonlySet<string> },
): Promise<Map<string, PostUser>> {
  // An account Oxy could not resolve, or a remote one, has no Peable wallet here.
  const candidates = [...users.values()]
    .filter((user) => user.username && !user.isFederated)
    .map((user) => user.id);
  if (candidates.length === 0) return users;
  const accepting = answered
    ? new Set(candidates.filter((id) => answered.known.has(id) && !answered.declining.has(id)))
    : await tipAcceptingIds(candidates);
  if (accepting.size === 0) return users;
  const stamped = new Map(users);
  for (const [id, user] of users) {
    if (accepting.has(user.id)) stamped.set(id, { ...user, tipsEnabled: true });
  }
  return stamped;
}
