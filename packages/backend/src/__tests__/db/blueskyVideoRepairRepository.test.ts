import { afterAll, afterEach, beforeAll, expect, it } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { PostType, PostVisibility } from '@mention/shared-types';
import { and, eq, inArray } from 'drizzle-orm';
import { ATPROTO_BLOB_PATH } from '../../connectors/atproto/constants';
import { claimCachedBlueskyVideo } from '../../db/federation/mediaCacheRepository';
import { closePostgres, connectPostgres, getDb } from '../../db/postgres';
import {
  findBlueskyVideoRepairTarget,
  replaceBlueskyVideoWithDurableFile,
} from '../../db/posts/blueskyVideoRepairRepository';
import type { PostRecordInput } from '../../db/posts/postRecord';
import { insertPostRecord, loadPostRecord } from '../../db/posts/postRepository';
import { federatedActors, federatedMediaCache } from '../../db/schema/federation';
import { oxyFileReferenceSync } from '../../db/schema/oxyFiles';
import { posts } from '../../db/schema/posts';

const did = 'did:plc:abcdefghijklmnopqrstuvwx';
const owner = 'oxy-bluesky-video-repair-owner';
const remoteUrl = `https://pds.example${ATPROTO_BLOB_PATH}?did=${encodeURIComponent(did)}&cid=bafyreivideo`;
const video = { id: remoteUrl, type: 'video' as const, alt: 'Original video', width: 720 };
const activityId = () => `at://${did}/app.bsky.feed.post/${randomUUID()}`;
const postIds: string[] = [];

async function post(overrides: Partial<PostRecordInput> = {}) {
  const record = await insertPostRecord({
    oxyUserId: owner,
    authorship: [{ oxyUserId: owner, role: 'owner', status: 'accepted' }],
    type: PostType.VIDEO,
    visibility: PostVisibility.PUBLIC,
    status: 'published',
    federation: { actorUri: did, activityId: activityId() },
    content: { media: [video] },
    ...overrides,
  });
  postIds.push(record.id);
  return record;
}

function uploadedFile() {
  return { oxyFileId: randomUUID(), contentType: 'video/mp4', sizeBytes: 8192 };
}

beforeAll(async () => {
  const db = await connectPostgres();
  await db.insert(federatedActors).values({
    uri: did,
    protocol: 'atproto',
    username: 'bluesky-video-repair.bsky.social',
    acct: 'bluesky-video-repair@bsky.social',
    domain: 'bsky.social',
    oxyUserId: owner,
  });
});

afterEach(async () => {
  const db = getDb();
  if (postIds.length === 0) return;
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
  await getDb().delete(federatedActors).where(eq(federatedActors.uri, did));
  await closePostgres();
});

it('selects an exact video reference from the matching native AT author', async () => {
  const otherOwner = 'oxy-bluesky-video-repair-unrelated-owner';
  await post({
    oxyUserId: otherOwner,
    authorship: [{ oxyUserId: otherOwner, role: 'owner', status: 'accepted' }],
  });
  await post({ federation: { actorUri: did, activityId: 'https://bsky.brid.gy/notes/one' } });
  await post({ visibility: PostVisibility.FOLLOWERS_ONLY });
  await post({ content: { media: [{ ...video, cachedFromFederation: false }] } });
  expect(await findBlueskyVideoRepairTarget(remoteUrl, did)).toBeNull();

  const correct = await post();
  expect(await findBlueskyVideoRepairTarget(remoteUrl, did)).toEqual({
    postId: correct.id,
    activityId: correct.federation?.activityId,
    ownerOxyUserId: owner,
  });
  expect(await findBlueskyVideoRepairTarget(`${remoteUrl}x`, did)).toBeNull();
  expect(await findBlueskyVideoRepairTarget(remoteUrl, 'did:plc:wrong')).toBeNull();
  expect(await findBlueskyVideoRepairTarget(remoteUrl, did, 'another-post')).toBeNull();
});

it('claims a held cached video once and skips newer unheld and over-cap rows', async () => {
  const overCapUrl = `${remoteUrl}large`;
  const unheldUrl = `${remoteUrl}unheld`;
  const maxBytes = 8192;
  const oxyFileId = randomUUID();
  const now = new Date('2042-02-02T12:00:00Z');
  const retryAfter = new Date('2042-02-02T13:00:00Z');
  const viewedSince = new Date('2042-02-01T12:00:00Z');
  const cached = { state: 'cached' as const, contentType: 'video/mp4' };
  await post({ content: { media: [video, { ...video, id: overCapUrl }] } });
  const db = getDb();
  await db.insert(federatedMediaCache).values([
    {
      ...cached,
      remoteUrl,
      oxyFileId,
      sizeBytes: maxBytes,
      lastAccessedAt: new Date('2042-02-02T11:00:00Z'),
      nextAttemptAt: new Date('2042-02-03T10:00:00Z'),
    },
    {
      ...cached,
      remoteUrl: overCapUrl,
      oxyFileId: randomUUID(),
      sizeBytes: maxBytes + 1,
      lastAccessedAt: now,
    },
    {
      ...cached,
      remoteUrl: unheldUrl,
      oxyFileId: randomUUID(),
      sizeBytes: maxBytes,
      lastAccessedAt: now,
    },
  ]);
  try {
    const options = { blobPath: ATPROTO_BLOB_PATH, viewedSince, now, retryAfter, maxBytes };
    const claims = await Promise.all([
      claimCachedBlueskyVideo(options),
      claimCachedBlueskyVideo(options),
    ]);
    expect(claims.filter(Boolean)).toEqual([{ remoteUrl, oxyFileId }]);
    expect(await claimCachedBlueskyVideo(options)).toBeNull();
  } finally {
    await db
      .delete(federatedMediaCache)
      .where(inArray(federatedMediaCache.remoteUrl, [remoteUrl, overCapUrl, unheldUrl]));
  }
});

it('claims an eligible video behind more than 512 newer unrelated cache rows', async () => {
  const now = new Date('2042-02-04T12:00:00Z');
  const older = new Date('2042-02-04T11:00:00Z');
  const wrongOwner = 'oxy-bluesky-video-repair-unrelated-owner';
  const wrongOwnerUrl = `${remoteUrl}wrongowner`;
  await post();
  await post({
    oxyUserId: wrongOwner,
    authorship: [{ oxyUserId: wrongOwner, role: 'owner', status: 'accepted' }],
    content: { media: [{ ...video, id: wrongOwnerUrl }] },
  });

  const cached = { state: 'cached' as const, sizeBytes: 1024, lastAccessedAt: now };
  const rows = Array.from({ length: 513 }, (_, i) => ({
    ...cached,
    remoteUrl: `https://video-repair-window.example/image-${i}.webp`,
    oxyFileId: randomUUID(),
    contentType: 'image/webp',
  }));
  const oxyFileId = randomUUID();
  rows.push(
    { ...cached, remoteUrl, oxyFileId, contentType: 'video/mp4', lastAccessedAt: older },
    { ...cached, remoteUrl: wrongOwnerUrl, oxyFileId: randomUUID(), contentType: 'video/mp4' },
  );
  const db = getDb();
  await db.insert(federatedMediaCache).values(rows);
  try {
    const options = {
      blobPath: ATPROTO_BLOB_PATH,
      viewedSince: new Date('2042-02-04T10:00:00Z'),
      now,
      retryAfter: new Date('2042-02-05T12:00:00Z'),
      maxBytes: 8192,
    };
    expect(await claimCachedBlueskyVideo(options)).toEqual({ remoteUrl, oxyFileId });
    expect(await claimCachedBlueskyVideo(options)).toBeNull();
  } finally {
    await db.delete(federatedMediaCache).where(
      inArray(
        federatedMediaCache.remoteUrl,
        rows.map((row) => row.remoteUrl),
      ),
    );
  }
});

it('replaces the shared and variant references, alt keys and attachment in one transaction', async () => {
  const image = { id: randomUUID(), type: 'image' as const, alt: 'Unrelated' };
  const record = await post({
    content: {
      media: [video, image],
      variants: [
        { source: 'author', tag: 'en', text: 'English', alt: { [remoteUrl]: 'Localized video' } },
        { source: 'author', tag: 'es', text: 'Español', media: [{ ...video, alt: 'Vídeo' }] },
      ],
      attachments: [{ type: 'media', id: remoteUrl, mediaType: 'video' }],
    },
  });
  const target = await findBlueskyVideoRepairTarget(remoteUrl, did);
  if (!target) throw new Error('Expected a repair target');
  const file = uploadedFile();
  expect(await replaceBlueskyVideoWithDurableFile(target, remoteUrl, did, file)).toBe(true);

  const repaired = await loadPostRecord(record.id);
  const patchedVideo = {
    ...video,
    id: file.oxyFileId,
    remoteUrl,
    cachedFromFederation: true,
    mime: file.contentType,
    sizeBytes: file.sizeBytes,
  };
  expect(repaired?.content.media).toEqual([patchedVideo, image]);
  expect(repaired?.content.variants?.[0]?.alt).toEqual({ [file.oxyFileId]: 'Localized video' });
  expect(repaired?.content.variants?.[1]?.media).toEqual([{ ...patchedVideo, alt: 'Vídeo' }]);
  expect(repaired?.content.attachments).toEqual([
    { type: 'media', id: file.oxyFileId, mediaType: 'video' },
  ]);
  expect(repaired?.updatedAt).toEqual(record.updatedAt);
  const refs = await getDb()
    .select({ fileId: oxyFileReferenceSync.fileId })
    .from(oxyFileReferenceSync)
    .where(
      and(
        eq(oxyFileReferenceSync.entityId, record.id),
        eq(oxyFileReferenceSync.fileId, file.oxyFileId),
      ),
    );
  expect(refs).toEqual([{ fileId: file.oxyFileId }]);
  expect(await findBlueskyVideoRepairTarget(remoteUrl, did)).toBeNull();
  expect(await replaceBlueskyVideoWithDurableFile(target, remoteUrl, did, file)).toBe(false);
});

it('leaves the post untouched if its actor ownership or public eligibility changed during upload', async () => {
  const record = await post();
  const target = await findBlueskyVideoRepairTarget(remoteUrl, did);
  if (!target) throw new Error('Expected a repair target');
  const db = getDb();
  await db.update(posts).set({ visibility: PostVisibility.PRIVATE }).where(eq(posts.id, record.id));

  expect(await replaceBlueskyVideoWithDurableFile(target, remoteUrl, did, uploadedFile())).toBe(
    false,
  );
  expect((await loadPostRecord(record.id))?.content.media).toEqual([video]);
});
