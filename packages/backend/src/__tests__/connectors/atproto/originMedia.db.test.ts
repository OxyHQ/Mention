/**
 * Media of Bluesky posts nobody asked for, over real imports (mocked AppView and
 * Oxy upload, real rows). Every post is synthetic.
 */

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { closePostgres, connectPostgres } from '../../../db/postgres';
import {
  clearFederationScope,
  federationScope,
  seedFollow,
  seedPost,
} from '../../helpers/federationFixtures';

const scope = federationScope('atproto-origin-media');

const mocks = vi.hoisted(() => ({ create: vi.fn(), persist: vi.fn(), recordAccess: vi.fn() }));

vi.mock('../../../connectors/atproto/xrpcClient', () => ({ xrpcGet: vi.fn() }));
vi.mock('../../../connectors/atproto/profile.mapper', () => ({
  fetchAndUpsertAtprotoProfile: async (actor: string) => ({
    externalId: actor,
    oxyUserId: scope.user(actor.slice(-30)),
    instanceDomain: 'bsky.social',
  }),
}));
vi.mock('../../../services/serviceRegistry', () => ({
  getPostCreator: () => ({ create: mocks.create }),
  registerPostCreator: vi.fn(),
  registerPostFederator: vi.fn(),
  getPostFederator: vi.fn(),
}));
vi.mock('../../../services/media/mediaCache/cacheWorker', () => ({
  persistRemoteMediaForFederatedOwnerDetailed: mocks.persist,
}));
vi.mock('../../../services/media/mediaCache/cacheStore', () => ({
  recordAccessAndMaybeEnqueue: mocks.recordAccess,
}));
vi.mock('../../../services/media/MediaMetadataService', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../services/media/MediaMetadataService')>()),
  mediaMetadataService: { enrichFromOxy: async (items: unknown) => items },
}));

import { config } from '../../../config';
import { type AtprotoPostView, importPostViews } from '../../../connectors/atproto/post.mapper';
import type { CreatePostParams } from '../../../services/posts/PostCreationService';

const federation = config.federation as { unrequestedMedia: string };
const defaults = { ...federation };

const did = (name: string) => `did:plc:${name.padEnd(24, 'a')}`;
const STRANGER = did('stranger');
const FRIEND = did('friend');
const uriOf = (author: string, rkey: string) => `at://${author}/app.bsky.feed.post/${rkey}`;
const image = (name: string) => `https://cdn.bsky.app/img/feed_fullsize/plain/${name}@jpeg`;

function view(
  author: string,
  rkey: string,
  embed: Record<string, unknown>,
  record: Record<string, unknown> = {},
): AtprotoPostView {
  return {
    uri: uriOf(author, rkey),
    cid: 'cid',
    author: { did: author, handle: 'someone.bsky.social' },
    record: {
      $type: 'app.bsky.feed.post',
      text: 'The tide came in while I was still drawing on the sand.',
      createdAt: '2024-01-01T00:00:00.000Z',
      ...record,
    },
    embed,
  };
}

const pictures = (name: string) => ({
  $type: 'app.bsky.embed.images#view',
  images: [{ fullsize: image(name), alt: name, aspectRatio: { width: 4, height: 3 } }],
});

/** Each created post's first media item, by the post's record key. */
const media = () =>
  new Map(
    mocks.create.mock.calls.map(([params]) => {
      const { federation: provenance, content } = params as CreatePostParams;
      return [provenance?.activityId?.split('/').at(-1) ?? '', content.media?.[0]];
    }),
  );

const page = [
  view(STRANGER, 'stranger', pictures('stranger')),
  view(FRIEND, 'friend', pictures('friend')),
];

beforeAll(async () => {
  await connectPostgres();
});

beforeEach(async () => {
  await clearFederationScope(scope);
  vi.clearAllMocks();
  mocks.persist.mockImplementation(async (url: string) => ({
    ok: true,
    media: { oxyFileId: `file-${url.length}`, contentType: 'image/jpeg', sizeBytes: 10 },
  }));
  mocks.create.mockImplementation(async (params: CreatePostParams) =>
    seedPost(scope, {
      oxyUserId: params.oxyUserId,
      federation: {
        activityId: params.federation?.activityId,
        actorUri: params.federation?.actorUri,
      },
    }),
  );
  await seedFollow(scope, {
    remoteActorUri: FRIEND,
    direction: 'outbound',
    status: 'accepted',
    network: 'atproto',
  });
});

afterEach(() => {
  Object.assign(federation, defaults);
});

afterAll(async () => {
  await clearFederationScope(scope);
  await closePostgres();
});

describe('FEDERATION_UNREQUESTED_MEDIA on a custom feed', () => {
  it('shadow copies every picture', async () => {
    await importPostViews(page, 'custom_feed');

    expect(mocks.persist).toHaveBeenCalledTimes(2);
  });

  it('enforce leaves a stranger’s picture at the origin and copies a followed one', async () => {
    federation.unrequestedMedia = 'enforce';

    await importPostViews(page, 'custom_feed');

    expect(mocks.persist.mock.calls.map(([url]) => url)).toEqual([image('friend')]);
    expect(media().get('stranger')).toMatchObject({
      id: image('stranger'),
      remoteUrl: image('stranger'),
      cachedFromFederation: false,
      width: 4,
      height: 3,
    });
    expect(media().get('friend')).toMatchObject({ cachedFromFederation: true });
  });

  it('enforce leaves the context of a stranger’s post at the origin too', async () => {
    federation.unrequestedMedia = 'enforce';
    // Its own URI: the admission suite, on the same database, stores `did('parent')`'s.
    const parent = view(did('originparent'), 'parent', pictures('parent'));
    const reply = view(STRANGER, 'reply', pictures('reply'), {
      reply: { parent: { uri: parent.uri }, root: { uri: parent.uri } },
    });

    await importPostViews([reply], 'custom_feed', [parent]);

    expect(mocks.persist).not.toHaveBeenCalled();
    expect(media().get('parent')).toMatchObject({ cachedFromFederation: false });
  });

  it('enforce copies what a person asked for', async () => {
    federation.unrequestedMedia = 'enforce';

    await importPostViews(page, 'requested_profile');

    expect(mocks.persist).toHaveBeenCalledTimes(2);
  });
});
