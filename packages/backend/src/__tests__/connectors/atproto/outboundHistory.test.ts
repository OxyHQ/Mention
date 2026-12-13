import { PgDialect } from 'drizzle-orm/pg-core';
import type { SQL } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PostRecord } from '../../../db/posts/postRecord';

const found = vi.fn(async (): Promise<PostRecord[]> => []);
const findPostRecords = vi.fn(async (..._args: unknown[]) => found());
vi.mock('../../../db/posts/postRepository', () => ({
  findPostRecords: (...args: unknown[]) => findPostRecords(...args),
}));

const filtered = vi.fn(async (records: readonly PostRecord[]) => [...records]);
vi.mock('../../../services/federation/publicationPolicy', () => ({
  filterFederatablePosts: (records: readonly PostRecord[]) => filtered(records),
}));

const { HISTORY_MAX_POSTS, initialRepositoryOps, loadHistoryPosts, oldestFirst } = await import(
  '../../../connectors/atproto/outbound/history'
);

const post = (id: string, at: string) => ({ id, createdAt: new Date(at) }) as PostRecord;

beforeEach(() => {
  vi.clearAllMocks();
  found.mockResolvedValue([]);
  filtered.mockImplementation(async (records) => [...records]);
});

describe('history', () => {
  it('reads the newest 50 posts, newest first, and keeps only what passes the publication filters', async () => {
    found.mockResolvedValue([
      post('c', '2026-12-10T00:00:00Z'),
      post('b', '2026-12-05T00:00:00Z'),
      post('a', '2026-12-01T00:00:00Z'),
    ]);
    filtered.mockImplementation(async (records) => records.filter((record) => record.id !== 'b'));
    const history = await loadHistoryPosts('user-1', new Date('2026-12-13T00:00:00Z'));
    expect(findPostRecords).toHaveBeenCalledTimes(1);
    expect(findPostRecords.mock.calls[0][1]).toMatchObject({ limit: HISTORY_MAX_POSTS });
    // The author's public, published, non-repost posts of the last 30 days.
    const query = new PgDialect().sqlToQuery(findPostRecords.mock.calls[0][0] as SQL);
    expect(query.sql).toContain('"repostOf" is null');
    expect(query.sql).toContain('"createdAt" >=');
    expect(query.params).toEqual(
      expect.arrayContaining(['user-1', 'public', 'published', '2026-11-13T00:00:00.000Z']),
    );
    expect(HISTORY_MAX_POSTS).toBe(50);
    expect(filtered).toHaveBeenCalledTimes(1);
    // Oldest first, the filtered post gone.
    expect(history.map((record) => record.id)).toEqual(['a', 'c']);
  });

  it('orders by time, then id, so posts of the same instant keep one order', () => {
    const same = '2026-12-01T00:00:00Z';
    expect(
      oldestFirst([post('y', same), post('x', same), post('w', '2026-11-01T00:00:00Z')]).map(
        (record) => record.id,
      ),
    ).toEqual(['w', 'x', 'y']);
  });

  it('opens a repository with the profile, then the history oldest first', () => {
    expect(
      initialRepositoryOps([
        post('new', '2026-12-10T00:00:00Z'),
        post('old', '2026-12-01T00:00:00Z'),
      ]),
    ).toEqual([
      { op: 'profile' },
      { op: 'post.put', postId: 'old' },
      { op: 'post.put', postId: 'new' },
    ]);
  });

  it('opens an account with no recent posts with its profile alone', () => {
    expect(initialRepositoryOps([])).toEqual([{ op: 'profile' }]);
  });
});
