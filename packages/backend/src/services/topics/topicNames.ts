import {
  spanishTopicLabel,
  topicLabelVariants,
  SUBTOPICS,
  topicCoverage,
} from '../moderation/contentClassification/topicHierarchy';
import {
  canonicalHashtag,
  isTopicSlug,
  HASHTAG_ALIASES,
} from '../moderation/contentClassification/taxonomy';

/** Treat names from classification, viewer history and hashtags consistently. */
export function normalizeTopicAffinityName(name: string): string {
  const normalized = name.normalize('NFKC').trim().toLowerCase();
  return normalized.startsWith('#') ? normalized.slice(1) : normalized;
}

function key(tag: string) {
  return normalizeTopicAffinityName(tag).replace(/[ _]+/g, '-');
}

const labels = new Map<string, string>();
for (const item of SUBTOPICS) {
  for (const label of [spanishTopicLabel(item), item.es, item.en]) {
    for (const spelling of topicLabelVariants(label)) labels.set(key(spelling), item.slug);
  }
}

// Preserve specificity. A known child such as football takes precedence
// over a general hashtag alias. Resolve only labels and registered aliases,
// never individual keywords that happened to occur in a longer name.
export function topicName(tag: string): string {
  const name = key(tag);
  if (isTopicSlug(name)) return name;
  const label = labels.get(name);
  if (label) return label;
  const alias = canonicalHashtag(name);
  if (isTopicSlug(alias) || !name.includes('-')) return alias;
  const compact = canonicalHashtag(name.replaceAll('-', ''));
  return isTopicSlug(compact) ? compact : alias;
}

// Compile the reverse lookup once. SQL and in-memory ranking can compare
// stored names directly. Expand children only when the parent was hidden.
const aliases = new Map<string, Set<string>>();
for (const name of [...labels.keys(), ...Object.keys(HASHTAG_ALIASES)]) {
  const slug = topicName(name);
  if (!isTopicSlug(slug)) continue;
  const names = aliases.get(slug) ?? new Set<string>();
  names.add(name);
  names.add(name.replaceAll('-', ' '));
  aliases.set(slug, names);
}

export function hiddenTopicNames(hidden: readonly string[]): Set<string> {
  const names = new Set<string>();
  for (const raw of hidden) {
    names.add(raw.toLowerCase());
    names.add(normalizeTopicAffinityName(raw));
    const slug = topicName(raw);
    if (!isTopicSlug(slug)) continue;
    for (const name of topicCoverage(slug)) {
      names.add(name);
      for (const alias of aliases.get(name) ?? []) names.add(alias);
    }
  }
  return names;
}
