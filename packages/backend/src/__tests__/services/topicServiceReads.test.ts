import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  top: vi.fn(),
  infer: vi.fn(),
  categories: vi.fn(),
  search: vi.fn(),
  list: vi.fn(),
  get: vi.fn(),
}));

vi.mock('../../utils/oxyHelpers', () => ({
  getServiceOxyClient: () => ({ topics: mocks }),
}));
vi.mock('../../utils/inference', () => ({
  inferenceJSON: mocks.infer,
  isInferenceEnabled: () => false,
}));

vi.mock('../../db/postgres', () => ({
  getDb: () => ({
    select: () => ({ from: () => ({ where: () => ({ orderBy: () => ({ limit: mocks.top }) }) }) }),
  }),
}));

import { topicService } from '../../services/topics/TopicService';

beforeEach(() => {
  vi.clearAllMocks();
});

describe('TopicService reads', () => {
  it('returns what Oxy answers', async () => {
    mocks.categories.mockResolvedValue([{ slug: 'tech' }]);
    await expect(topicService.getCategories('es')).resolves.toEqual([{ slug: 'tech' }]);
    expect(mocks.categories).toHaveBeenCalledWith('es');
  });

  it('propagates an Oxy failure instead of reporting an empty catalogue', async () => {
    const failure = new Error('oxy down');
    mocks.categories.mockRejectedValue(failure);
    mocks.search.mockRejectedValue(failure);
    mocks.list.mockRejectedValue(failure);
    mocks.get.mockRejectedValue(failure);
    await expect(topicService.getCategories()).rejects.toBe(failure);
    await expect(topicService.search('x')).rejects.toBe(failure);
    await expect(topicService.list({})).rejects.toBe(failure);
    await expect(topicService.getBySlug('x')).rejects.toBe(failure);
  });

  it('maps only a 404 to a missing topic', async () => {
    mocks.get.mockRejectedValue(Object.assign(new Error('nf'), { status: 404 }));
    await expect(topicService.getBySlug('nope')).resolves.toBeNull();
  });
});

it('only budgets output for missing descriptions with a five-name default batch', async () => {
  const topics = Array.from({ length: 8 }, (_, i) => ({
    _id: String(i),
    name: 'Topic ' + i,
    slug: 'topic-' + i,
    description: i === 0 ? 'Existing' : '',
  }));
  mocks.top.mockResolvedValue(topics.map((t) => ({ topicId: t._id })));
  mocks.list.mockResolvedValue({ topics });
  mocks.infer.mockResolvedValue([]);
  await topicService.enrichTopics();
  expect(mocks.infer).toHaveBeenCalledOnce();
  expect(JSON.parse(mocks.infer.mock.calls[0][0][1].content)).toEqual(
    topics.slice(1, 6).map((t) => t.name),
  );
  expect(mocks.infer.mock.calls[0][1].maxTokens).toBe(1300);
  mocks.list.mockResolvedValue({ topics: topics.slice(0, 1) });
  await topicService.enrichTopics();
  expect(mocks.infer).toHaveBeenCalledOnce();
});
