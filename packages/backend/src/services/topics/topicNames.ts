import { normalizeTopicAffinityName } from '../feed/ranking/signalContext';
import { spanishTopicLabel, SUBTOPICS } from '../moderation/contentClassification/topicHierarchy';
import { canonicalHashtag, isTopicSlug } from '../moderation/contentClassification/taxonomy';

function key(tag: string) {
  return normalizeTopicAffinityName(tag).replace(/[ _]+/g, '-');
}

const labels = new Map<string, string>();
for (const item of SUBTOPICS) {
  labels.set(key(spanishTopicLabel(item)), item.slug);
  labels.set(key(item.es), item.slug);
  labels.set(key(item.en), item.slug);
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
