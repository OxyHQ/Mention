import type { TopicContext } from '@mention/shared-types';
import type { Href } from '@/lib/navigation/router';

// These are the public topic and stat slugs. Reject malformed deep links
// before building a path, including dot segments that URL parsers normalize.
export function isTopicId(value: unknown): value is string {
  return (
    typeof value === 'string' && value.length <= 64 && /^[a-z0-9]+(?:[-_][a-z0-9]+)*$/.test(value)
  );
}

// A public trend can be several words in any script. It must be one URL
// segment and must never introduce another part of a feed descriptor.
export function statTrend(value: unknown): string | undefined {
  if (typeof value !== 'string') return;
  const name = value.trim().toLowerCase();
  if (!name || name.length > 200 || name === '.' || name === '..') return;
  if (/[\\/%|?#\p{Cc}\p{Cs}]/u.test(name)) return;
  return name;
}

/** Only a unique match can identify a statistic without a context id. */
export function topicForStat(topics: readonly TopicContext[], statId: string) {
  const matches = topics.filter((topic) => topic.stats.some((stat) => stat.id === statId));
  return matches.length === 1 ? matches[0] : undefined;
}

export function topicStatHref(topicId: string, statId: string, trend?: string): Href | null {
  if (!isTopicId(topicId) || !isTopicId(statId)) return null;
  const name = statTrend(trend);
  return name
    ? (`/t/${encodeURIComponent(name)}/stats/${statId}` as Href)
    : (`/topic-context/${topicId}/${statId}` as Href);
}
