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
  const db = getDb();
  const txn = vi.spyOn(db, 'transaction');
  try {
    const [one, two] = await Promise.all([
      topicCandidateIds([topic], [], [], 10),
      topicCandidateIds([topic], [], [post.id], 10),
    ]);
    expect(one).toContain(post.id);
    expect(two).not.toContain(post.id);
    expect(txn).toHaveBeenCalledTimes(2);
    expect(await topicCandidateIds(['different-interest'], [], [], 10)).not.toContain(post.id);
    expect(txn).toHaveBeenCalledTimes(2);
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
