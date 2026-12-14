import { buildRelations, pairsFromItem, type RelatedTopic } from './relatedness';
import { isTopicSlug } from '../moderation/contentClassification/taxonomy';
import { withParentTopics, SUBTOPICS } from '../moderation/contentClassification/topicHierarchy';

interface Suggestion {
  topic: { slug: string; displayName?: string };
  score: number;
}

// Only aggregate strengths live beyond this calculation. A publisher
// repeating a combination of tags casts one vote, regardless of volume.
export function topicRelations(
  items: Iterable<{ author: string | null; tags: ReadonlySet<string> }>,
) {
  const volumes = new Map<string, Set<string>>();
  const pairs = new Map<string, { a: string; b: string; authors: Set<string> }>();
  for (const { author, tags } of items) {
    if (!author) continue;
    const subjects = [...new Set(withParentTopics([...tags].filter(isTopicSlug)))];
    if (subjects.length > 8) continue;
    for (const topic of subjects) {
      const authors = volumes.get(topic) ?? new Set<string>();
      authors.add(author);
      volumes.set(topic, authors);
    }
    for (const [a, b] of pairsFromItem(subjects.map((topic) => ({ topic, weight: 1 })))) {
      const key = a + '|' + b;
      const pair = pairs.get(key) ?? { a, b, authors: new Set<string>() };
      pair.authors.add(author);
      pairs.set(key, pair);
    }
  }
  return buildRelations(
    [...pairs.values()].map(({ a, b, authors }) => ({ a, b, count: authors.size })),
    new Map([...volumes].map(([topic, authors]) => [topic, authors.size])),
  );
}

let recent: { at: number; relations: ReadonlyMap<string, readonly RelatedTopic[]> } | undefined;
export function refreshTopicRelations(items: Parameters<typeof topicRelations>[0]) {
  recent = { at: Date.now(), relations: topicRelations(items) };
}

/** Start with the same specific topics as the classifier. Keep learned suggestions
 * and their scores when the registry already has evidence for a child. */
export function topicSuggestions(
  slug: string,
  learned: readonly Suggestion[],
  limit: number,
  locale?: string,
  neighbors: readonly RelatedTopic[] = recent && Date.now() - recent.at < 180000
    ? (recent.relations.get(slug) ?? [])
    : [],
): Suggestion[] {
  const parent = SUBTOPICS.find((t) => t.slug === slug)?.parent ?? slug;

  const spanish = locale?.split('-')[0].toLowerCase() === 'es';
  const bySlug = new Map<string, Suggestion>();
  const related = (name: string) =>
    name !== slug && (parent === 'politics' || !withParentTopics([name]).includes('politics'));
  for (const entry of learned) {
    if (related(entry.topic.slug) && !bySlug.has(entry.topic.slug))
      bySlug.set(entry.topic.slug, entry);
  }
  // Catalogue scores and local co-occurrence scores have different
  // scales. Keep catalogue order, then use local evidence to fill gaps.
  for (const { topic, score } of neighbors) {
    if (!related(topic) || bySlug.has(topic)) continue;
    bySlug.set(topic, { topic: { slug: topic }, score });
  }
  for (const item of SUBTOPICS) {
    if (item.parent === parent && item.slug !== slug && !bySlug.has(item.slug))
      bySlug.set(item.slug, { topic: { slug: item.slug }, score: 0 });
  }
  const direct: Suggestion[] = [],
    others: Suggestion[] = [];
  for (const entry of bySlug.values()) {
    const item = SUBTOPICS.find((t) => t.slug === entry.topic.slug);
    const localized =
      item && (spanish || !entry.topic.displayName)
        ? { ...entry, topic: { ...entry.topic, displayName: spanish ? item.es : item.en } }
        : entry;
    (item?.parent === parent ? direct : others).push(localized);
  }
  return [...direct, ...others].slice(0, limit);
}

// Let the shared catalogue request populate its cache even if a reader
// already has local choices. Unknown slugs still need the catalogue's 404.
export async function suggestionsFromCatalogue(
  slug: string,
  request: Promise<readonly Suggestion[]>,
  limit: number,
  locale?: string,
  budgetMs = 250,
) {
  const local = topicSuggestions(slug, [], limit, locale);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const learned = local.length
      ? await Promise.race([
          request,
          new Promise<null>((resolve) => {
            timer = setTimeout(() => resolve(null), budgetMs);
          }),
        ])
      : await request;
    if (learned)
      return { related: topicSuggestions(slug, learned, limit, locale), fallback: false };
  } catch (error) {
    if (!isTopicSlug(slug)) throw error;
  } finally {
    if (timer) clearTimeout(timer);
  }
  return { related: local, fallback: true };
}
