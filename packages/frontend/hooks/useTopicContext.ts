import type { TopicContext, TopicContextSurface } from '@mention/shared-types';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { publicQueryKeys } from '@/lib/viewerQueryKeys';
import { topicContextService } from '@/services/topicContextService';

const STALE_MS = 5 * 60 * 1000;

interface TopicContextTarget {
  surface: TopicContextSurface;
  query?: string;
  hashtag?: string;
}

/**
 * The topic context notices that apply to what the reader is looking at.
 *
 * A notice is an addition to a screen that works without it, so a failed or slow
 * request shows nothing and never an error, and is not retried.
 */
export function useTopicContext({ surface, query, hashtag }: TopicContextTarget): TopicContext[] {
  const { i18n } = useTranslation();
  const text = query?.trim() ?? '';
  const tag = hashtag?.trim() ?? '';
  const locale = i18n.language;
  const { data } = useQuery({
    queryKey: publicQueryKeys.topicContext(surface, text, tag, locale),
    queryFn: () =>
      topicContextService.match({
        surface,
        query: text || undefined,
        hashtag: tag || undefined,
        locale,
      }),
    enabled: text.length > 0 || tag.length > 0,
    staleTime: STALE_MS,
    retry: false,
  });
  return data ?? [];
}
