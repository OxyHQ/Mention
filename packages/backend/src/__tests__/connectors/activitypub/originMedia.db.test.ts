/**
 * Media of posts nobody asked for, over real ActivityPub syncs (mocked network
 * and Oxy upload, real rows): who asked decides whether a file is copied or left
 * at its origin. Every note is synthetic.
 */

import { PassThrough } from 'node:stream';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { and, asc, like } from 'drizzle-orm';

import { closePostgres, connectPostgres, getDb } from '../../../db/postgres';
import { posts } from '../../../db/schema/posts';
import { findPostRecords } from '../../../db/posts/postRepository';
import { FeedQueryBuilder } from '../../../utils/feedQueryBuilder';
import {
  clearFederationScope,
  federationScope,
  seedActor,
  seedFollow,
} from '../../helpers/federationFixtures';

const scope = federationScope('origin-media');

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

import { config } from '../../../config';
import { actorService } from '../../../connectors/activitypub/actor.service';
import { inboxProcessingService } from '../../../connectors/activitypub/inbox.service';
import {
  outboxSyncService,
  type OutboxSyncOptions,
} from '../../../connectors/activitypub/outbox.service';
import { isServedFromOriginOnly } from '../../../connectors/shared/originMedia';
import { metrics } from '../../../utils/metrics';

const ACTOR_URI = `${scope.origin}/users/painter`;
const OUTBOX_URL = `${ACTOR_URI}/outbox`;
const PAGE_URL = `${ACTOR_URI}/outbox?page=true`;
const OWNER = scope.user('painter');

const FILES = 'https://files.origin-media.example';
const PHOTO = `${FILES}/photo.jpg`;
const CLIP = `${FILES}/clip.mp4`;
const UNSIZED = `${FILES}/unsized.mp4`;
const SIGNED = `${FILES}/signed.jpg?X-Amz-Expires=300&X-Amz-Signature=abc`;

const federation = config.federation as { importAdmission: string; unrequestedMedia: string };
const defaults = { ...federation };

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

async function sync(options: Partial<OutboxSyncOptions> = {}) {
  await outboxSyncService.syncOutboxPostsDetailed(
    { uri: ACTOR_URI, acct: 'painter@remote.example', outboxUrl: OUTBOX_URL, oxyUserId: OWNER },
    { limit: 40, maxPages: 1, importReason: 'discovery_backfill', ...options },
  );
  return stored();
}

const copied = () => mocks.persist.mock.calls.map(([url]) => url as string).sort();

const counted = () =>
  metrics
    .getSeries('federation_media_hosting_total')
    .map(
      ({ labels, sum }) =>
        `${labels.reason} ${labels.rule} ${labels.media_type} ${labels.copied} ${sum}`,
    )
    .sort();

const copiedBytes = (rule: string) =>
  metrics
    .getSeries('federation_media_hosting_bytes_total')
    .filter(({ labels }) => labels.rule === rule)
    .reduce((total, { sum }) => total + sum, 0);

const follow = () =>
  seedFollow(scope, { remoteActorUri: ACTOR_URI, direction: 'outbound', status: 'accepted' });

/** The stored posts of the actor the Videos lanes admit. */
async function videoLane(): Promise<string[]> {
  const rows = await getDb()
    .select({ activityId: posts.federationActivityId })
    .from(posts)
    .where(
      and(
        FeedQueryBuilder.buildVideosQuery([], { orientation: 'portrait' }),
        like(posts.federationActivityId, `${ACTOR_URI}/%`),
      ),
    );
  return rows.map((row) => row.activityId?.split('/').at(-1) ?? '');
}

beforeAll(async () => {
  await connectPostgres();
});

beforeEach(() => {
  metrics.reset();
  let file = 0;
  mocks.persist.mockReset().mockImplementation(async () => ({
    ok: true,
    media: { oxyFileId: `origin-media-file-${++file}`, contentType: 'x', sizeBytes: 1000 },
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
  Object.assign(federation, defaults);
  await getDb()
    .delete(posts)
    .where(like(posts.federationActivityId, `${ACTOR_URI}/%`));
  await clearFederationScope(scope);
});

afterAll(async () => {
  await closePostgres();
});

describe('FEDERATION_UNREQUESTED_MEDIA on the discovery backfill of a stranger', () => {
  it('ships off: every item is copied', () => {
    expect(defaults.unrequestedMedia).toBe('off');
  });

  it('shadow copies everything, as before, and counts what enforce would not', async () => {
    federation.unrequestedMedia = 'shadow';

    const media = await sync();

    expect(copied()).toEqual([CLIP, PHOTO, SIGNED, UNSIZED].sort());
    expect(media.get('photo')).toMatchObject({ cachedFromFederation: true, remoteUrl: PHOTO });
    expect(counted()).toEqual([
      'discovery_backfill expiring_url image true 1',
      'discovery_backfill unrequested image true 1',
      'discovery_backfill unrequested video true 1',
      'discovery_backfill video_geometry video true 1',
    ]);
    expect(copiedBytes('unrequested')).toBe(2000);
  });

  it('enforce leaves the media at its origin, with what it declares', async () => {
    federation.unrequestedMedia = 'enforce';

    const media = await sync();

    expect(copied()).toEqual([SIGNED, UNSIZED].sort());
    expect(mocks.recordAccess).not.toHaveBeenCalled();
    expect(media.get('photo')).toMatchObject({
      id: PHOTO,
      remoteUrl: PHOTO,
      cachedFromFederation: false,
      width: 1200,
      height: 800,
      alt: 'A harbour',
    });
    expect(media.get('clip')).toMatchObject({
      id: CLIP,
      cachedFromFederation: false,
      width: 720,
      height: 1280,
      orientation: 'portrait',
      durationSec: 42,
    });
    expect(media.get('signed')).toMatchObject({ cachedFromFederation: true });
    expect(media.get('unsized')).toMatchObject({ cachedFromFederation: true });
    expect(counted()).toContain('discovery_backfill unrequested image false 1');
    expect(copiedBytes('unrequested')).toBe(0);
    expect(await videoLane()).toEqual(['clip']);
  });

  it('enforce copies the media of an account a follow is pending for', async () => {
    federation.unrequestedMedia = 'enforce';
    await seedFollow(scope, {
      remoteActorUri: ACTOR_URI,
      direction: 'outbound',
      status: 'pending',
    });

    await sync();

    expect(copied()).toHaveLength(4);
  });

  it('enforce copies what a followed member of a stranger community replies to', async () => {
    federation.unrequestedMedia = 'enforce';
    const member = `${scope.origin}/users/member`;
    const parentUri = `${scope.origin}/users/other/statuses/parent`;
    const parent = {
      ...note('parent', { ...PHOTO_ATTACHMENT, url: `${FILES}/parent.jpg` }),
      id: parentUri,
      attributedTo: `${scope.origin}/users/other`,
    };
    // The community relays its member's reply; neither it nor the parent's author
    // is followed.
    const reply = {
      ...note('reply', { ...PHOTO_ATTACHMENT, url: `${FILES}/reply.jpg` }),
      id: `${member}/statuses/reply`,
      attributedTo: member,
      inReplyTo: parentUri,
    };
    await seedFollow(scope, { remoteActorUri: member, direction: 'outbound', status: 'accepted' });
    await seedActor(scope, { username: 'member', uri: member, oxyUserId: scope.user('member') });
    vi.spyOn(actorService, 'getOrFetchActor').mockImplementation(
      async (uri: string) => ({ uri, oxyUserId: scope.user(uri.split('/').at(-1) ?? '') }) as never,
    );
    mocks.safeFetch.mockImplementation(async (url: string) => {
      const body =
        url === OUTBOX_URL
          ? { type: 'OrderedCollection', totalItems: 1, first: PAGE_URL }
          : url === PAGE_URL
            ? {
                type: 'OrderedCollectionPage',
                id: PAGE_URL,
                orderedItems: [
                  {
                    id: `${ACTOR_URI}/announces/1`,
                    type: 'Announce',
                    actor: ACTOR_URI,
                    object: {
                      id: `${reply.id}/activity`,
                      type: 'Create',
                      actor: member,
                      object: reply,
                    },
                  },
                ],
              }
            : url === parentUri
              ? parent
              : undefined;
      const stream = new PassThrough();
      stream.end(Buffer.from(JSON.stringify(body ?? {})));
      return {
        response: stream,
        status: body ? 200 : 404,
        headers: { 'content-type': 'application/activity+json' },
      };
    });

    await sync();

    expect(copied()).toEqual([`${FILES}/parent.jpg`, `${FILES}/reply.jpg`]);
    await getDb()
      .delete(posts)
      .where(like(posts.federationActivityId, `${scope.origin}/%`));
  });

  it('enforce copies a followed account’s media', async () => {
    federation.unrequestedMedia = 'enforce';
    await follow();

    const media = await sync();

    expect(copied()).toHaveLength(4);
    expect(media.get('photo')).toMatchObject({ cachedFromFederation: true });
    expect(counted().every((line) => line.startsWith('requested requested '))).toBe(true);
  });

  it('enforce copies the media of a profile somebody signed in opened', async () => {
    federation.unrequestedMedia = 'enforce';

    await sync({ importReason: 'requested_profile' });

    expect(copied()).toHaveLength(4);
  });

  it('enforce leaves a signed-out profile view’s media at the origin', async () => {
    federation.unrequestedMedia = 'enforce';

    await sync({ importReason: 'requested_profile', anonymousViewer: true });

    expect(copied()).toEqual([SIGNED, UNSIZED].sort());
  });

  it('copies everything while the admission policy, which says who asked, is off', async () => {
    federation.unrequestedMedia = 'enforce';
    federation.importAdmission = 'off';

    await sync();

    expect(copied()).toHaveLength(4);
  });

  it('off copies everything and counts nothing', async () => {
    federation.unrequestedMedia = 'off';

    await sync();

    expect(copied()).toHaveLength(4);
    expect(counted()).toEqual([]);
  });
});

describe('media left at the origin, afterwards', () => {
  beforeEach(() => {
    federation.unrequestedMedia = 'enforce';
  });

  it('is the proxy’s to copy once a follow is asked for, accepted or not', async () => {
    await sync();

    await seedFollow(scope, {
      remoteActorUri: ACTOR_URI,
      direction: 'outbound',
      status: 'pending',
    });

    expect(await isServedFromOriginOnly(PHOTO)).toBe(false);
  });

  it('is released once a signed-in person opens the profile', async () => {
    await sync();
    expect(await isServedFromOriginOnly(PHOTO)).toBe(true);

    // A signed-out view asks for nothing.
    await sync({ importReason: 'requested_profile', anonymousViewer: true });
    expect(await isServedFromOriginOnly(PHOTO)).toBe(true);

    await sync({ importReason: 'requested_profile' });

    expect(await isServedFromOriginOnly(PHOTO)).toBe(false);
    const photo = (await stored()).get('photo');
    expect(photo).toMatchObject({ id: PHOTO, remoteUrl: PHOTO });
    expect(photo?.cachedFromFederation).toBeUndefined();
    // What was hosted stays hosted.
    expect((await stored()).get('signed')).toMatchObject({ cachedFromFederation: true });
  });

  it('is not for the proxy to copy until the author is followed', async () => {
    await sync();

    expect(await isServedFromOriginOnly(PHOTO)).toBe(true);
    // Hosted, and a URL no post holds: the proxy treats them as before.
    expect(await isServedFromOriginOnly(UNSIZED)).toBe(false);
    expect(await isServedFromOriginOnly(`${FILES}/unknown.jpg`)).toBe(false);

    await follow();

    expect(await isServedFromOriginOnly(PHOTO)).toBe(false);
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

  it('stays there when its author edits the post', async () => {
    await sync();
    mocks.persist.mockClear();

    await inboxProcessingService.processInboxActivity(edit(), ACTOR_URI);

    expect(mocks.persist).not.toHaveBeenCalled();
    expect((await stored()).get('photo')).toMatchObject({ id: PHOTO, cachedFromFederation: false });
  });

  it('is copied by an edit once the author is followed', async () => {
    await sync();
    await follow();
    mocks.persist.mockClear();

    await inboxProcessingService.processInboxActivity(edit(), ACTOR_URI);

    expect(copied()).toEqual([PHOTO]);
    expect((await stored()).get('photo')).toMatchObject({ cachedFromFederation: true });
  });
});
