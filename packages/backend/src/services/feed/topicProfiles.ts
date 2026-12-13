import { accountExpertise, subjectAuthority, reputationLift } from '../accounts/accountExpertise';
import type { ContentCandidate } from './ContentAffinityService';
import type { RankedProfile } from './OxyRankingClient';

export function profileEvidence(description: string, topic: string, type?: string): number {
  return subjectAuthority(accountExpertise(description, type), topic);
}

/** Only eligible recurring authors. Retain Oxy's order for equivalent evidence. */
export function rankTopicProfiles(
  profiles: RankedProfile[],
  authors: ContentCandidate[],
  topic: string,
  limit: number,
): RankedProfile[] {
  const eligible = new Map(authors.map((a) => [a.userId, a]));
  const scored = profiles.flatMap((profile, index) => {
    const author = eligible.get(profile.id);
    if (author === undefined) return [];
    const expertise = author.reasons.includes('profile')
      ? 0
      : profileEvidence(profile.description ?? '', topic);
    if (author.reasons.includes('related') && !author.reasons.includes('profile') && !expertise)
      return [];
    const score =
      author.weight +
      (expertise * 0.5 + reputationLift(profile.trustTier, profile.verified) + 0.25 / (1 + index)) *
        (author.qualityWeight ?? 1);
    return [{ profile, score }];
  });
  return scored
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((s) => s.profile);
}
