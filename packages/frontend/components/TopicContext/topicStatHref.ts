import type { Href } from '@/lib/navigation/router';

/** The screen behind a stat: its attribution and the posts and reports of its sources. */
export const topicStatHref = (topicId: string, statId: string): Href =>
  `/topic-context/${encodeURIComponent(topicId)}/${encodeURIComponent(statId)}` as Href;
