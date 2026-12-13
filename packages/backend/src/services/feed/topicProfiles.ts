import { ruleBasedTopicClassifier } from '../moderation/contentClassification/TopicClassifier';
import { SUBTOPICS } from '../moderation/contentClassification/topicHierarchy';
import type { ContentCandidate } from './ContentAffinityService';
import type { RankedProfile } from './OxyRankingClient';

// These are public, self-described signals, never verified titles or identity labels.
// A role is useful for some subjects but says nothing about unrelated ones.
const roles = [
  [
    'research',
    /\b(?:scientist|astrophysicist|astronomer|physicist|biologist|chemist|neuroscientist|mathematician|climatologist|científic[oa]|astrónom[oa]|biólog[oa]|astrofísic[oa])s?\b/iu,
  ],
  ['academic', /\b(?:professor|profesora?|researcher|investigadora?|lecturer|postdoc|phd)\b/iu],
  [
    'journalist',
    /\b(?:journalist|reporter|correspondent|columnist|news editor|periodista|reporter[oa]|corresponsal|columnista)\b/iu,
  ],
  [
    'press',
    /\b(?:newspaper|newsroom|news agency|breaking news|news outlet|newsmagazine|periódico|diario digital|agencia de noticias)\b/iu,
  ],
  [
    'technologist',
    /\b(?:software engineer|programmer|developer|computer scientist|roboticist|programadora?|desarrolladora?|ingenier[oa] de software)\b/iu,
  ],
  [
    'executive',
    /\b(?:ceo|cto|co-?founder|founder|fundadora?|cofundadora?|directora? ejecutiv[oa])\b/iu,
  ],
  [
    'athlete',
    /\b(?:athlete|olympian|footballer|nba player|tennis player|futbolista|atleta|deportista|tenista)\b/iu,
  ],
  [
    'broadcast',
    /\b(?:showrunner|television presenter|tv host|television producer|presentadora? de televisión)\b/iu,
  ],
] as const;
type Role = (typeof roles)[number][0];
const relevant: Partial<Record<string, readonly Role[]>> = {
  science: ['research', 'academic'],
  education: ['academic'],
  news: ['press', 'journalist'],
  journalism: ['journalist', 'press'],
  tech: ['technologist', 'executive'],
  dev: ['technologist'],
  sports: ['athlete'],
  tv: ['broadcast'],
};

/** Compute only for shortlisted accounts. No profile text is stored or sent elsewhere. */
export function profileEvidence(description: string, topic: string): number {
  const text = description
    .slice(0, 1000)
    .replace(/<[^>]*>|https?:\/\/\S+/giu, ' ')
    .normalize('NFC');
  if (!text.trim()) return 0;
  const parent = SUBTOPICS.find((t) => t.slug === topic)?.parent ?? topic;
  const match = Object.hasOwn(relevant, parent) ? relevant[parent] : undefined;
  const subjects = ruleBasedTopicClassifier.classify({ text, hashtagsNorm: [] });
  const subject = subjects.includes(topic) ? 2 : subjects.includes(parent) ? 1 : 0;
  let role = 0;
  for (const [key, pattern] of roles) {
    if (!match?.includes(key) || !pattern.test(text)) continue;
    // A generic title like professor or CEO is weaker than a subject-specific role.
    const generic = key === 'executive' || (key === 'academic' && parent === 'science');
    role = Math.max(role, generic || match[0] !== key ? 1 : 2);
  }
  return role + subject;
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
    const score = author.weight + expertise * 0.5 + 0.25 / (1 + index);
    return [{ profile, score }];
  });
  return scored
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((s) => s.profile);
}
