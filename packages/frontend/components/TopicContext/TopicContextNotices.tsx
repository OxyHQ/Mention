import type { TopicContext, TopicContextSurface } from '@mention/shared-types';
import { useTopicContext } from '@/hooks/useTopicContext';
import { TopicContextCard } from './TopicContextCard';
import { useTopicContextDismissal } from './useTopicContextDismissal';

function DismissibleTopicContext({ topic }: { topic: TopicContext }) {
  const { dismissed, dismiss } = useTopicContextDismissal(topic.id, topic.contentVersion);
  if (dismissed !== false) return null;
  return <TopicContextCard topic={topic} onDismiss={dismiss} />;
}

interface TopicContextNoticesProps {
  surface: TopicContextSurface;
  /** The search text, or the name of the trend or feed being opened. */
  query?: string;
  /** The hashtag being opened. */
  hashtag?: string;
}

/**
 * The context cards that apply to what is being looked at, for a screen to place
 * above its results. Renders nothing when no topic applies, which is every case
 * while the feature is off.
 */
export function TopicContextNotices({ surface, query, hashtag }: TopicContextNoticesProps) {
  const topics = useTopicContext({ surface, query, hashtag });
  return (
    <>
      {topics.map((topic) => (
        <DismissibleTopicContext key={topic.id} topic={topic} />
      ))}
    </>
  );
}
