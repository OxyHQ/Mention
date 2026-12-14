import { scanTextEntities } from '@mention/shared-types/textEntities';
import { computeDeterministicScores } from '../moderation/contentClassification/spamQuality';
import { MtnConfig } from '@mention/shared-types';
import { ruleBasedTopicClassifier } from '../moderation/contentClassification/TopicClassifier';
import { SUBTOPICS, withParentTopics } from '../moderation/contentClassification/topicHierarchy';

// Self-descriptions are weak evidence. Titles are neither verified credentials
// nor grounds for recommending an account with no recurring public coverage.
const roles = [
  ['economist', /\b(?:economist|economista)s?\b/iu],
  ['artist', /\b(?:musician|singer|composer|songwriter|músic[oa]|cantante|compositora?)s?\b/iu],
  ['writer', /\b(?:author|novelist|writer|escritora?|novelista)s?\b/iu],
  ['teacher', /\b(?:teacher|maestr[oa]|docente)s?\b/iu],
  [
    'entrepreneur',
    /\b(?:entrepreneur|emprendedor[ae]?|co-?founder|founder|fundadora?|cofundadora?)s?\b/iu,
  ],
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
  ['executive', /\b(?:ceo|cto|directora? ejecutiv[oa])\b/iu],
  [
    'athlete',
    /\b(?:athlete|olympian|footballer|nba player|tennis player|futbolista|atleta|deportista|tenista)\b/iu,
  ],
  [
    'sportsReporter',
    /\b(?:sports (?:journalist|reporter|writer)|periodista deportiv[oa]|cronista deportiv[oa]|comentarista deportiv[oa])s?\b/iu,
  ],
  ['coach', /\b(?:football coach|basketball coach|entrenadora? de (?:fútbol|baloncesto))s?\b/iu],
  [
    'broadcast',
    /\b(?:showrunner|television presenter|tv host|television producer|presentadora? de televisión)\b/iu,
  ],
] as const;
type Role = (typeof roles)[number][0];
const relevant: Partial<Record<string, readonly Role[]>> = {
  science: ['research', 'academic'],
  education: ['academic', 'teacher'],
  music: ['artist'],
  books: ['writer'],
  writers: ['writer'],
  finance: ['economist'],
  business: ['entrepreneur', 'executive'],
  news: ['press', 'journalist'],
  journalism: ['journalist', 'press'],
  tech: ['technologist', 'executive', 'entrepreneur'],
  dev: ['technologist'],
  sports: ['athlete', 'sportsReporter', 'coach'],
  tv: ['broadcast'],
};

const subjects = [
  ['astronomy', /\b(?:astronomer|astrophysicist|astrónom[oa]|astrofísic[oa])s?\b/iu],
  ['biology', /\b(?:biologist|biólog[oa])s?\b/iu],
  ['physics', /\b(?:physicist|físic[oa])s?\b/iu],
  [
    'football',
    /\b(?:footballer|futbolista|football (?:coach|reporter)|entrenadora? de fútbol|periodista de fútbol)s?\b/iu,
  ],
  ['tennis', /\b(?:tennis player|tenista)s?\b/iu],
  [
    'basketball',
    /\b(?:nba player|baloncestista|basketball coach|entrenadora? de baloncesto)s?\b/iu,
  ],
  ['robotics', /\b(?:roboticist|robotista)s?\b/iu],
  ['ai', /\b(?:ai researcher|investigadora? de ia)\b/iu],
  ['economics', /\b(?:economist|economista)s?\b/iu],
] as const;

type Identity = 'person' | 'company' | 'media' | 'institution' | 'organization' | 'unknown';
export interface AccountExpertise {
  identity: Identity;
  professions: Role[];
  specialties: string[];
}

function identityOf(text: string, type: string | undefined, professions: Role[]): Identity {
  const personal = professions.some((r) => r !== 'press');
  const organization = type === 'Organization' || type === 'Group';
  if (!organization && personal) return 'person';
  if (professions.includes('press')) return 'media';
  if (
    /\b(?:university|research institute|observatory|universidad|instituto de investigación|observatorio)\b/iu.test(
      text,
    )
  )
    return 'institution';
  if (/\b(?:company|corporation|startup|empresa|compañía)\b/iu.test(text)) return 'company';
  if (organization) return 'organization';
  return type === 'Person' ? 'person' : 'unknown';
}

/** Compute once from the public profile already in the shortlist. */
export function accountExpertise(description: string, type?: string): AccountExpertise {
  const plain = description
    .slice(0, 1000)
    .replace(/<[^>]*>/gu, ' ')
    .normalize('NFC');
  // A promotional bio can forfeit a title boost, never suppress an account
  // or its posts. Skip the heavier text checks for ordinary descriptions.
  if (
    /[#@]|https?:\/\//iu.test(plain) &&
    computeDeterministicScores(
      plain,
      plain.includes('#') ? scanTextEntities(plain, { kinds: ['hashtag'] }).length : 0,
    ).spam >= MtnConfig.feed.discoveryGate.spamRejectThreshold
  ) {
    return { identity: 'unknown', professions: [], specialties: [] };
  }
  const text = plain.replace(/https?:\/\/\S+|@[\w.-]+/giu, ' ');
  const professions = roles.filter(([, pattern]) => pattern.test(text)).map(([role]) => role);
  const names = ruleBasedTopicClassifier.classify({ text, hashtagsNorm: [] });
  for (const [subject, pattern] of subjects) if (pattern.test(text)) names.push(subject);
  return {
    identity: identityOf(text, type, professions),
    professions,
    specialties: withParentTopics(names),
  };
}

const parents = new Map<string, string>(SUBTOPICS.map((t) => [t.slug, t.parent]));

/** A broad credential cannot establish a different, narrower specialty. */
export function subjectAuthority(account: AccountExpertise, topic: string): number {
  const parent = parents.get(topic) ?? topic;
  const match = Object.hasOwn(relevant, parent) ? relevant[parent] : undefined;
  const exact = account.specialties.includes(topic);
  const domain = exact ? 2 : account.specialties.includes(parent) ? 1 : 0;
  let role = 0;
  for (const key of account.professions) {
    if (!match?.includes(key)) continue;
    const generic =
      key === 'executive' || key === 'entrepreneur' || (key === 'academic' && parent === 'science');
    role = Math.max(role, generic || match[0] !== key ? 1 : 2);
  }
  if (account.identity === 'institution' && (parent === 'science' || parent === 'education'))
    role = Math.max(role, 1);
  if (account.identity === 'company' && domain && parent === 'tech') role = Math.max(role, 1);
  if (topic !== parent && !exact) return Math.min(1, domain + role);
  return domain + role;
}

/** Bounded tie breaks. Evidence of subject fit is always worth more. */
export function topicActivity(days: number, lastActiveMs: number, now: number): number {
  const ageDays = Math.max(0, now - lastActiveMs) / 86400000;
  return Math.min(1, days / 7) * 0.6 + Math.max(0, 1 - ageDays / 14) * 0.4;
}

export function reputationLift(tier?: string, verified?: boolean): number {
  const weights: Record<string, number> = MtnConfig.ranking.optInSignals.trustTierBoost;
  const multiplier = tier && Object.hasOwn(weights, tier) ? weights[tier] : 1;
  return Math.max(verified ? 0.04 : 0, Math.min(0.15, multiplier - 1));
}
