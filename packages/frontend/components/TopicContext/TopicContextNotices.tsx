import type { TopicContextSurface } from '@mention/shared-types';
import { useTopicContext } from '@/hooks/useTopicContext';
import { statTrend } from './topicStatHref';
import { TopicContextCard } from './TopicContextCard';

interface TopicContextNoticesProps {
  surface: TopicContextSurface;
  /** The search text, or the name of the trend or feed being opened. */
  query?: string;
  /** The hashtag being opened. */
  hashtag?: string;
  /** Spacing from the host, applied to each notice. */
  className?: string;
}

/**
 * The context notices that apply to what is being looked at, for a screen to
 * place in its title header or above its results. Renders nothing when no topic
 * applies.
 */
export function TopicContextNotices({
  surface,
  query,
  hashtag,
  className,
}: TopicContextNoticesProps) {
  const trend = surface === 'trend' ? statTrend(query) : undefined;
  const topics = useTopicContext({ surface, query: trend ?? query, hashtag });
  return (
    <>
      {topics.map((topic) => (
        <TopicContextCard
          key={topic.id}
          topic={topic}
          trend={trend}
          notices={topics}
          className={className}
        />
      ))}
    </>
  );
}
