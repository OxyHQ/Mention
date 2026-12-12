/**
 * The move of link cards to Clarity, against real rows: the dual write records each card's Clarity reference and
 * deletes the replaced ones there, and `backfillClarityObservations` pushes the cards stored before it. Clarity is a
 * fake that answers like `ClarityClient` (the same id for the same post and URL).
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { eq, inArray } from 'drizzle-orm';
import { PostType, PostVisibility } from '@mention/shared-types';

import { syncClarityObservations } from '../../connectors/shared/linkPreviews';
import { replacePostLinkPreviews } from '../../db/posts/postLinkPreviewRepository';
import { deletePostRecord, insertPostRecord } from '../../db/posts/postRepository';
import { closePostgres, connectPostgres, type Database } from '../../db/postgres';
import { clarityObservationDeletions, postLinkPreviews } from '../../db/schema/postContent';
import { posts } from '../../db/schema/posts';
import { backfillClarityObservations, cardSource } from '../../scripts/backfillClarityObservations';

let db: Database;
const AUTHOR = 'oxy-clarity-observations-author';

function fakeClarity() {
  const observed: { url: string; source: string; subject: string }[] = [];
  const deleted: string[] = [];
  return {
    observed,
    deleted,
    async observeDocument(request: {
      url: string;
      source: 'activitypub' | 'atproto';
      subject: string;
    }) {
      observed.push(request);
      return { id: `obs:${request.subject}:${request.url}` };
    },
    async deleteObservation(id: string) {
      deleted.push(id);
    },
  };
}

async function seed(activityId: string): Promise<string> {
  const record = await insertPostRecord({
    oxyUserId: AUTHOR,
    authorship: [{ oxyUserId: AUTHOR, role: 'owner', status: 'accepted' }],
    type: PostType.TEXT,
    visibility: PostVisibility.PUBLIC,
    status: 'published',
    content: { variants: [{ source: 'author', text: 'see https://example.test/a', tag: 'en' }] },
    federation: { activityId },
  } as Parameters<typeof insertPostRecord>[0]);
  return record.id;
}

/** Which of these observations wait in `clarity_observation_deletions`. */
async function queued(ids: readonly string[]): Promise<string[]> {
  const rows = await db
    .select({ id: clarityObservationDeletions.observationId })
    .from(clarityObservationDeletions)
    .where(inArray(clarityObservationDeletions.observationId, [...ids]));
  return rows.map((row) => row.id);
}

async function referencesOf(postId: string): Promise<(string | null)[]> {
  const rows = await db
    .select({ id: postLinkPreviews.clarityObservationId })
    .from(postLinkPreviews)
    .where(eq(postLinkPreviews.postId, postId))
    .orderBy(postLinkPreviews.position);
  return rows.map((row) => row.id);
}

beforeAll(async () => {
  db = await connectPostgres();
});

afterEach(async () => {
  await db.delete(posts).where(eq(posts.oxyUserId, AUTHOR));
  await db.delete(clarityObservationDeletions);
});

afterAll(async () => {
  await closePostgres();
});

describe('the dual write and the deletion queue', () => {
  it('records each card’s Clarity reference, and queues a replaced card’s for deletion in the same write', async () => {
    const postId = await seed('https://remote.example/notes/1');
    const clarity = fakeClarity();
    const card = { url: 'https://example.test/a', title: 'A' };
    await replacePostLinkPreviews(postId, [card]);
    await syncClarityObservations(postId, [card], 'activitypub', clarity);
    const [first] = await referencesOf(postId);
    expect(first).toContain('https://example.test/a');
    expect(clarity.observed[0]).toMatchObject({ source: 'activitypub' });
    expect(clarity.observed[0].subject.endsWith(`/p/${postId}`)).toBe(true);

    await replacePostLinkPreviews(postId, [{ url: 'https://example.test/b', title: 'B' }]);
    expect(await queued([first as string])).toEqual([first]);
    await syncClarityObservations(
      postId,
      [{ url: 'https://example.test/b', title: 'B' }],
      'activitypub',
      clarity,
    );
    expect((await referencesOf(postId))[0]).toContain('https://example.test/b');
  });

  it('queues a deleted post’s card observations in the deleting transaction', async () => {
    const postId = await seed('https://remote.example/notes/9');
    await replacePostLinkPreviews(postId, [{ url: 'https://example.test/z', title: 'Z' }]);
    await syncClarityObservations(
      postId,
      [{ url: 'https://example.test/z', title: 'Z' }],
      'activitypub',
      fakeClarity(),
    );
    const [reference] = await referencesOf(postId);

    await deletePostRecord(postId, undefined);

    expect(await queued([reference as string])).toEqual([reference]);
  });
});

describe('backfillClarityObservations', () => {
  it('counts the cards by network on a dry run, pushes them on a write run, then finds none', async () => {
    const ap = await seed('https://remote.example/notes/2');
    const bsky = await seed('at://did:plc:abc/app.bsky.feed.post/3');
    await replacePostLinkPreviews(ap, [{ url: 'https://example.test/c', description: 'C' }]);
    await replacePostLinkPreviews(bsky, [{ url: 'https://example.test/d', title: 'D' }]);
    const clarity = fakeClarity();

    const dry = await backfillClarityObservations({ dryRun: true, postIds: [ap, bsky] });
    expect(dry).toMatchObject({ scanned: 2, activitypub: 1, atproto: 1, recorded: 0 });
    expect(await referencesOf(ap)).toEqual([null]);

    const run = await backfillClarityObservations({
      dryRun: false,
      client: clarity,
      postIds: [ap, bsky],
    });
    expect(run).toMatchObject({ scanned: 2, recorded: 2, failed: 0, stopped: false });
    expect(clarity.observed.map((entry) => entry.source).sort()).toEqual([
      'activitypub',
      'atproto',
    ]);

    const again = await backfillClarityObservations({
      dryRun: false,
      client: clarity,
      postIds: [ap, bsky],
    });
    expect(again.scanned).toBe(0);
  });

  it('reads a Bluesky post’s card as atproto and every other as activitypub', () => {
    expect(cardSource('at://did:plc:x/app.bsky.feed.post/1')).toBe('atproto');
    expect(cardSource('https://mastodon.social/users/a/statuses/1')).toBe('activitypub');
  });
});
