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
  const { data, isError } = useTopicContextQuery({ surface, query, hashtag });
  return isError ? [] : (data ?? []);
}

/** Share the notice cache with detail pages, which also need loading and retry. */
export function useTopicContextQuery({ surface, query, hashtag }: TopicContextTarget) {
  const { i18n } = useTranslation();
  const text = query?.trim() ?? '';
  const tag = hashtag?.trim() ?? '';
  const locale = i18n.language;
  return useQuery({
    queryKey: publicQueryKeys.topicContext(surface, text, tag, locale),
    queryFn: ({ signal }) =>
      topicContextService.match(
        {
          surface,
          query: text || undefined,
          hashtag: tag || undefined,
          locale,
        },
        signal,
      ),
    // The public endpoint rejects longer inputs. Never truncate a search and
    // risk showing context for a different query.
    enabled: (text.length > 0 || tag.length > 0) && text.length <= 200 && tag.length <= 80,
    staleTime: STALE_MS,
    retry: false,
  });
}
