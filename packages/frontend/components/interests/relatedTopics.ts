import type { RelatedTopic } from '@oxy.so/contracts';

/**
 * What the picker offers beside the catalogue once a person has chosen topics:
 * the topics the shared catalogue has learned are related to what they chose.
 *
 * One list, strongest first. A topic related to several of the chosen ones adds
 * its scores (two reasons to show it are stronger than one), and a topic the
 * person already follows, or the grid already shows, is never offered again.
 * `sources` is each chosen topic's answer, in any order; the result does not
 * depend on it.
 */
export function mergeRelatedTopics(
  sources: ReadonlyArray<ReadonlyArray<RelatedTopic>>,
  exclude: ReadonlySet<string>,
  limit: number,
): RelatedTopic['topic'][] {
  const merged = new Map<string, { topic: RelatedTopic['topic']; score: number }>();
  for (const related of sources) {
    for (const { topic, score } of related) {
      if (exclude.has(topic.slug)) continue;
      const existing = merged.get(topic.slug);
      if (existing) existing.score += score;
      else merged.set(topic.slug, { topic, score });
    }
  }
  return [...merged.values()]
    .sort((a, b) => b.score - a.score || (a.topic.slug < b.topic.slug ? -1 : 1))
    .slice(0, limit)
    .map(({ topic }) => topic);
}

/** Each related-topics answer's list, empty while it loads or when it failed. */
export function relatedAnswerLists(
  answers: ReadonlyArray<{ data?: readonly RelatedTopic[] }>,
): (readonly RelatedTopic[])[] {
  return answers.map((answer) => answer.data ?? []);
}
