/**
 * What post search does with the stored evidence: NOTHING IS REMOVED. On a plain
 * word search, which browses, the posts held as junk move below the others of
 * the same page. A search for somebody or something in particular is left in its
 * order: `from:` and `to:`, a quoted phrase, and a search with no words (a
 * handle or a pasted link answers nothing here at all).
 *
 * Untouched too: the reader's own posts, the authors and communities they follow,
 * the members of lists they subscribe to and the accounts whose bell they rang.
 * When any of that cannot be read, so is the whole page. It is read only when
 * something on the page would move.
 *
 * The caller takes `hasMore` and the cursor from the newest-first rows before
 * asking, so moving a post within its page changes neither.
 */

import { config } from '../../../config';
import { logger } from '../../../utils/logger';
import { getFollowingIds, type OxyClient } from '../../../utils/privacyHelpers';
import { listSubscriptionService } from '../../accounts/ListSubscriptionService';
import { mergeFederatedFollowIds } from '../../feed/viewerFollowGraph';
import { findActivitySubscribedAuthorIds } from '../../notifications/activitySubscriptionAuthors';
import { overrulingOf, storedRuleReason } from '../standing';
import { loadQualityEvidence } from './evidence';
import { recordSignalEffects, type SignalEffect } from './metrics';

export interface SearchedPost {
  id: string;
  user?: { id?: string };
  community?: { id?: string };
}

/** The words searched and the operators that name somebody. */
export interface SearchIntent {
  textQuery: string;
  from?: string;
  to?: string;
}

/** A search that browses, rather than one for somebody or something. */
export function isBrowsingSearch({ textQuery, from, to }: SearchIntent): boolean {
  return Boolean(textQuery) && !from && !to && !/["“”]/u.test(textQuery);
}

export async function orderSearchPage<T extends SearchedPost>(
  page: readonly T[],
  intent: SearchIntent,
  viewer: { id: string | undefined; oxyClient: OxyClient | undefined },
): Promise<readonly T[]> {
  const mode = config.quality.signals;
  if (mode === 'off' || page.length === 0 || !isBrowsingSearch(intent)) return page;
  const evidence = await loadQualityEvidence('search', {
    postIds: page.map((post) => post.id),
    authorIds: [],
  });
  if (!evidence) return page;

  const now = Date.now();
  const held = new Map<T, SignalEffect['source']>();
  for (const post of page) {
    const verdicts = evidence.verdicts.get(post.id) ?? [];
    const overruling = overrulingOf(post.id, verdicts, evidence.jury, now);
    if (overruling === 'cleared') continue;
    if (overruling) held.set(post, overruling);
    else if (storedRuleReason(verdicts, now)) held.set(post, 'stored_rules');
  }
  if (held.size > 0 && viewer.id) {
    if (!viewer.oxyClient) return page;
    try {
      const followed = await getFollowingIds(viewer.id, viewer.oxyClient);
      const [communities, listed, belled] = await Promise.all([
        mergeFederatedFollowIds(viewer.id, followed),
        listSubscriptionService.getSubscribedListMemberIds(viewer.id),
        findActivitySubscribedAuthorIds(viewer.id),
      ]);
      const chosen = new Set([viewer.id, ...followed, ...communities, ...listed, ...belled]);
      for (const post of held.keys()) {
        if (chosen.has(post.user?.id ?? '') || chosen.has(post.community?.id ?? '')) {
          held.delete(post);
        }
      }
    } catch (error) {
      logger.warn('[Quality] follows unreadable; search order left as it is', { error });
      return page;
    }
  }
  if (held.size === 0) return page;

  recordSignalEffects(
    'search',
    mode,
    [...held.values()].map((source) => ({ effect: 'weigh', source })),
  );
  if (mode !== 'enforce') return page;
  return [...page.filter((post) => !held.has(post)), ...held.keys()];
}
