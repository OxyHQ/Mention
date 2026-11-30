import { PostVisibility } from '@mention/shared-types';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * One booster's federated boosts are written one after another.
 *
 * A boost's insert upserts the booster's `author_post_counts` row in a trigger
 * and holds it until commit, so the outbox backfill's announce batch (every
 * boost by the outbox owner) waited on that row inside Postgres. The write now
 * takes turns per booster in-process; different boosters still write at once,
 * and what each call stores and returns is unchanged.
 */

const creator = vi.hoisted(() => ({
  create: vi.fn<(params: Record<string, unknown>) => Promise<{ id: string }>>(),
}));

vi.mock('../../services/serviceRegistry', () => ({
  getPostCreator: () => creator,
}));

vi.mock('../../db/posts/postRepository', () => ({
  loadPostRecord: vi.fn(async (id: string) => ({
    id,
    status: 'published',
    visibility: PostVisibility.PUBLIC,
  })),
}));

import { createFederatedRepost } from '../../connectors/shared/federatedRepost';

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

async function settle(): Promise<void> {
  for (let i = 0; i < 20; i++) await Promise.resolve();
}

const boost = (activityId: string, boosterOxyUserId: string) =>
  createFederatedRepost({ activityId, originalPostId: `orig-${activityId}`, boosterOxyUserId });

describe('createFederatedRepost, one booster at a time', () => {
  const gates = new Map<string, ReturnType<typeof deferred>>();
  const started: string[] = [];

  beforeEach(() => {
    gates.clear();
    started.length = 0;
    creator.create.mockReset();
    creator.create.mockImplementation(async (params) => {
      const federation = params.federation as { activityId: string };
      started.push(federation.activityId);
      await gates.get(federation.activityId)?.promise;
      return { id: `post-${federation.activityId}` };
    });
  });

  it("waits for the booster's previous boost, and not for another booster's", async () => {
    for (const id of ['a1', 'a2', 'b1']) gates.set(id, deferred());

    const runs = [boost('a1', 'booster-a'), boost('a2', 'booster-a'), boost('b1', 'booster-b')];
    await settle();
    expect(started).toEqual(['a1', 'b1']);

    gates.get('a1')?.resolve();
    await settle();
    expect(started).toEqual(['a1', 'b1', 'a2']);

    gates.get('a2')?.resolve();
    gates.get('b1')?.resolve();
    expect(await Promise.all(runs)).toEqual([true, true, true]);
  });

  it('a failed boost still lets the next one by the same booster be written', async () => {
    creator.create.mockImplementationOnce(async () => {
      throw Object.assign(new Error('duplicate key'), { code: '23505' });
    });

    const results = await Promise.all([boost('dup', 'booster-a'), boost('next', 'booster-a')]);

    // The duplicate is "already imported", exactly as before; the next one is written.
    expect(results).toEqual([false, true]);
    expect(creator.create).toHaveBeenCalledTimes(2);
  });
});
