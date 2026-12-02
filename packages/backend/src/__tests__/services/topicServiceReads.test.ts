import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  categories: vi.fn(),
  search: vi.fn(),
  list: vi.fn(),
  get: vi.fn(),
}));

vi.mock('../../utils/oxyHelpers', () => ({
  getServiceOxyClient: () => ({ topics: mocks }),
}));
vi.mock('../../utils/inference', () => ({
  inferenceJSON: vi.fn(),
  isInferenceEnabled: () => false,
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
