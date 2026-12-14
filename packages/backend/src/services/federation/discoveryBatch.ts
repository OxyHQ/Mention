import { config } from '../../config';
import { loadQualityEvidence } from '../quality/consume/evidence';
import { accountWeight } from '../quality/standing';
import type { OutboxBackfillCandidate } from '../../db/federation/actorRepository';
import { accountExpertise } from '../accounts/accountExpertise';
import { varietyTopic } from '../moderation/contentClassification/topicHierarchy';
import { recentCoverage } from '../accounts/publicCoverage';
import { cachedTextWeight } from '../quality/store/accountHistory';

interface Signals {
  subject?: string;
  language?: string;
  pairs?: readonly string[];
  recurring: boolean;
  quality: number;
}

/** The first half stays in queue order so a missing language, a new
 * profile or low quality can never indefinitely postpone a first visit.
 * Spend the rest on underrepresented subjects and languages.
 * No global preference for a particular language, network or topic. */
export function diverseBatch<T extends Signals>(candidates: T[], budget: number): T[] {
  const result: T[] = [];
  const topics = new Set<string>(),
    languages = new Set<string>(),
    pairs = new Set<string>();
  const rest = [...candidates];
  function weight(row: T) {
    const coverage =
      (row.subject && !topics.has(row.subject) ? 2 : 0) +
      (row.language && !languages.has(row.language) ? 1 : 0) +
      // English science plus Spanish politics does not cover Spanish
      // science. Reward only combinations observed on independent days.
      (row.pairs?.some((pair) => !pairs.has(pair)) ? 1 : 0);
    return (1 + coverage + Number(row.recurring)) * row.quality;
  }
  while (rest.length && result.length < budget) {
    let pick = 0;
    if (result.length >= Math.ceil(budget / 2)) {
      for (let i = 1; i < rest.length; i++) if (weight(rest[i]) > weight(rest[pick])) pick = i;
    }
    const [chosen] = rest.splice(pick, 1);
    result.push(chosen);
    if (chosen.subject) topics.add(chosen.subject);
    if (chosen.language) languages.add(chosen.language);
    for (const pair of chosen.pairs ?? []) pairs.add(pair);
  }
  return result;
}

export async function discoveryBatch(actors: OutboxBackfillCandidate[], budget: number) {
  if (actors.length <= budget) return actors;
  const authorIds = actors.flatMap((a) => (a.oxyUserId ? [a.oxyUserId] : []));
  const [evidence, quality] = await Promise.all([
    recentCoverage(authorIds),
    config.quality.signals === 'enforce' && authorIds.length
      ? loadQualityEvidence('import', { authorIds, postIds: [] })
      : undefined,
  ]);
  const candidates = actors.map((actor) => {
    const author = actor.oxyUserId;
    const history = author ? evidence.get(author) : undefined;
    const subject = history?.subjects[0];
    const bio = actor.profile;
    return {
      actor,
      recurring: !!subject,
      subject:
        subject ??
        (bio ? varietyTopic(accountExpertise(bio.summary, bio.type).specialties) : undefined),
      language: history?.languages[0],
      pairs: history?.pairs,
      quality: author
        ? Math.min(
            cachedTextWeight(author),
            accountWeight(quality?.notes.get(author), quality?.jury.accounts.get(author)),
          )
        : 1,
    };
  });
  return diverseBatch(candidates, budget).map((candidate) => candidate.actor);
}
