/**
 * `posts.stats_comments_count`, `stats_reposts_count` and
 * `stats_federated_reposts_count` have ONE owner each way: the write that inserts
 * a reply or a repost counts it, and the statement that removes the row takes it
 * back, in the same transaction. Every route here goes through a real delete
 * path against real rows, so a second decrement (or a missing one) shows as a
 * number.
 *
 * The parent and the original are seeded with MORE than the rows a case removes:
 * a counter that starts at one hides a double decrement behind the zero floor.
 */

import { afterAll, afterEach, beforeAll, describe, expect, it } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { PostType } from '@mention/shared-types';
import { eq } from 'drizzle-orm';

import { closePostgres, connectPostgres, getDb } from '../db/postgres';
import { posts } from '../db/schema/posts';
import { deletePostRecord } from '../db/posts/postRepository';
import { createFederatedRepost } from '../connectors/shared/federatedRepost';
import { deleteStoredAtprotoRecords } from '../connectors/atproto/jetstream/postHandler';
import { registerPostCreator } from '../services/serviceRegistry';
import { deleteAuthoredPost } from '../services/posts/PostDeletionService';
import { deleteFederatedPostSubtree } from '../services/federation/FederatedPostDeletionService';
import { clearServiceScope, seedPost, serviceScope, trackPost } from './helpers/serviceFixtures';

const scope = serviceScope('post-counter-transitions');
const REMOTE = 'https://counters.example/users/remote';
const DID = 'did:plc:postcountertransitions00';

async function countersOf(postId: string) {
  const [row] = await getDb()
    .select({
      comments: posts.statsCommentsCount,
      reposts: posts.statsRepostsCount,
      federatedReposts: posts.statsFederatedRepostsCount,
    })
    .from(posts)
    .where(eq(posts.id, postId));
  return row;
}

const original = () => seedPost(scope, { oxyUserId: scope.user('original') });

const reply = (parentPostId: string, label = 'replier') =>
  seedPost(scope, { oxyUserId: scope.user(label), parentPostId });

const repost = (boostOf: string, label: string, activityId?: string) =>
  seedPost(scope, {
    oxyUserId: scope.user(label),
    type: PostType.REPOST,
    content: {},
    boostOf,
    ...(activityId ? { federation: { activityId, actorUri: REMOTE } } : {}),
  });

beforeAll(async () => {
  await connectPostgres();
  // The boot-time registration `createFederatedRepost` resolves: a real row.
  registerPostCreator({
    create: async (params) => {
      const record = await seedPost(scope, {
        oxyUserId: params.oxyUserId,
        type: PostType.REPOST,
        content: {},
        boostOf: params.boostOf,
        federation: params.federation ?? undefined,
      });
      trackPost(scope, record.id);
      return record;
    },
  });
});

afterEach(async () => {
  await clearServiceScope(scope);
});

afterAll(async () => {
  await closePostgres();
});

describe('reply counter', () => {
  it('the author deleting a reply takes exactly one off the parent', async () => {
    const parent = await original();
    const first = await reply(parent.id);
    await reply(parent.id, 'other');

    await deleteAuthoredPost(first.id, scope.user('replier'));

    expect((await countersOf(parent.id)).comments).toBe(1);
  });

  it('a remote Delete of a federated reply takes exactly one off the parent', async () => {
    const parent = await original();
    const remote = await seedPost(scope, {
      oxyUserId: scope.user('remote'),
      parentPostId: parent.id,
      federation: { activityId: `${REMOTE}/notes/${randomUUID()}`, actorUri: REMOTE },
    });
    await reply(parent.id);

    await deleteFederatedPostSubtree(remote.id, REMOTE);

    expect((await countersOf(parent.id)).comments).toBe(1);
  });

  it('concurrent and retried deletes of one reply take one off', async () => {
    const parent = await original();
    const first = await reply(parent.id);
    await reply(parent.id, 'other');
    await reply(parent.id, 'third');

    await Promise.all([
      deletePostRecord(first.id, undefined),
      deletePostRecord(first.id, undefined),
      deleteAuthoredPost(first.id, scope.user('replier')),
    ]);
    await deletePostRecord(first.id, undefined);

    expect((await countersOf(parent.id)).comments).toBe(2);
  });
});

describe('repost counters', () => {
  it('a repost counts on its original in the write that creates it', async () => {
    const target = await original();

    await repost(target.id, 'native');
    await repost(target.id, 'remote', `${REMOTE}/announces/${randomUUID()}`);

    expect(await countersOf(target.id)).toMatchObject({ reposts: 2, federatedReposts: 1 });
  });

  it('a federated repost counts once, and a redelivery not at all', async () => {
    const target = await original();
    const input = {
      activityId: `${REMOTE}/announces/${randomUUID()}`,
      originalPostId: target.id,
      boosterOxyUserId: scope.user('remote'),
      actorUri: REMOTE,
    };

    expect(await createFederatedRepost(input)).toBe(true);
    expect(await createFederatedRepost(input)).toBe(false);

    expect(await countersOf(target.id)).toMatchObject({ reposts: 1, federatedReposts: 1 });
  });

  it('deleting a repost through the delete route takes it off the original', async () => {
    const target = await original();
    const mine = await repost(target.id, 'native');
    await repost(target.id, 'remote', `${REMOTE}/announces/${randomUUID()}`);

    await deleteAuthoredPost(mine.id, scope.user('native'));

    expect(await countersOf(target.id)).toMatchObject({ reposts: 1, federatedReposts: 1 });
  });

  it('a Bluesky unrepost takes off the total and the federated count, once', async () => {
    const target = await original();
    await repost(target.id, 'native');
    await repost(target.id, 'remote', `${REMOTE}/announces/${randomUUID()}`);
    const uri = `at://${DID}/app.bsky.feed.repost/${randomUUID()}`;
    await createFederatedRepost({
      activityId: uri,
      originalPostId: target.id,
      boosterOxyUserId: scope.user('bluesky'),
      actorUri: DID,
    });
    expect(await countersOf(target.id)).toMatchObject({ reposts: 3, federatedReposts: 2 });
    const commit = {
      did: DID,
      collection: 'app.bsky.feed.repost',
      rkey: uri.slice(uri.lastIndexOf('/') + 1),
      operation: 'delete' as const,
      uri,
      cursor: 1,
    };

    await deleteStoredAtprotoRecords([commit]);
    await deleteStoredAtprotoRecords([commit]);

    expect(await countersOf(target.id)).toMatchObject({ reposts: 2, federatedReposts: 1 });
  });

  it('concurrent deletes of one federated repost take one off each counter', async () => {
    const target = await original();
    const gone = await repost(target.id, 'remote', `${REMOTE}/announces/${randomUUID()}`);
    await repost(target.id, 'other', `${REMOTE}/announces/${randomUUID()}`);
    await repost(target.id, 'third', `${REMOTE}/announces/${randomUUID()}`);

    await Promise.all([
      deletePostRecord(gone.id, undefined),
      deletePostRecord(gone.id, undefined),
      deleteFederatedPostSubtree(gone.id, REMOTE),
    ]);

    expect(await countersOf(target.id)).toMatchObject({ reposts: 2, federatedReposts: 2 });
  });

  it('a delete that rolls back or claims nothing moves no counter', async () => {
    const target = await original();
    const mine = await repost(target.id, 'native');
    const comment = await reply(target.id);

    expect(await deleteAuthoredPost(mine.id, scope.user('somebody-else'))).toBeNull();
    await expect(
      getDb().transaction(async (tx) => {
        await deletePostRecord(mine.id, undefined, tx);
        await deletePostRecord(comment.id, undefined, tx);
        throw new Error('rolled back');
      }),
    ).rejects.toThrow('rolled back');

    expect(await countersOf(target.id)).toMatchObject({ comments: 1, reposts: 1 });
  });
});
