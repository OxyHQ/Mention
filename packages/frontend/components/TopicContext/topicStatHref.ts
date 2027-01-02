import type { Href } from '@/lib/navigation/router';

// These are the public topic and stat slugs. Reject malformed deep links
// before building a path, including dot segments that URL parsers normalize.
export function isTopicId(value: unknown): value is string {
  return (
    typeof value === 'string' && value.length <= 64 && /^[a-z0-9]+(?:[-_][a-z0-9]+)*$/.test(value)
  );
}

/** The screen behind a stat: its attribution and the posts and reports of its sources. */
export const topicStatHref = (topicId: string, statId: string): Href | null =>
  isTopicId(topicId) && isTopicId(statId) ? (`/topic-context/${topicId}/${statId}` as Href) : null;
