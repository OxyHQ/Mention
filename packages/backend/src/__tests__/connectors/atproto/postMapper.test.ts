import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { eq } from 'drizzle-orm';
import { closePostgres, connectPostgres, getDb } from '../../../db/postgres';
import { posts } from '../../../db/schema/posts';
import {
  clearFederationScope,
  federationScope,
  seedActor,
  seedPost,
} from '../../../__tests__/helpers/federationFixtures';

const scope = federationScope('atproto-post-mapper');

/**
 * atproto post mapping + import.
 *
 *  - `mapPostViewToNormalizedPost`: `app.bsky.feed.post` PostView → normalized
 *    post (AT-URI provenance, bsky.app web URL, reply parent, embed media and
 *    link cards, richtext hashtags, langs, adult labels), with the actor-match
 *    guard.
 *  - `importAuthorFeed`: getAuthorFeed → the posts replied to and quoted first →
 *    dedup on the AT-URI → import the new posts via `getPostCreator().create`,
 *    and reposts as boosts. The XRPC fetch, the post creator, and media
 *    materialization are mocked.
 *
 * The POSTS are real. Batch 7 moved the dedup query and the thread/quote
 * resolution to Postgres, so the `Post.find` mock — and the `select(fields)`
 * branch that answered the two of them differently — stopped intercepting
 * anything: nothing was ever seen as already-imported, and no parent or quoted
 * post ever resolved. A row states the same fact without the suite having to
 * model which projection the production code asked for, which was itself a
 * standing invitation to drift.
 */

const mocks = vi.hoisted(() => ({
  xrpcGet: vi.fn(),
  create: vi.fn(),
  materialize: vi.fn(),
  fetchProfile: vi.fn(),
}));

vi.mock('../../../connectors/atproto/xrpcClient', () => ({ xrpcGet: mocks.xrpcGet }));

// Mention resolution goes through the atproto profile path; mocked so the mapper's
// mention/quote/reply resolution never reaches the heavy identity chain.
vi.mock('../../../connectors/atproto/profile.mapper', () => ({
  fetchAndUpsertAtprotoProfile: mocks.fetchProfile,
}));

vi.mock('../../../services/serviceRegistry', () => ({
  getPostCreator: () => ({ create: mocks.create }),
  registerPostCreator: vi.fn(),
  registerPostFederator: vi.fn(),
  getPostFederator: vi.fn(),
}));

vi.mock('../../../connectors/shared/federatedMedia', () => ({
  materializeFederatedMedia: mocks.materialize,
}));

// A stored card is also pushed to Clarity (the dual write), off the import's path: Clarity is this test's boundary.
vi.mock('../../../utils/clarityClient', () => ({
  getClarityClient: async () => ({
    observeDocument: async () => ({ id: 'observation-1' }),
    deleteObservation: async () => undefined,
  }),
}));

import {
  importAuthorFeed,
  importPostsByUri,
  importPostViews,
  mapPostViewToNormalizedPost,
} from '../../../connectors/atproto/post.mapper';
import { findPostLinkPreviews } from '../../../db/posts/postLinkPreviewRepository';
import { ownBlueskyAccounts } from '../../../connectors/atproto/ownAccounts';
import { atprotoAccounts, atprotoRecords } from '../../../db/schema/atproto';
import type { NormalizedExternalActor } from '@oxy.so/federation';
import type { CreatePostParams } from '../../../services/posts/PostCreationService';

const DID = 'did:plc:ewvi7nxzyoun6zhxrhs64oiz';

function atUri(rkey: string): string {
  return `at://${DID}/app.bsky.feed.post/${rkey}`;
}

function postView(
  rkey: string,
  text: string,
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    uri: atUri(rkey),
    cid: 'cid',
    author: { did: DID, handle: 'alice.bsky.social' },
    record: {
      $type: 'app.bsky.feed.post',
      text,
      createdAt: '2024-01-01T00:00:00.000Z',
      ...(extra.record as Record<string, unknown> | undefined),
    },
    embed: extra.embed,
    indexedAt: '2024-01-01T00:00:00.000Z',
  };
}

const ACTOR: NormalizedExternalActor = {
  network: 'atproto',
  externalId: DID,
  handle: 'alice.bsky.social',
  federatedUsername: 'alice@bsky.social',
  instanceDomain: 'bsky.social',
  oxyUserId: 'oxy-alice',
};

/** The post creator, storing a REAL row so later links and cards resolve against it. */
function storeCreatedPosts(): void {
  mocks.create.mockImplementation(async (params: CreatePostParams) =>
    seedPost(scope, {
      oxyUserId: params.oxyUserId,
      federation: {
        activityId: params.federation.activityId,
        actorUri: params.federation.actorUri,
      },
      parentPostId: params.parentPostId ?? null,
      threadId: params.threadId ?? null,
      quoteOf: params.quoteOf ?? null,
      boostOf: params.boostOf ?? null,
    }),
  );
}

/** The local id of the stored post carrying `activityId`. */
async function postIdOf(activityId: string): Promise<string | undefined> {
  const [row] = await getDb()
    .select({ id: posts.id })
    .from(posts)
    .where(eq(posts.federationActivityId, activityId));
  return row?.id;
}

beforeEach(async () => {
  await clearFederationScope(scope);
  vi.clearAllMocks();
  mocks.create.mockResolvedValue({ _id: 'created1' });
  mocks.materialize.mockImplementation(async (media: unknown, attachments: unknown) => ({
    media,
    attachments,
  }));
  mocks.fetchProfile.mockResolvedValue(null);
});

describe('mapPostViewToNormalizedPost', () => {
  it('maps a feed post to the normalized provenance shape', () => {
    const post = mapPostViewToNormalizedPost(postView('abc', 'hello bluesky'), DID);

    expect(post).toMatchObject({
      network: 'atproto',
      activityId: atUri('abc'),
      actorUri: DID,
      url: 'https://bsky.app/profile/alice.bsky.social/post/abc',
      text: 'hello bluesky',
    });
  });

  it('extracts reply parent, langs, hashtags, image media and adult labels', () => {
    const post = mapPostViewToNormalizedPost(
      postView('rich', 'tagged', {
        record: {
          $type: 'app.bsky.feed.post',
          text: 'tagged',
          createdAt: '2024-01-01T00:00:00.000Z',
          reply: { parent: { uri: 'at://did:plc:other/app.bsky.feed.post/parent' } },
          langs: ['en-US', 'es'],
          tags: ['atproto'],
          facets: [{ features: [{ $type: 'app.bsky.richtext.facet#tag', tag: '#bluesky' }] }],
          labels: { values: [{ val: 'porn' }] },
        },
        embed: {
          $type: 'app.bsky.embed.images#view',
          images: [{ thumb: 'https://cdn/thumb.jpg', fullsize: 'https://cdn/full.jpg', alt: 'a' }],
        },
      }),
      DID,
    );

    expect(post?.inReplyTo).toBe('at://did:plc:other/app.bsky.feed.post/parent');
    expect(post?.language).toBe('en');
    expect(post?.languages).toEqual(['en', 'es']);
    expect(post?.hashtags).toEqual(expect.arrayContaining(['atproto', 'bluesky']));
    expect(post?.sensitive).toBe(true);
    expect(post?.media).toEqual([
      { id: 'https://cdn/full.jpg', type: 'image', remoteUrl: 'https://cdn/full.jpg', alt: 'a' },
    ]);
  });

  it('splits a Bluesky tag that runs several hashtags together, as each # starts its own', () => {
    // Bluesky's composer makes one facet from `#` to the next space: `#pencilsketch#artmoots` is the tag
    // `pencilsketch#artmoots`, which was stored, searched and shown as one glued tag.
    const post = mapPostViewToNormalizedPost(
      postView('glued', '#PencilSketch#artmoots #Sketchbook', {
        record: {
          $type: 'app.bsky.feed.post',
          text: '#PencilSketch#artmoots #Sketchbook',
          createdAt: '2024-01-01T00:00:00.000Z',
          tags: ['teamdzzed#animeart'],
          facets: [
            { features: [{ $type: 'app.bsky.richtext.facet#tag', tag: 'PencilSketch#artmoots' }] },
            { features: [{ $type: 'app.bsky.richtext.facet#tag', tag: '#Sketchbook' }] },
            { features: [{ $type: 'app.bsky.richtext.facet#tag', tag: '##' }] },
          ],
        },
      }),
      DID,
    );
    expect([...(post?.hashtags ?? [])].sort()).toEqual([
      'animeart',
      'artmoots',
      'pencilsketch',
      'sketchbook',
      'teamdzzed',
    ]);
  });

  it('normalizes the whitespace of the post body, keeping the author’s paragraphs', () => {
    // Bluesky text is third-party text and used to be stored with zero trimming.
    // The author's blank line survives; the trailing spaces and the extra blank
    // lines do not (the client renders them verbatim).
    const post = mapPostViewToNormalizedPost(
      postView('ws', '  uno   \r\n\r\n\r\n\r\n  dos  '),
      DID,
    );
    expect(post?.text).toBe('uno\n\ndos');
  });

  it('normalizes image alt text to a single line', () => {
    const post = mapPostViewToNormalizedPost(
      postView('alt', 'con imagen', {
        embed: {
          $type: 'app.bsky.embed.images#view',
          images: [
            { fullsize: 'https://cdn/full.jpg', alt: '  un gato\n  en una caja  ' },
            { fullsize: 'https://cdn/blank.jpg', alt: '   \n  ' },
          ],
        },
      }),
      DID,
    );

    expect(post?.media?.[0].alt).toBe('un gato en una caja');
    // A whitespace-only alt is not alt text: the field is omitted.
    expect(post?.media?.[1].alt).toBeUndefined();
  });

  it('maps a video to its blob on the PDS with its alt, never the HLS manifest', () => {
    const view = postView('vid', 'a video', {
      embed: {
        $type: 'app.bsky.embed.video#view',
        cid: 'bafyvideo',
        playlist: 'https://video.bsky.app/watch/x/playlist.m3u8',
        thumbnail: 'https://video.bsky.app/watch/x/thumbnail.jpg',
        alt: ' a cat \n on a box ',
      },
    });
    const blob = `https://pds.example/xrpc/com.atproto.sync.getBlob?did=${encodeURIComponent(DID)}&cid=bafyvideo`;

    expect(mapPostViewToNormalizedPost(view, DID, new Map(), 'https://pds.example')?.media).toEqual(
      [{ id: blob, type: 'video', remoteUrl: blob, alt: 'a cat on a box' }],
    );
    // No PDS, nothing playable: the poster is kept, as the image it is.
    expect(mapPostViewToNormalizedPost(view, DID)?.media).toEqual([
      {
        id: 'https://video.bsky.app/watch/x/thumbnail.jpg',
        type: 'image',
        remoteUrl: 'https://video.bsky.app/watch/x/thumbnail.jpg',
        alt: 'a cat on a box',
      },
    ]);
  });

  it('maps a GIF from the picker (an external embed) to an image with its alt', () => {
    const gif = 'https://media.tenor.com/abc/cat.gif?hh=200&ww=400';
    const post = mapPostViewToNormalizedPost(
      postView('gif', '', {
        embed: {
          $type: 'app.bsky.embed.external#view',
          external: { uri: gif, title: 'Cat GIF', description: 'Alt: a dancing cat' },
        },
      }),
      DID,
    );
    expect(post?.media).toEqual([
      {
        id: gif,
        type: 'image',
        remoteUrl: gif,
        alt: 'a dancing cat',
        width: 400,
        height: 200,
        orientation: 'landscape',
        aspectRatio: 2,
      },
    ]);
    expect(post?.linkPreview).toBeUndefined();
  });

  it('flips sensitive on an adult label from the author or Bluesky moderation, not another labeler', () => {
    const labelled = (src: string) =>
      mapPostViewToNormalizedPost(
        { ...postView('lab', 'labelled'), labels: [{ src, val: 'porn' }] },
        DID,
      )?.sensitive;
    expect(labelled('did:plc:ar7c4by46qjdydhdevvrndac')).toBe(true);
    expect(labelled(DID)).toBe(true);
    expect(labelled('did:plc:somelabeler0000000000000')).toBe(false);
  });

  it('replaces a #link facet display text with the full URL (byte-indexed)', () => {
    // Bluesky stores the truncated display URL in `text` but the FULL url in the
    // facet feature — the Gothamist bug. The facet byte range covers the display.
    const text = 'Read gothamist.com/news/lo…'; // '…' is a 3-byte UTF-8 char
    const byteEnd = Buffer.byteLength(text, 'utf8');
    const post = mapPostViewToNormalizedPost(
      postView('lnk', text, {
        record: {
          facets: [
            {
              index: { byteStart: 5, byteEnd },
              features: [
                {
                  $type: 'app.bsky.richtext.facet#link',
                  uri: 'https://gothamist.com/news/long-article',
                },
              ],
            },
          ],
        },
      }),
      DID,
    );
    expect(post?.text).toBe('Read https://gothamist.com/news/long-article');
  });

  it("turns a #link facet to a profile we hold into that account's mention", () => {
    const uri = 'https://www.instagram.com/nasa';
    const text = 'watch instagram.com/nasa';
    const post = mapPostViewToNormalizedPost(
      postView('profilelink', text, {
        record: {
          facets: [
            {
              index: { byteStart: 6, byteEnd: Buffer.byteLength(text, 'utf8') },
              features: [{ $type: 'app.bsky.richtext.facet#link', uri }],
            },
          ],
        },
      }),
      DID,
      new Map([[uri, 'oxy-nasa']]),
    );
    expect(post?.text).toBe('watch [mention:oxy-nasa]');
    expect(post?.mentions).toEqual(['oxy-nasa']);
  });

  it('handles multiple #link facets with a multibyte emoji before them', () => {
    // '👋' is 4 UTF-8 bytes: a JS-string (UTF-16) index would mis-target the facet.
    const text = '👋 foo.co and bar.co';
    const post = mapPostViewToNormalizedPost(
      postView('multi', text, {
        record: {
          facets: [
            {
              index: { byteStart: 5, byteEnd: 11 }, // 'foo.co'
              features: [{ $type: 'app.bsky.richtext.facet#link', uri: 'https://foo.co/full' }],
            },
            {
              index: { byteStart: 16, byteEnd: 22 }, // 'bar.co'
              features: [{ $type: 'app.bsky.richtext.facet#link', uri: 'https://bar.co/full' }],
            },
          ],
        },
      }),
      DID,
    );
    expect(post?.text).toBe('👋 https://foo.co/full and https://bar.co/full');
  });

  it('replaces a resolved #mention facet with a [mention:<id>] placeholder and collects it', () => {
    const MENTION_DID = 'did:plc:bob00000000000000000000';
    const post = mapPostViewToNormalizedPost(
      postView('mp', 'hi @bob.bsky.social!', {
        record: {
          facets: [
            {
              index: { byteStart: 3, byteEnd: 19 }, // '@bob.bsky.social'
              features: [{ $type: 'app.bsky.richtext.facet#mention', did: MENTION_DID }],
            },
          ],
        },
      }),
      DID,
      new Map([[MENTION_DID, 'oxy-bob']]),
    );
    expect(post?.text).toBe('hi [mention:oxy-bob]!');
    expect(post?.mentions).toEqual(['oxy-bob']);
  });

  it('leaves an unresolved #mention as bare @handle text (no placeholder, no mentions)', () => {
    const post = mapPostViewToNormalizedPost(
      postView('um', 'hi @ghost.bsky.social!', {
        record: {
          facets: [
            {
              index: { byteStart: 3, byteEnd: 21 }, // '@ghost.bsky.social'
              features: [
                {
                  $type: 'app.bsky.richtext.facet#mention',
                  did: 'did:plc:ghost0000000000000000000',
                },
              ],
            },
          ],
        },
      }),
      DID,
      new Map(), // nothing resolved
    );
    expect(post?.text).toBe('hi @ghost.bsky.social!');
    expect(post?.mentions).toBeUndefined();
  });

  it('maps an embedded record#view quote to quotedUri', () => {
    const QUOTED_URI = 'at://did:plc:q/app.bsky.feed.post/qk';
    const post = mapPostViewToNormalizedPost(
      postView('q', 'nice', {
        embed: {
          $type: 'app.bsky.embed.record#view',
          record: { $type: 'app.bsky.embed.record#viewRecord', uri: QUOTED_URI },
        },
      }),
      DID,
    );
    expect(post?.quotedUri).toBe(QUOTED_URI);
  });

  it('maps a recordWithMedia#view quote to quotedUri and keeps the media', () => {
    const QUOTED_URI = 'at://did:plc:q/app.bsky.feed.post/qk';
    const post = mapPostViewToNormalizedPost(
      postView('qm', 'nice pic', {
        embed: {
          $type: 'app.bsky.embed.recordWithMedia#view',
          record: {
            $type: 'app.bsky.embed.record#view',
            record: { $type: 'app.bsky.embed.record#viewRecord', uri: QUOTED_URI },
          },
          media: {
            $type: 'app.bsky.embed.images#view',
            images: [{ fullsize: 'https://cdn/q.jpg', alt: 'pic' }],
          },
        },
      }),
      DID,
    );
    expect(post?.quotedUri).toBe(QUOTED_URI);
    expect(post?.media).toEqual([
      { id: 'https://cdn/q.jpg', type: 'image', remoteUrl: 'https://cdn/q.jpg', alt: 'pic' },
    ]);
  });

  it('keeps the quote of an unhydrated (blocked) post, never one its author detached', () => {
    const QUOTED_URI = 'at://did:plc:q/app.bsky.feed.post/qk';
    const quoting = (stub: string) =>
      mapPostViewToNormalizedPost(
        postView('qb', 'look', {
          record: { embed: { $type: 'app.bsky.embed.record', record: { uri: QUOTED_URI } } },
          embed: {
            $type: 'app.bsky.embed.record#view',
            record: { $type: stub, uri: QUOTED_URI },
          },
        }),
        DID,
      );
    expect(quoting('app.bsky.embed.record#viewBlocked')?.quotedUri).toBe(QUOTED_URI);
    expect(quoting('app.bsky.embed.record#viewDetached')?.quotedUri).toBeUndefined();
  });

  it('rejects a non-feed-post record, a wrong author, and a non-AT-URI', () => {
    // Wrong collection (a like, not a post).
    expect(
      mapPostViewToNormalizedPost(
        {
          uri: `at://${DID}/app.bsky.feed.like/x`,
          author: { did: DID },
          record: { $type: 'app.bsky.feed.like' },
        },
        DID,
      ),
    ).toBeNull();
    // Author does not match the synced actor.
    expect(
      mapPostViewToNormalizedPost(postView('x', 'forged'), 'did:plc:someoneelse000000000000'),
    ).toBeNull();
    // Not an AT-URI.
    expect(
      mapPostViewToNormalizedPost({ uri: 'https://bsky.app/x', author: { did: DID } }, DID),
    ).toBeNull();
  });
});

describe('importAuthorFeed', () => {
  it('imports new posts and dedups on the AT-URI', async () => {
    mocks.xrpcGet.mockResolvedValue({
      cursor: 'next-cursor',
      feed: [
        { post: postView('a', 'fresh post') },
        // Already imported (returned by the dedup query) — skipped.
        { post: postView('c', 'already here') },
      ],
    });
    // 'c' is ALREADY IMPORTED — a real row carrying its AT-URI, which is what
    // the dedup query matches on.
    await seedPost(scope, { federation: { activityId: atUri('c'), actorUri: DID } });

    const result = await importAuthorFeed(ACTOR);

    expect(result.cursor).toBe('next-cursor');
    expect(result.posts.map((p) => p.activityId)).toEqual([atUri('a')]);
    // Exactly one create (post 'a'); 'c' skipped (dedup).
    expect(mocks.create).toHaveBeenCalledTimes(1);
    expect(mocks.create).toHaveBeenCalledWith(
      expect.objectContaining({
        oxyUserId: 'oxy-alice',
        federation: expect.objectContaining({ activityId: atUri('a'), actorUri: DID }),
        visibility: 'public',
        // The imported post is stamped with the actor's INSTANCE domain
        // (`bsky.social`), not the bare full handle (`alice.bsky.social`),
        // matching the AP `Post.instanceDomain = actor host` convention.
        instanceDomain: 'bsky.social',
        skipNotifications: true,
        skipSocketEmit: true,
        skipFederationDelivery: true,
        createdAt: new Date('2024-01-01T00:00:00.000Z'),
      }),
    );
    // Media materialization ran for the imported post, scoped to the resolved
    // Oxy owner — so its remote bsky CDN media mirrors into Oxy S3 (not proxied).
    expect(mocks.materialize).toHaveBeenCalledTimes(1);
    expect(mocks.materialize).toHaveBeenCalledWith(
      expect.any(Array),
      expect.any(Array),
      'oxy-alice',
      expect.objectContaining({ activityId: atUri('a'), actorUri: DID }),
    );
  });

  it("mirrors the author's pinned post (reasonPin), and clears it once unpinned", async () => {
    const pinnedAt = (id: string) =>
      getDb()
        .select({ pinned: posts.metadataIsPinned })
        .from(posts)
        .where(eq(posts.id, id))
        .then(([row]) => row?.pinned);
    const old = await seedPost(scope, {
      oxyUserId: 'oxy-alice',
      metadata: { isPinned: true },
      federation: { activityId: atUri('old'), actorUri: DID },
    });
    const pin = await seedPost(scope, {
      oxyUserId: 'oxy-alice',
      federation: { activityId: atUri('pin'), actorUri: DID },
    });
    mocks.xrpcGet.mockResolvedValue({
      feed: [
        { post: postView('pin', 'pinned'), reason: { $type: 'app.bsky.feed.defs#reasonPin' } },
      ],
    });

    await importAuthorFeed(ACTOR);
    expect(mocks.xrpcGet).toHaveBeenCalledWith(
      'public.api.bsky.app',
      'app.bsky.feed.getAuthorFeed',
      expect.objectContaining({ includePins: true }),
    );
    expect([await pinnedAt(pin.id), await pinnedAt(old.id)]).toEqual([true, false]);

    mocks.xrpcGet.mockResolvedValue({ feed: [{ post: postView('pin', 'pinned') }] });
    await importAuthorFeed(ACTOR);
    expect(await pinnedAt(pin.id)).toBe(false);
  });

  it('returns empty without creating when the actor has no resolved Oxy user', async () => {
    const result = await importAuthorFeed({ ...ACTOR, oxyUserId: undefined });
    expect(result.posts).toEqual([]);
    expect(mocks.xrpcGet).not.toHaveBeenCalled();
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it('stamps parentPostId + threadId when the reply parent is imported locally', async () => {
    const PARENT_URI = 'at://did:plc:parent/app.bsky.feed.post/root';
    mocks.xrpcGet.mockResolvedValue({
      feed: [
        {
          post: postView('reply', 'a reply', {
            record: { reply: { parent: { uri: PARENT_URI } } },
          }),
        },
      ],
    });
    // The parent is a REAL imported post that already sits in a thread, so
    // `threadId` is inherited from it rather than falling back to its own id —
    // the branch the old mock hard-coded, and the one a mis-stamped reply would
    // silently take.
    const root = await seedPost(scope, {
      federation: { activityId: 'at://did:plc:parent/app.bsky.feed.post/thread-root' },
    });
    const parent = await seedPost(scope, {
      federation: { activityId: PARENT_URI, actorUri: 'did:plc:parent' },
      threadId: root.id,
    });

    await importAuthorFeed(ACTOR);

    expect(mocks.create).toHaveBeenCalledWith(
      expect.objectContaining({
        federation: expect.objectContaining({ inReplyTo: PARENT_URI }),
        parentPostId: parent.id,
        threadId: root.id,
      }),
    );
  });

  it('resolves an embedded quote to a local quoteOf when the quoted post is imported', async () => {
    const QUOTED_URI = 'at://did:plc:quoted/app.bsky.feed.post/qkey';
    mocks.xrpcGet.mockResolvedValue({
      feed: [
        {
          post: postView('quoter', 'check this', {
            embed: {
              $type: 'app.bsky.embed.record#view',
              record: { $type: 'app.bsky.embed.record#viewRecord', uri: QUOTED_URI },
            },
          }),
        },
      ],
    });
    const quoted = await seedPost(scope, {
      federation: { activityId: QUOTED_URI, actorUri: 'did:plc:quoted' },
    });

    await importAuthorFeed(ACTOR);

    expect(mocks.create).toHaveBeenCalledWith(expect.objectContaining({ quoteOf: quoted.id }));
  });

  it('imports the posts a reply answers and quotes first, so all three links resolve', async () => {
    const OTHER = 'did:plc:other0000000000000000000';
    const otherUri = (rkey: string) => `at://${OTHER}/app.bsky.feed.post/${rkey}`;
    const rootRef = { uri: otherUri('root') };
    mocks.fetchProfile.mockResolvedValue(makeActor(OTHER, 'o.bsky.social', 'oxy-other'));
    storeCreatedPosts();
    mocks.xrpcGet.mockResolvedValue({
      feed: [
        {
          post: postView('reply', 'agreed', {
            record: { reply: { root: rootRef, parent: { uri: otherUri('parent') } } },
            embed: {
              $type: 'app.bsky.embed.record#view',
              record: {
                $type: 'app.bsky.embed.record#viewRecord',
                uri: otherUri('quoted'),
                author: { did: OTHER, handle: 'o.bsky.social' },
                value: { $type: 'app.bsky.feed.post', text: 'quoted' },
              },
            },
          }),
          reply: {
            root: viewBy(OTHER, 'o.bsky.social', 'root', 'the root'),
            parent: {
              ...viewBy(OTHER, 'o.bsky.social', 'parent', 'the parent'),
              record: {
                $type: 'app.bsky.feed.post',
                text: 'the parent',
                reply: { root: rootRef, parent: rootRef },
              },
            },
          },
        },
      ],
    });

    await importAuthorFeed(ACTOR);

    const [rootId, parentId, quotedId] = await Promise.all(
      ['root', 'parent', 'quoted'].map((rkey) => postIdOf(otherUri(rkey))),
    );
    expect([rootId, parentId, quotedId].every(Boolean)).toBe(true);
    expect(mocks.create.mock.calls.at(-1)?.[0]).toMatchObject({
      oxyUserId: 'oxy-alice',
      parentPostId: parentId,
      threadId: rootId,
      quoteOf: quotedId,
    });
  });

  it('imports a repost as a boost of the reposted original', async () => {
    const OTHER = 'did:plc:other0000000000000000000';
    const REPOST_URI = `at://${DID}/app.bsky.feed.repost/r1`;
    mocks.fetchProfile.mockResolvedValue(makeActor(OTHER, 'o.bsky.social', 'oxy-other'));
    storeCreatedPosts();
    mocks.xrpcGet.mockResolvedValue({
      feed: [
        {
          post: viewBy(OTHER, 'o.bsky.social', 'orig', 'worth sharing'),
          reason: {
            $type: 'app.bsky.feed.defs#reasonRepost',
            by: { did: DID, handle: 'alice.bsky.social' },
            uri: REPOST_URI,
            indexedAt: '2024-02-01T00:00:00.000Z',
          },
        },
      ],
    });

    await importAuthorFeed(ACTOR);

    expect(mocks.create).toHaveBeenLastCalledWith(
      expect.objectContaining({
        oxyUserId: 'oxy-alice',
        boostOf: await postIdOf(`at://${OTHER}/app.bsky.feed.post/orig`),
        federation: expect.objectContaining({ activityId: REPOST_URI, actorUri: DID }),
        createdAt: new Date('2024-02-01T00:00:00.000Z'),
      }),
    );
  });

  it("stores an external embed's link and card beside the imported post", async () => {
    storeCreatedPosts();
    mocks.xrpcGet.mockResolvedValue({
      feed: [
        {
          post: postView('card', 'worth a read', {
            embed: {
              $type: 'app.bsky.embed.external#view',
              external: {
                uri: 'https://news.example/story',
                title: 'A story',
                description: 'What happened',
                thumb: 'https://cdn.bsky.app/img/thumb.jpg',
              },
            },
          }),
        },
      ],
    });

    await importAuthorFeed(ACTOR);

    expect(mocks.create).toHaveBeenCalledWith(
      expect.objectContaining({
        content: expect.objectContaining({ linkUrl: 'https://news.example/story' }),
      }),
    );
    const postId = (await postIdOf(atUri('card'))) as string;
    expect((await findPostLinkPreviews([postId])).get(postId)).toEqual([
      { url: 'https://news.example/story', title: 'A story', description: 'What happened' },
    ]);
  });

  it('resolves a mention facet (via the synced FederatedActor) into a placeholder + post.mentions', async () => {
    const MENTION_DID = 'did:plc:mentioned00000000000000';
    mocks.xrpcGet.mockResolvedValue({
      feed: [
        {
          post: postView('m', 'hi @bob.bsky.social!', {
            record: {
              facets: [
                {
                  index: { byteStart: 3, byteEnd: 19 },
                  features: [{ $type: 'app.bsky.richtext.facet#mention', did: MENTION_DID }],
                },
              ],
            },
          }),
        },
      ],
    });
    // The mentioned DID is already a synced actor → resolved from the stored row
    // (no network fetch through `fetchAndUpsertAtprotoProfile`).
    await seedActor(scope, {
      uri: MENTION_DID,
      protocol: 'atproto',
      username: 'bob',
      acct: 'bob.bsky.social',
      domain: 'bsky.social',
      oxyUserId: 'oxy-bob',
    });

    await importAuthorFeed(ACTOR);

    expect(mocks.fetchProfile).not.toHaveBeenCalled();
    expect(mocks.create).toHaveBeenCalledWith(
      expect.objectContaining({
        mentions: ['oxy-bob'],
        content: expect.objectContaining({ text: 'hi [mention:oxy-bob]!' }),
      }),
    );
  });
});

/**
 * The MULTI-AUTHOR import path used by a feed generator's `getFeed` output. Unlike
 * `importAuthorFeed` (single actor), each post's author is resolved independently to
 * its federated Oxy user, and the returned AT-URIs preserve the generator's ranking.
 */
function makeActor(did: string, handle: string, oxyUserId: string): NormalizedExternalActor {
  return {
    network: 'atproto',
    externalId: did,
    handle,
    federatedUsername: `${handle}@bsky.social`,
    instanceDomain: 'bsky.social',
    oxyUserId,
  };
}

/** A feed PostView authored by an arbitrary DID (a generator mixes authors). */
function viewBy(
  authorDid: string,
  handle: string,
  rkey: string,
  text: string,
): Record<string, unknown> {
  return {
    uri: `at://${authorDid}/app.bsky.feed.post/${rkey}`,
    cid: 'cid',
    author: { did: authorDid, handle },
    record: { $type: 'app.bsky.feed.post', text, createdAt: '2024-01-01T00:00:00.000Z' },
    indexedAt: '2024-01-01T00:00:00.000Z',
  };
}

describe('importPostViews', () => {
  const DID1 = 'did:plc:author1000000000000000';
  const DID2 = 'did:plc:author2000000000000000';
  const uri1 = `at://${DID1}/app.bsky.feed.post/p1`;
  const uri2 = `at://${DID2}/app.bsky.feed.post/p2`;
  const uri3 = `at://${DID1}/app.bsky.feed.post/p3`;

  it('resolves each distinct author, imports the new posts, and returns local URIs in ranking order', async () => {
    mocks.fetchProfile.mockImplementation(async (actor: string) => {
      if (actor === DID1) return makeActor(DID1, 'a1.bsky.social', 'oxy-a1');
      if (actor === DID2) return makeActor(DID2, 'a2.bsky.social', 'oxy-a2');
      return null;
    });
    // `uri3` was already imported → the dedup query finds its row → not
    // re-created, but still returned in order (it has a local post).
    await seedPost(scope, { federation: { activityId: uri3, actorUri: DID1 } });

    const uris = await importPostViews([
      viewBy(DID1, 'a1.bsky.social', 'p1', 'from a1'),
      viewBy(DID2, 'a2.bsky.social', 'p2', 'from a2'),
      viewBy(DID1, 'a1.bsky.social', 'p3', 'also a1'),
    ]);

    // Every mapped URI returned in the generator's ranking (input) order.
    expect(uris).toEqual([uri1, uri2, uri3]);
    // Each DISTINCT author resolved once (deduped set).
    expect(mocks.fetchProfile).toHaveBeenCalledTimes(2);
    // Only the two NEW posts are created (uri3 was deduped), each stamped with ITS
    // OWN author's Oxy user — proving per-post ownership, not a single actor.
    expect(mocks.create).toHaveBeenCalledTimes(2);
    expect(mocks.create.mock.calls.map((call) => call[0].oxyUserId)).toEqual(['oxy-a1', 'oxy-a2']);
    expect(mocks.create.mock.calls[0][0].federation.activityId).toBe(uri1);
    expect(mocks.create.mock.calls[1][0].federation.activityId).toBe(uri2);
  });

  it('skips a post whose author cannot be resolved to an Oxy user (no orphan)', async () => {
    const GOOD = 'did:plc:good0000000000000000000';
    const BAD = 'did:plc:bad00000000000000000000';
    mocks.fetchProfile.mockImplementation(async (actor: string) =>
      actor === GOOD ? makeActor(GOOD, 'g.bsky.social', 'oxy-good') : null,
    );

    const uris = await importPostViews([
      viewBy(GOOD, 'g.bsky.social', 'g', 'ok'),
      viewBy(BAD, 'b.bsky.social', 'b', 'orphan'),
    ]);

    expect(uris).toEqual([`at://${GOOD}/app.bsky.feed.post/g`]);
    expect(mocks.create).toHaveBeenCalledTimes(1);
    expect(mocks.create.mock.calls[0][0].oxyUserId).toBe('oxy-good');
  });
});

describe('re-reading posts already stored', () => {
  it('reads no author profile for them', async () => {
    const other = 'did:plc:alreadystored0000000000';
    const uri = `at://${other}/app.bsky.feed.post/kept`;
    await seedPost(scope, { federation: { activityId: uri, actorUri: other } });

    const uris = await importPostViews([viewBy(other, 'o.bsky.social', 'kept', 'kept')]);

    expect(uris).toEqual([uri]);
    expect(mocks.fetchProfile).not.toHaveBeenCalled();
    expect(mocks.create).not.toHaveBeenCalled();
  });
});

/**
 * A record stream names posts by AT-URI only. Each is hydrated through
 * `getPosts` with the posts it replies to, mapped by the one mapper, and
 * attributed to the STORED author without a profile read.
 */
describe('importPostsByUri', () => {
  it('hydrates unstored URIs and their reply parents, then imports through the mapper', async () => {
    storeCreatedPosts();
    await seedActor(scope, {
      uri: DID,
      protocol: 'atproto',
      username: 'alice',
      acct: 'alice.bsky.social',
      domain: 'bsky.social',
      networkAcct: 'alice@bsky.social',
      oxyUserId: 'oxy-alice',
    });
    await seedPost(scope, { federation: { activityId: atUri('stored'), actorUri: DID } });
    const reply = postView('reply', 'a reply', {
      record: { reply: { parent: { uri: atUri('parent') }, root: { uri: atUri('parent') } } },
    });
    mocks.xrpcGet.mockImplementation(async (_host: string, _nsid: string, params) => {
      const uris = (params as { uris: string[] }).uris;
      if (uris.includes(atUri('reply'))) return { posts: [reply] };
      if (uris.includes(atUri('parent'))) return { posts: [postView('parent', 'the parent')] };
      return { posts: [] };
    });

    const created = await importPostsByUri([atUri('reply'), atUri('stored')]);

    expect(created).toEqual({
      created: 1,
      createdUris: [atUri('reply')],
      missed: [],
      unhydrated: [],
    });
    expect(mocks.xrpcGet.mock.calls.map(([, nsid, params]) => [nsid, params])).toEqual([
      ['app.bsky.feed.getPosts', { uris: [atUri('reply')] }],
      ['app.bsky.feed.getPosts', { uris: [atUri('parent')] }],
    ]);
    expect(mocks.fetchProfile).not.toHaveBeenCalled();
    const parentId = await postIdOf(atUri('parent'));
    expect(parentId).toBeDefined();
    expect(mocks.create).toHaveBeenLastCalledWith(
      expect.objectContaining({
        oxyUserId: 'oxy-alice',
        instanceDomain: 'bsky.social',
        parentPostId: parentId,
        federation: expect.objectContaining({ activityId: atUri('reply'), actorUri: DID }),
      }),
    );
  });

  it('names the URIs it could not store', async () => {
    mocks.xrpcGet.mockResolvedValue({ posts: [] });

    await expect(importPostsByUri([atUri('not-indexed-yet')])).resolves.toEqual({
      created: 0,
      createdUris: [],
      missed: [atUri('not-indexed-yet')],
      unhydrated: [atUri('not-indexed-yet')],
    });
  });
});

/**
 * A Bluesky post that replies to, quotes or mentions one of OUR accounts names
 * our record's AT-URI or our DID. The record is the local post Mention published
 * (`atproto_records`), and the DID is the local user: neither is read from the
 * AppView nor minted as a remote copy.
 */
describe('our own accounts', () => {
  const OWN_DID = 'did:plc:ownaccountmapperowner00000';
  const ownUri = (rkey: string) => `at://${OWN_DID}/app.bsky.feed.post/${rkey}`;
  const owner = scope.user('own-owner');

  async function seedOwnAccount(): Promise<string> {
    const local = await seedPost(scope, { oxyUserId: owner });
    await getDb().insert(atprotoAccounts).values({
      oxyUserId: owner,
      did: OWN_DID,
      handle: 'own-owner.mention.earth',
      username: 'own_owner',
      status: 'active',
    });
    await getDb()
      .insert(atprotoRecords)
      .values({
        oxyUserId: owner,
        collection: 'app.bsky.feed.post',
        subject: local.id,
        rkey: 'ours',
        uri: ownUri('ours'),
        cid: 'bafyours',
      });
    ownBlueskyAccounts.refresh();
    return local.id;
  }

  afterEach(async () => {
    await getDb().delete(atprotoAccounts).where(eq(atprotoAccounts.oxyUserId, owner));
    ownBlueskyAccounts.refresh();
  });

  it('links a reply to our record to the local post and resolves a mention of our DID to its user', async () => {
    const localId = await seedOwnAccount();
    storeCreatedPosts();
    await seedActor(scope, {
      uri: DID,
      protocol: 'atproto',
      username: 'alice',
      acct: 'alice.bsky.social',
      domain: 'bsky.social',
      networkAcct: 'alice@bsky.social',
      oxyUserId: 'oxy-alice',
    });
    const text = 'hi @own-owner.mention.earth';
    const reply = postView('reply-to-ours', text, {
      record: {
        reply: { parent: { uri: ownUri('ours') }, root: { uri: ownUri('ours') } },
        facets: [
          {
            index: { byteStart: 3, byteEnd: Buffer.byteLength(text) },
            features: [{ $type: 'app.bsky.richtext.facet#mention', did: OWN_DID }],
          },
        ],
      },
    });
    mocks.xrpcGet.mockImplementation(async (_host: string, _nsid: string, params) => {
      const uris = (params as { uris: string[] }).uris;
      return { posts: uris.includes(atUri('reply-to-ours')) ? [reply] : [] };
    });

    const result = await importPostsByUri([atUri('reply-to-ours')], { origin: 'inbox_mention' });

    expect(result.createdUris).toEqual([atUri('reply-to-ours')]);
    // Our record is never read back from the AppView.
    expect(mocks.xrpcGet.mock.calls.map(([, , params]) => params)).toEqual([
      { uris: [atUri('reply-to-ours')] },
    ]);
    expect(mocks.fetchProfile).not.toHaveBeenCalled();
    expect(mocks.create).toHaveBeenLastCalledWith(
      expect.objectContaining({
        parentPostId: localId,
        threadId: localId,
        mentions: [owner],
      }),
    );
  });

  it('links a quote of our record to the local post', async () => {
    const localId = await seedOwnAccount();
    storeCreatedPosts();
    mocks.fetchProfile.mockResolvedValue(ACTOR);
    const quote = postView('quotes-ours', 'look', {
      record: { embed: { $type: 'app.bsky.embed.record', record: { uri: ownUri('ours') } } },
      embed: {
        $type: 'app.bsky.embed.record#view',
        record: { $type: 'app.bsky.embed.record#viewNotFound', uri: ownUri('ours') },
      },
    });

    await importPostViews([quote], 'requested_profile');

    expect(mocks.create).toHaveBeenLastCalledWith(expect.objectContaining({ quoteOf: localId }));
  });

  it('never imports a post of our own accounts back as a remote copy', async () => {
    await seedOwnAccount();
    storeCreatedPosts();
    mocks.fetchProfile.mockResolvedValue(ACTOR);
    const echo = {
      ...postView('ours-echo', 'our own post'),
      uri: ownUri('ours-echo'),
      author: { did: OWN_DID, handle: 'own-owner.mention.earth' },
    };

    await importPostViews([echo], 'requested_profile');

    expect(mocks.create).not.toHaveBeenCalled();
    expect(mocks.fetchProfile).not.toHaveBeenCalled();
  });
});

beforeAll(async () => {
  await connectPostgres();
});

afterEach(async () => {
  await clearFederationScope(scope);
});

afterAll(async () => {
  await closePostgres();
});
