import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { closePostgres, connectPostgres, getDb } from '../db/postgres';
import { posts } from '../db/schema';
import { topicCandidateIds } from '../mtn/feed/feeds/topicCandidateWindow';
import { gatherTopicsLane } from '../mtn/feed/feeds/forYouCandidateSources';
import { clearServiceScope, seedPost, serviceScope } from './helpers/serviceFixtures';

const scope = serviceScope('topic-window');

beforeAll(async () => {
  await connectPostgres();
});
afterAll(async () => {
  await clearServiceScope(scope);
  await closePostgres();
});

it('shares only candidate hints across readers and rechecks visibility after an edit', async () => {
  const topic = 'topic-window-science';
  const post = await seedPost(scope, {
    createdAt: new Date(),
    postClassification: { status: 'baseline', topics: [topic] },
  });
  const old = await seedPost(scope, {
    createdAt: new Date(Date.now() - 10 * 86400000),
    postClassification: { status: 'baseline', topics: [topic] },
  });
  const hot = await seedPost(scope, {
    createdAt: new Date(Date.now() - 1000),
    postClassification: { status: 'baseline', topics: [topic] },
  });
  const otherRecent = await seedPost(scope, {
    createdAt: new Date(),
    postClassification: { status: 'baseline', topics: [topic] },
  });
  const db = getDb();
  await db.update(posts).set({ statsLikesCount: 20 }).where(eq(posts.id, hot.id));
  await db.update(posts).set({ statsLikesCount: 999999 }).where(eq(posts.id, old.id));
  const txn = vi.spyOn(db, 'transaction');
  try {
    const [one, two] = await Promise.all([
      topicCandidateIds([topic], [], [], 10),
      topicCandidateIds([topic], [], [post.id], 10),
    ]);
    await Promise.all(txn.mock.results.map((call) => call.value));
    expect(one).toContain(post.id);
    expect(one).not.toContain(old.id);
    expect(two).not.toContain(post.id);
    expect(two).toContain(hot.id);
    // At a cap of one, the two newest IDs fill the chronological prefix.
    // The older, high-engagement post must still arrive via the ranked list.
    const short = await topicCandidateIds([topic], [], [], 1);
    expect(short).toEqual(expect.arrayContaining([post.id, otherRecent.id]));
    expect(short[2]).toBe(hot.id);
    expect(txn).toHaveBeenCalledTimes(1);
    const fresh = await Promise.all(
      Array.from({ length: 5 }, (_, i) =>
        seedPost(scope, {
          createdAt: new Date(Date.now() + 10000 + i),
          postClassification: { status: 'baseline', topics: ['new-window-subject'] },
        }),
      ),
    );
    txn.mockClear();
    const partial = await gatherTopicsLane({
      viewerId: 'reader',
      followingIds: [],
      seenPostIds: [],
      candidateLimit: 20,
      selectedTopics: ['new-window-subject'],
    });
    expect(partial.map((r) => r.id).sort()).toEqual(fresh.map((row) => row.id).sort());
    expect(txn).not.toHaveBeenCalled();
    expect(await topicCandidateIds(['different-interest'], [], [], 10)).not.toContain(post.id);
    expect(txn).not.toHaveBeenCalled();
  } finally {
    txn.mockRestore();
  }
  await db.update(posts).set({ visibility: 'private' }).where(eq(posts.id, post.id));
  const result = await gatherTopicsLane({
    viewerId: 'another-reader',
    followingIds: [],
    seenPostIds: [],
    selectedTopics: [topic],
    candidateLimit: 10,
  });
  expect(result.map((r) => r.id)).not.toContain(post.id);
});
