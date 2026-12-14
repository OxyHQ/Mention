import { topicName } from './topicNames';
import { LocalTtlCache } from '../../utils/localTtlCache';
import { buildRelations, pairsFromItem, type RelatedTopic } from './relatedness';
import { isTopicSlug } from '../moderation/contentClassification/taxonomy';
import {
  withParentTopics,
  spanishTopicLabel,
  SUBTOPICS,
} from '../moderation/contentClassification/topicHierarchy';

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
    const subjects = withParentTopics([...tags].map(topicName).filter(isTopicSlug));
    if (subjects.length > 8) continue;
    for (const topic of subjects) {
      const authors = volumes.get(topic) ?? new Set<string>();
      authors.add(author);
      volumes.set(topic, authors);
    }
    for (const [a, b] of pairsFromItem(subjects.map((topic) => ({ topic, weight: 1 })))) {
      const key = `${a}|${b}`;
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

const recent = new LocalTtlCache<ReturnType<typeof topicRelations>>({
  maxEntries: 12,
  ttlMs: 180000,
});

export function refreshTopicRelations(items: Parameters<typeof topicRelations>[0], language = '*') {
  recent.set(language, topicRelations(items));
}

// A multilingual feed is a sample of several audiences. Split evidence
// by original language. A translation cannot create a topic association,
// and a smaller sample cannot displace a dedicated language window.
export function refreshLocalizedRelations(
  items: Iterable<{
    author: string | null;
    tags: ReadonlySet<string>;
    originals: readonly string[];
  }>,
  requested: readonly string[],
) {
  const groups = new Map<string, { author: string | null; tags: ReadonlySet<string> }[]>();
  const languages = new Set(requested);
  for (const item of items) {
    for (const language of item.originals) {
      if (!languages.has(language)) continue;
      const group = groups.get(language) ?? [];
      group.push(item);
      groups.set(language, group);
    }
  }
  for (const [language, group] of groups) {
    if (languages.size === 1) refreshTopicRelations(group, language);
    else if (group.length >= 3) refreshTopicRelations(group, 'mixed:' + language);
  }
}

function relatedTo(slug: string, locale?: string): readonly RelatedTopic[] {
  const language = locale?.split('-')[0].toLowerCase();
  const global = recent.get('*')?.get(slug) ?? [];
  if (!language) return global;
  const local = recent.get(language)?.get(slug) ?? recent.get('mixed:' + language)?.get(slug) ?? [];
  return [...local, ...global];
}

function knownName(slug: string) {
  const canonical = topicName(slug);
  return isTopicSlug(canonical) ? canonical : slug;
}

/** Start with the same specific topics as the classifier. Keep learned suggestions
 * and their scores when the registry already has evidence for a child. */
export function topicSuggestions(
  requested: string,
  learned: readonly Suggestion[],
  limit: number,
  locale?: string,
  neighbors?: readonly RelatedTopic[],
): Suggestion[] {
  const slug = knownName(requested);
  const parent = SUBTOPICS.find((t) => t.slug === slug)?.parent ?? slug;

  const spanish = locale?.split('-')[0].toLowerCase() === 'es';
  const bySlug = new Map<string, Suggestion>();
  const related = (name: string) =>
    name !== slug && (parent === 'politics' || !withParentTopics([name]).includes('politics'));
  for (const entry of learned) {
    const name = knownName(entry.topic.slug);
    if (related(name) && !bySlug.has(name))
      bySlug.set(
        name,
        name === entry.topic.slug ? entry : { ...entry, topic: { ...entry.topic, slug: name } },
      );
  }
  // Catalogue scores and local co-occurrence scores have different
  // scales. Keep catalogue order, then use local evidence to fill gaps.
  for (const { topic, score } of neighbors ?? relatedTo(slug, locale)) {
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
        ? {
            ...entry,
            topic: { ...entry.topic, displayName: spanish ? spanishTopicLabel(item) : item.en },
          }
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
    if (!isTopicSlug(knownName(slug))) throw error;
  } finally {
    if (timer) clearTimeout(timer);
  }
  return { related: local, fallback: true };
}
