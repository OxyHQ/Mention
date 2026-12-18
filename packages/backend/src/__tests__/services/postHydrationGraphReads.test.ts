import { afterEach, expect, it, vi } from 'vitest';
import * as repository from '../../db/posts/postRepository';
import type { PostRecord } from '../../db/posts/postRecord';
import { collectPostsWithDepth } from '../../services/posts/postHydration/graph';

afterEach(() => {
  vi.restoreAllMocks();
});

it('does not re-read later rows from the same page or revive a blocked author', async () => {
  const read = vi.spyOn(repository, 'findPostRecords').mockResolvedValue([]);
  const graph = await collectPostsWithDepth(
    [
      { id: 'one', quoteOf: 'later' },
      { id: 'two', boostOf: 'blocked' },
      { id: 'later', quoteOf: 'one' },
      { id: 'blocked', oxyUserId: 'hidden' },
    ],
    0,
    new Set(['hidden']),
    true,
  );
  expect([...graph.keys()]).toEqual(['one', 'two', 'later']);
  expect(graph.get('later')?.depth).toBe(0);
  expect(read).not.toHaveBeenCalled();
});

it('reads an unavailable quote only once per walk, including through a boosted quote', async () => {
  const read = vi
    .spyOn(repository, 'findPostRecords')
    .mockResolvedValueOnce([{ id: 'original', quoteOf: 'missing' } as PostRecord])
    .mockResolvedValue([]);
  const graph = await collectPostsWithDepth(
    [
      { id: 'one', quoteOf: 'missing' },
      { id: 'two', boostOf: 'original' },
    ],
    0,
    new Set(),
    true,
  );
  expect(graph.get('original')?.depth).toBe(1);
  expect(graph.has('missing')).toBe(false);
  expect(read).toHaveBeenCalledTimes(1);
});
