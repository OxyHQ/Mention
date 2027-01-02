const mockGet = jest.fn();

jest.mock('@/utils/api', () => ({
  publicClient: { get: (...args: unknown[]) => mockGet(...args) },
}));

import { topicContextService } from '../topicContextService';

beforeEach(() => {
  mockGet.mockReset();
});

describe('topicContextService', () => {
  it('asks for the notices of a surface, in the reader’s language', async () => {
    mockGet.mockResolvedValue({ data: { topics: [{ id: 'example-topic' }] } });

    const topics = await topicContextService.match({
      surface: 'search',
      query: 'example-term',
      locale: 'es',
    });

    expect(topics).toEqual([{ id: 'example-topic' }]);
    expect(mockGet).toHaveBeenCalledWith('/topic-context', {
      params: { surface: 'search', query: 'example-term', hashtag: undefined, locale: 'es' },
    });
  });

  it('reads a stat and its reports by encoded topic and stat ids', async () => {
    mockGet.mockResolvedValueOnce({ data: { id: 'a b' } });
    mockGet.mockResolvedValueOnce({ data: { reports: [{ title: 'Example report' }] } });

    await topicContextService.statDetail('example-topic', 'a b', 'en');
    expect(mockGet).toHaveBeenLastCalledWith('/topic-context/example-topic/stats/a%20b', {
      params: { locale: 'en' },
    });

    const { signal } = new AbortController();
    expect(await topicContextService.reports('example-topic', 'a b', signal)).toEqual([
      { title: 'Example report' },
    ]);
    expect(mockGet).toHaveBeenLastCalledWith('/topic-context/example-topic/stats/a%20b/reports', {
      signal,
    });
  });
});
