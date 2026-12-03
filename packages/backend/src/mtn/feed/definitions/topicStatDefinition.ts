/**
 * A topic context stat's feed: the posts its configured source accounts
 * published, newest first.
 *
 * Nothing here ranks, reorders or labels posts. The accounts are resolved to Oxy
 * accounts by handle, an account that cannot be resolved contributes nothing, and
 * a platform Mention cannot read (X) is never fetched. The definition is `null`
 * — the feed does not exist — while the master switch or the topic's own
 * `enabled` is off, which keeps a disabled topic's feed unreachable by
 * descriptor as well as by the card.
 */

import type { User as OxyUser } from '@oxy.so/core';
import {
  getPublicProfileByHandle,
  profileHandleKey,
} from '../../../services/accounts/profileByHandle';
import { readableSourceAccounts, topicContext } from '../../../services/topicContext/topicContext';
import type { FeedDefinition } from '../engine/types';

export interface TopicStatDefinitionDeps {
  context: Pick<typeof topicContext, 'findStat'>;
  resolveProfile: (handle: string) => Promise<Pick<OxyUser, 'id'> | null>;
}

export function createTopicStatDefinitionLoader({
  context,
  resolveProfile,
}: TopicStatDefinitionDeps) {
  return async function loadTopicStatDefinition(
    topicId: string | undefined,
    statId: string | undefined,
  ): Promise<FeedDefinition | null> {
    const found = topicId && statId ? context.findStat(topicId, statId) : null;
    if (!found) return null;

    const profiles = await Promise.all(
      readableSourceAccounts(found.stat).map((account) => resolveProfile(account.handle)),
    );
    const authorIds = [
      ...new Set(profiles.flatMap((profile) => (profile?.id ? [profile.id] : []))),
    ];
    const { keywords } = found.stat;

    return {
      id: `topicstat|${topicId}|${statId}`,
      title: 'Topic context stat',
      mode: 'chronological',
      sources: [{ module: 'accounts', enabled: true, params: { authorIds } }],
      signals: [],
      filters: [
        { module: 'noBoosts', enabled: true },
        { module: 'safety', enabled: true },
        ...(keywords.length > 0
          ? [{ module: 'keywordAllowlist', enabled: true, params: { keywords } }]
          : []),
      ],
      execution: { threadGrouping: false, replyContext: false, hydrateMaxDepth: 0 },
    };
  };
}

export const loadTopicStatDefinition = createTopicStatDefinitionLoader({
  context: topicContext,
  resolveProfile: async (handle) => {
    const key = profileHandleKey(handle);
    return key ? getPublicProfileByHandle(key) : null;
  },
});
