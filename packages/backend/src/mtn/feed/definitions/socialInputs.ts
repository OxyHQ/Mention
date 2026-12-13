import type { FeedDefinition } from '../engine/types';

// Membership is determined by the resolved sources, including Following variants
// and the chronological definition served to a protected Home viewer.
const graphSources = new Set(['following', 'mutuals', 'friendsOfFriends', 'friendsEngaged']);

export function usesFriendEngagement(definition: FeedDefinition): boolean {
  return definition.sources.some((ref) => ref.enabled && ref.module === 'friendsEngaged');
}

/** Extra graph reads for a composed feed. A ranking hint may fail independently. */
export function socialInputs(definition: FeedDefinition | null) {
  const sources = definition?.sources.filter((ref) => ref.enabled) ?? [];
  const mutuals = sources.some((ref) => ref.module === 'mutuals');
  const socialProof =
    definition &&
    usesFriendEngagement(definition) &&
    definition.signals.some((ref) => ref.enabled && ref.module === 'socialProof');
  return {
    graphRequired: sources.length > 0 && sources.every((ref) => graphSources.has(ref.module)),
    mutualsRequired: mutuals,
    readMutuals: mutuals || Boolean(socialProof),
    readFriendsOfFriends: sources.some((ref) => ref.module === 'friendsOfFriends'),
  };
}
