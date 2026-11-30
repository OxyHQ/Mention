import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  observe: vi.fn(),
  resolveTopicRefs: vi.fn(),
  trendRows: [] as Array<{ name: string; terms: string[] | null; topicId: string | null }>,
  latest: [{ at: new Date('2026-12-01T00:00:00Z') }] as Array<{ at: Date }>,
}));

vi.mock('../../utils/oxyHelpers', () => ({
  getServiceOxyClient: () => ({ topics: { observe: mocks.observe } }),
}));
vi.mock('../../services/topics/TopicService', () => ({
  topicService: { resolveTopicRefs: mocks.resolveTopicRefs },
}));
vi.mock('../../config', () => ({ config: { topicObservations: { enabled: true } } }));
// `select().from().orderBy().limit()` is the latest batch; `select().from().where()` its rows.
vi.mock('../../db/postgres', () => ({
  getDb: () => ({
    select: () => ({
      from: () => ({
        orderBy: () => ({ limit: async () => mocks.latest }),
        where: async () => mocks.trendRows,
      }),
    }),
  }),
}));

import { TopicObservationReporter } from '../../services/topics/TopicObservationReporter';

function reporter(enabled = true, now = () => 1_000_000) {
  return new TopicObservationReporter({ enabled: () => enabled, now });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.trendRows = [];
  mocks.resolveTopicRefs.mockImplementation(async (names: Array<{ name: string }>) =>
    names.map((n) => ({ name: n.name, topicId: `id:${n.name}` })),
  );
});

describe('TopicObservationReporter', () => {
  it('reports one item per post: its Stage-A topics and the trend terms that are a trend', async () => {
    mocks.trendRows = [
      { name: 'Mark Zuckerberg', terms: ['mark zuckerberg', 'zuckerberg'], topicId: 'id:zuck' },
      { name: 'untracked', terms: null, topicId: null },
    ];
    const r = reporter();
    r.recordPost({ topics: ['tech', 'ai'], trendTerms: ['Zuckerberg', 'weather'] });
    r.recordPost({ topics: ['tech'], trendTerms: [] });
    await r.flush();

    expect(mocks.observe).toHaveBeenCalledTimes(1);
    const [source, items] = mocks.observe.mock.calls[0];
    expect(source).toBe('mention');
    expect(items).toEqual([
      { topics: [{ topicId: 'id:tech' }, { topicId: 'id:ai' }, { topicId: 'id:zuck' }] },
      { topics: [{ topicId: 'id:tech' }] },
    ]);
    // The closed slugs are resolved once, together, however many posts carry them.
    expect(mocks.resolveTopicRefs).toHaveBeenCalledTimes(1);
  });

  it('does nothing when switched off, and ignores a post with nothing to say', async () => {
    const off = reporter(false);
    off.recordPost({ topics: ['tech'] });
    await off.flush();
    const on = reporter();
    on.recordPost({ topics: [], trendTerms: [] });
    await on.flush();
    expect(mocks.observe).not.toHaveBeenCalled();
  });

  it('reports registry ids as they are, once each', async () => {
    const r = reporter();
    r.recordIds(['a', 'b', 'a']);
    await r.flush();
    expect(mocks.observe.mock.calls[0][1]).toEqual([
      { topics: [{ topicId: 'a' }, { topicId: 'b' }] },
    ]);
    expect(mocks.resolveTopicRefs).not.toHaveBeenCalled();
  });

  it('drops a batch that failed instead of retrying it, and keeps working', async () => {
    mocks.observe.mockRejectedValueOnce(new Error('oxy down'));
    const r = reporter();
    r.recordIds(['a']);
    await r.flush();
    r.recordIds(['b']);
    await r.flush();
    expect(mocks.observe).toHaveBeenCalledTimes(2);
    expect(mocks.observe.mock.calls[1][1]).toEqual([{ topics: [{ topicId: 'b' }] }]);
  });

  it('reads the trending batch at most once per TTL', async () => {
    let now = 1_000_000;
    mocks.trendRows = [{ name: 'x', terms: ['x'], topicId: 'id:x' }];
    const r = reporter(true, () => now);
    r.recordPost({ trendTerms: ['x'] });
    await r.flush();
    now += 60_000;
    r.recordPost({ trendTerms: ['x'] });
    await r.flush();
    expect(mocks.observe).toHaveBeenCalledTimes(2);
    // The index was reused: removing the trend now changes nothing within the TTL.
    mocks.trendRows = [];
    now += 60_000;
    r.recordPost({ trendTerms: ['x'] });
    await r.flush();
    expect(mocks.observe).toHaveBeenCalledTimes(3);
  });
});
