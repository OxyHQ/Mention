import type {
  TopicContext,
  TopicContextReport,
  TopicContextReportsResponse,
  TopicContextResponse,
  TopicContextStatDetail,
  TopicContextSurface,
} from '@mention/shared-types';
import { publicClient } from '@/utils/api';

export interface TopicContextLookup {
  surface: TopicContextSurface;
  /** The search text, or the name of the trend or feed being opened. */
  query?: string;
  /** The hashtag being opened. */
  hashtag?: string;
  locale: string;
}

/** Topic context notices (`GET /topic-context`). Public: signed-out readers get them too. */
export const topicContextService = {
  async match(
    { surface, query, hashtag, locale }: TopicContextLookup,
    signal?: AbortSignal,
  ): Promise<TopicContext[]> {
    const response = await publicClient.get<TopicContextResponse>('/topic-context', {
      params: { surface, query, hashtag, locale },
      signal,
    });
    return response.data.topics;
  },

  async statDetail(
    topicId: string,
    statId: string,
    locale: string,
    signal?: AbortSignal,
  ): Promise<TopicContextStatDetail> {
    const response = await publicClient.get<TopicContextStatDetail>(
      `/topic-context/${encodeURIComponent(topicId)}/stats/${encodeURIComponent(statId)}`,
      { params: { locale }, signal },
    );
    return response.data;
  },

  async reports(
    topicId: string,
    statId: string,
    signal?: AbortSignal,
  ): Promise<TopicContextReport[]> {
    const response = await publicClient.get<TopicContextReportsResponse>(
      `/topic-context/${encodeURIComponent(topicId)}/stats/${encodeURIComponent(statId)}/reports`,
      { signal },
    );
    return response.data.reports;
  },
};
