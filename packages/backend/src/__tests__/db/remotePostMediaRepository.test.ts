import { afterAll, afterEach, beforeAll, expect, it } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { PostType, PostVisibility } from '@mention/shared-types';
import { and, eq, inArray } from 'drizzle-orm';
import { closePostgres, connectPostgres, getDb } from '../../db/postgres';
import type { PostRecordInput } from '../../db/posts/postRecord';
import { insertPostRecord, loadPostRecord } from '../../db/posts/postRepository';
import {
  findRemoteMediaOwner,
  pageRemotePostMedia,
  replaceRemoteMediaWithDurableFile,
  stillOwnedBy,
} from '../../db/posts/remotePostMediaRepository';
import { federatedActors } from '../../db/schema/federation';
import { oxyFileReferenceSync } from '../../db/schema/oxyFiles';
import { posts } from '../../db/schema/posts';

const actorUri = 'https://threads.remote-post-media.test/ap/users/1/';
const owner = 'oxy-remote-post-media-owner';
const remote = (name: string) =>
  `https://scontent.remote-post-media.test/v/${name}_n.jpg?oh=00_A&oe=6B0A5173`;
const postIds: string[] = [];

async function post(overrides: Partial<PostRecordInput> = {}) {
  const record = await insertPostRecord({
    oxyUserId: owner,
    authorship: [{ oxyUserId: owner, role: 'owner', status: 'accepted' }],
    type: PostType.IMAGE,
    visibility: PostVisibility.PUBLIC,
    status: 'published',
    federation: { actorUri, activityId: `${actorUri}post/${randomUUID()}` },
    content: { media: [{ id: remote(randomUUID()), type: 'image', alt: 'A picture' }] },
    ...overrides,
  });
  postIds.push(record.id);
  return record;
}

const file = () => ({ oxyFileId: randomUUID(), contentType: 'image/jpeg', sizeBytes: 4096 });

beforeAll(async () => {
  const db = await connectPostgres();
  await db.insert(federatedActors).values({
    uri: actorUri,
    protocol: 'activitypub',
    username: 'remote-post-media',
    acct: 'remote-post-media@threads.remote-post-media.test',
    domain: 'threads.remote-post-media.test',
    oxyUserId: owner,
  });
});

afterEach(async () => {
  if (postIds.length === 0) return;
  const db = getDb();
  await db.delete(posts).where(inArray(posts.id, postIds));
  await db
    .delete(oxyFileReferenceSync)
    .where(
      and(
        eq(oxyFileReferenceSync.entityType, 'post'),
        inArray(oxyFileReferenceSync.entityId, postIds),
      ),
    );
  postIds.length = 0;
});

afterAll(async () => {
  await getDb().delete(federatedActors).where(eq(federatedActors.uri, actorUri));
  await closePostgres();
});

it('pages the media posts still show by a remote URL, and nothing an Oxy file holds', async () => {
  const synced = await post();
  const native = await post({
    federation: undefined,
    content: { media: [{ id: randomUUID(), type: 'image' }] },
  });
  const rows = [];
  for (let after: string | undefined; ; ) {
    const page = await pageRemotePostMedia(after, 200);
    if (page.length === 0) break;
    rows.push(...page);
    after = page[page.length - 1].mediaId;
  }
  expect(rows.some((row) => row.postId === synced.id)).toBe(true);
  expect(rows.some((row) => row.postId === native.id)).toBe(false);
  expect(rows.every((row) => row.mediaId.startsWith('http'))).toBe(true);
});

it('finds the federated author a synced post is copied for', async () => {
  const synced = await post();
  expect(await findRemoteMediaOwner(synced)).toMatchObject({
    ownerOxyUserId: owner,
    actorUri,
    protocol: 'activitypub',
  });
  expect(await findRemoteMediaOwner({ ...synced, oxyUserId: 'someone-else' })).toBeUndefined();
});

it('points every reference of the post at the Oxy file, keeping where it came from', async () => {
  const url = remote('replace');
  const synced = await post({
    content: { media: [{ id: url, type: 'image', alt: 'A picture' }] },
  });
  const owned = await findRemoteMediaOwner(synced);
  if (!owned) throw new Error('the post has an owner');
  const durable = file();

  expect(
    await replaceRemoteMediaWithDurableFile(
      synced.id,
      url,
      durable,
      stillOwnedBy(synced.id, owned),
    ),
  ).toBe(true);

  const stored = await loadPostRecord(synced.id);
  expect(stored?.content.media?.[0]).toMatchObject({
    id: durable.oxyFileId,
    remoteUrl: url,
    cachedFromFederation: true,
    type: 'image',
  });
  // Done once: the URL is no longer the post's, so a second replace changes nothing.
  expect(await replaceRemoteMediaWithDurableFile(synced.id, url, file())).toBe(false);
});

it('changes nothing when the post is no longer its federated author’s', async () => {
  const url = remote('moved');
  const synced = await post({ content: { media: [{ id: url, type: 'image' }] } });
  const elsewhere = { ownerOxyUserId: 'another-owner', actorUri, protocol: 'activitypub' };

  expect(
    await replaceRemoteMediaWithDurableFile(
      synced.id,
      url,
      file(),
      stillOwnedBy(synced.id, elsewhere),
    ),
  ).toBe(false);
  expect((await loadPostRecord(synced.id))?.content.media?.[0]?.id).toBe(url);
});
