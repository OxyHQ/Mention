import { authenticatedClient } from '@/utils/api';
import type { RelatedTopic } from '@oxy.so/contracts';
import type { TopicData } from '@oxy.so/core';

class TopicService {
  // Errors propagate: an empty list would read as "no topics exist", and the
  // picker needs to tell a failed load apart from an empty catalogue.
  async getCategories(locale?: string): Promise<TopicData[]> {
    const res = await authenticatedClient.get<{ topics?: TopicData[] }>('/topics/categories', {
      params: locale ? { locale } : undefined,
    });
    return res.data.topics || [];
  }

  /** Topics the shared catalogue has learned are related to `slug`, strongest first. */
  async getRelated(slug: string, limit: number = 12): Promise<RelatedTopic[]> {
    const res = await authenticatedClient.get<{ related?: RelatedTopic[] }>(
      `/topics/${encodeURIComponent(slug)}/related`,
      { params: { limit } },
    );
    return res.data.related || [];
  }

  async search(query: string, limit: number = 10): Promise<TopicData[]> {
    const res = await authenticatedClient.get<{ topics?: TopicData[] }>('/topics/search', {
      params: { q: query, limit },
    });
    return res.data.topics || [];
  }
}

export const topicService = new TopicService();
