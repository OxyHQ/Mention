/**
 * Synced media is native media: the discovery backfill of an account nobody here
 * follows or asked for copies every remote item into Oxy at ingestion, signed
 * and expiring URLs included, and so does its author's later edit (mocked
 * network and Oxy upload, real rows). Every note is synthetic.
 */

import { PassThrough } from 'node:stream';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { asc, like } from 'drizzle-orm';

import { closePostgres, connectPostgres, getDb } from '../../../db/postgres';
import { posts } from '../../../db/schema/posts';
import { findPostRecords } from '../../../db/posts/postRepository';
import { clearFederationScope, federationScope } from '../../helpers/federationFixtures';

const scope = federationScope('synced-media');

const mocks = vi.hoisted(() => ({ safeFetch: vi.fn(), persist: vi.fn(), recordAccess: vi.fn() }));

vi.mock('../../../connectors/activitypub/crypto', () => ({
  getPublicKey: async () => ({
    keyId: 'https://mention.earth/ap/users/instance#main-key',
    publicKeyPem: 'public',
  }),
  signViaOxy: async () => 'c2lnbmF0dXJl',
}));
vi.mock('@oxy.so/core/server', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@oxy.so/core/server')>()),
  safeFetch: mocks.safeFetch,
  assertSafePublicUrl: async () => ({ ok: true, ip: '93.184.216.34', family: 4 }),
}));
// Who owns a post a removal or an edit names (`isAccountHere`).
vi.mock('../../../utils/oxyUserLookup', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../utils/oxyUserLookup')>()),
  lookupOxyUsers: async (ids: string[]) => ({
    found: ids.map((id) => ({ id, type: 'federated' })),
    missing: [],
    failed: [],
  }),
}));
vi.mock('../../../services/media/mediaCache/cacheWorker', () => ({
  persistRemoteMediaForFederatedOwnerDetailed: mocks.persist,
}));
vi.mock('../../../services/media/mediaCache/cacheStore', () => ({
  recordAccessAndMaybeEnqueue: mocks.recordAccess,
}));
vi.mock('../../../services/media/MediaMetadataService', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../services/media/MediaMetadataService')>()),
  mediaMetadataService: {
    enrichFromOxy: async (items: unknown) => items,
    needsOxyRetry: () => false,
  },
}));

import { actorService } from '../../../connectors/activitypub/actor.service';
import { inboxProcessingService } from '../../../connectors/activitypub/inbox.service';
import { outboxSyncService } from '../../../connectors/activitypub/outbox.service';

const ACTOR_URI = `${scope.origin}/users/painter`;
const OUTBOX_URL = `${ACTOR_URI}/outbox`;
const PAGE_URL = `${ACTOR_URI}/outbox?page=true`;
const OWNER = scope.user('painter');

const FILES = 'https://files.synced-media.example';
const PHOTO = `${FILES}/photo.jpg`;
const CLIP = `${FILES}/clip.mp4`;
const UNSIZED = `${FILES}/unsized.mp4`;
const SIGNED = `${FILES}/signed.jpg?X-Amz-Expires=300&X-Amz-Signature=abc`;

const note = (id: string, attachment: Record<string, unknown>) => ({
  id: `${ACTOR_URI}/statuses/${id}`,
  type: 'Note',
  attributedTo: ACTOR_URI,
  published: '2023-04-01T12:00:00Z',
  to: ['https://www.w3.org/ns/activitystreams#Public'],
  content: `<p>The ${id} I made down at the harbour this morning.</p>`,
  attachment: [{ type: 'Document', ...attachment }],
});

const PHOTO_ATTACHMENT = {
  mediaType: 'image/jpeg',
  url: PHOTO,
  width: 1200,
  height: 800,
  name: 'A harbour',
};

const NOTES = [
  note('clip', {
    mediaType: 'video/mp4',
    url: CLIP,
    width: 720,
    height: 1280,
    duration: 42,
  }),
  note('photo', PHOTO_ATTACHMENT),
  note('signed', { mediaType: 'image/jpeg', url: SIGNED, width: 10, height: 10 }),
  note('unsized', { mediaType: 'video/mp4', url: UNSIZED }),
];

async function stored() {
  const records = await findPostRecords(like(posts.federationActivityId, `${ACTOR_URI}/%`), {
    orderBy: [asc(posts.federationActivityId)],
  });
  return new Map(
    records.map((record) => [
      record.federation?.activityId?.split('/').at(-1) ?? '',
      record.content.media?.[0],
    ]),
  );
}

async function sync() {
  await outboxSyncService.syncOutboxPostsDetailed(
    { uri: ACTOR_URI, acct: 'painter@remote.example', outboxUrl: OUTBOX_URL, oxyUserId: OWNER },
    { limit: 40, maxPages: 1, importReason: 'discovery_backfill' },
  );
  return stored();
}

const copied = () => mocks.persist.mock.calls.map(([url]) => url as string).sort();

beforeAll(async () => {
  await connectPostgres();
});

beforeEach(() => {
  let file = 0;
  mocks.persist.mockReset().mockImplementation(async () => ({
    ok: true,
    media: { oxyFileId: `synced-media-file-${++file}`, contentType: 'x', sizeBytes: 1000 },
  }));
  mocks.recordAccess.mockReset().mockResolvedValue(true);
  vi.spyOn(actorService, 'getOrFetchActor').mockResolvedValue({
    uri: ACTOR_URI,
    oxyUserId: OWNER,
    followersUrl: `${ACTOR_URI}/followers`,
  } as never);
  mocks.safeFetch.mockImplementation(async (url: string) => {
    const body =
      url === OUTBOX_URL
        ? { type: 'OrderedCollection', totalItems: NOTES.length, first: PAGE_URL }
        : url === PAGE_URL
          ? {
              type: 'OrderedCollectionPage',
              id: PAGE_URL,
              orderedItems: NOTES.map((object) => ({
                id: `${object.id}/activity`,
                type: 'Create',
                actor: ACTOR_URI,
                published: object.published,
                object,
              })),
            }
          : undefined;
    const stream = new PassThrough();
    stream.end(Buffer.from(JSON.stringify(body ?? {})));
    return {
      response: stream,
      status: body ? 200 : 404,
      headers: { 'content-type': 'application/activity+json' },
    };
  });
});

afterEach(async () => {
  vi.restoreAllMocks();
  await getDb()
    .delete(posts)
    .where(like(posts.federationActivityId, `${ACTOR_URI}/%`));
  await clearFederationScope(scope);
});

afterAll(async () => {
  await closePostgres();
});

const edit = () => ({
  id: `${ACTOR_URI}/statuses/photo/updates/1`,
  type: 'Update',
  actor: ACTOR_URI,
  object: {
    ...note('photo', PHOTO_ATTACHMENT),
    content: '<p>The photo, with its caption put right.</p>',
    updated: '2023-04-02T12:00:00Z',
  },
});

describe('the discovery backfill of an account nobody here asked for', () => {
  it('copies every item into Oxy, with what it declares', async () => {
    const media = await sync();

    expect(copied()).toEqual([CLIP, PHOTO, SIGNED, UNSIZED].sort());
    expect(mocks.recordAccess).not.toHaveBeenCalled();
    for (const [id, url] of [
      ['clip', CLIP],
      ['photo', PHOTO],
      ['signed', SIGNED],
      ['unsized', UNSIZED],
    ]) {
      expect(media.get(id)).toMatchObject({ remoteUrl: url, cachedFromFederation: true });
      expect(media.get(id)?.id).toMatch(/^synced-media-file-\d+$/);
    }
    expect(media.get('photo')).toMatchObject({ width: 1200, height: 800, alt: 'A harbour' });
    expect(media.get('clip')).toMatchObject({
      width: 720,
      height: 1280,
      orientation: 'portrait',
      durationSec: 42,
    });
  });

  it('copies the media of its author’s edit too', async () => {
    await sync();
    mocks.persist.mockClear();

    await inboxProcessingService.processInboxActivity(edit(), ACTOR_URI);

    expect(copied()).toEqual([PHOTO]);
    expect((await stored()).get('photo')).toMatchObject({
      remoteUrl: PHOTO,
      cachedFromFederation: true,
    });
  });
});
