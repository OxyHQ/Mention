import { SUBTOPICS } from '../moderation/contentClassification/topicHierarchy';

interface Suggestion {
  topic: { slug: string; displayName?: string };
  score: number;
}

/** Start with the same specific topics as the classifier. Keep learned suggestions
 * and their scores when the registry already has evidence for a child. */
export function topicSuggestions(
  slug: string,
  learned: readonly Suggestion[],
  limit: number,
  locale?: string,
): Suggestion[] {
  const parent = SUBTOPICS.find((t) => t.slug === slug)?.parent ?? slug;
  const bySlug = new Map(learned.map((item) => [item.topic.slug, item]));
  bySlug.delete(slug);
  const spanish = locale?.split('-')[0].toLowerCase() === 'es';
  const initial: Suggestion[] = [];
  for (const item of SUBTOPICS) {
    if (item.parent !== parent || item.slug === slug || bySlug.has(item.slug)) continue;
    initial.push({
      topic: { slug: item.slug, displayName: spanish ? item.es : item.en },
      score: 0,
    });
  }
  return [...bySlug.values(), ...initial].slice(0, limit);
}
