/**
 * The admission policy over real Bluesky imports (mocked AppView, real rows):
 * a custom feed syncs on its own for accounts nobody here follows, and a
 * person's profile view does not. Every post is synthetic.
 */

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { closePostgres, connectPostgres, getDb } from '../../../db/postgres';
import { posts } from '../../../db/schema/posts';
import {
  clearFederationScope,
  federationScope,
  seedActor,
  seedFollow,
  seedPost,
} from '../../helpers/federationFixtures';

const scope = federationScope('atproto-admission');

const mocks = vi.hoisted(() => ({ xrpcGet: vi.fn(), create: vi.fn(), fetchProfile: vi.fn() }));

vi.mock('../../../connectors/atproto/xrpcClient', () => ({ xrpcGet: mocks.xrpcGet }));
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
  materializeFederatedMedia: async (media: unknown, attachments: unknown) => ({
    media,
    attachments,
  }),
}));

import { config } from '../../../config';
import {
  type AtprotoPostView,
  importAuthorFeed,
  importPostViews,
} from '../../../connectors/atproto/post.mapper';
import { PROBATION_POST_LIMIT } from '../../../connectors/shared/admissionPolicy';
import type { CreatePostParams } from '../../../services/posts/PostCreationService';
import { metrics } from '../../../utils/metrics';

const federation = config.federation as { importAdmission: string };
const defaults = { ...federation };

const did = (name: string) => `did:plc:${name.padEnd(24, 'a')}`;
const STRANGER = did('stranger');
const FRIEND = did('friend');
const PARENT = did('parent');
const NOBODY = did('mentioned');
const uriOf = (author: string, rkey: string) => `at://${author}/app.bsky.feed.post/${rkey}`;

function view(
  author: string,
  rkey: string,
  text: string,
  record: Record<string, unknown> = {},
): AtprotoPostView {
  return {
    uri: uriOf(author, rkey),
    cid: 'cid',
    author: { did: author, handle: 'someone.bsky.social' },
    record: {
      $type: 'app.bsky.feed.post',
      text,
      createdAt: '2024-01-01T00:00:00.000Z',
      ...record,
    },
  };
}

/** A body mentioning `@bob.bsky.social`, with the facet that names its DID. */
function mentioning(author: string, rkey: string): AtprotoPostView {
  const text = 'Café notes for @bob.bsky.social about the tide';
  const byteStart = Buffer.from(text.slice(0, text.indexOf('@')), 'utf8').length;
  return view(author, rkey, text, {
    facets: [
      {
        index: { byteStart, byteEnd: byteStart + '@bob.bsky.social'.length },
        features: [{ $type: 'app.bsky.richtext.facet#mention', did: NOBODY }],
      },
    ],
  });
}

const EMPTY = '🫂';

/** The URIs handed to the creator, and each one's body and mentions. */
const created = () =>
  new Map(
    mocks.create.mock.calls.map(([params]) => {
      const { federation: provenance, content, mentions } = params as CreatePostParams;
      return [provenance?.activityId ?? '', { text: content.text, mentions }];
    }),
  );

const rules = () =>
  metrics
    .getSeries('federation_import_admission_total')
    .map(({ labels, sum }) => `${labels.reason} ${labels.rule} ${labels.decision} ${sum}`)
    .sort();

const follow = (uri: string) =>
  seedFollow(scope, {
    remoteActorUri: uri,
    direction: 'outbound',
    status: 'accepted',
    network: 'atproto',
  });

beforeAll(async () => {
  await connectPostgres();
});

beforeEach(async () => {
  await clearFederationScope(scope);
  vi.clearAllMocks();
  metrics.reset();
  mocks.create.mockImplementation(async (params: CreatePostParams) =>
    seedPost(scope, {
      oxyUserId: params.oxyUserId,
      federation: {
        activityId: params.federation?.activityId,
        actorUri: params.federation?.actorUri,
      },
    }),
  );
  mocks.fetchProfile.mockImplementation(async (actor: string) => ({
    externalId: actor,
    oxyUserId: scope.user(actor.slice(-30)),
    instanceDomain: 'bsky.social',
  }));
});

afterEach(() => {
  Object.assign(federation, defaults);
});

afterAll(async () => {
  await clearFederationScope(scope);
  await closePostgres();
});

describe('a custom feed', () => {
  const reply = view(STRANGER, 'junk', EMPTY, {
    reply: { parent: { uri: uriOf(PARENT, 'parent') }, root: { uri: uriOf(PARENT, 'parent') } },
  });
  const page = [mentioning(STRANGER, 'words'), reply, view(FRIEND, 'junk', EMPTY)];
  const context = [view(PARENT, 'parent', 'What the junk answered.')];

  it('shadow stores and mints what it did before, and counts what it would not', async () => {
    await follow(FRIEND);

    await importPostViews(page, 'custom_feed', context);

    expect([...created().keys()].sort()).toEqual(
      [
        uriOf(PARENT, 'parent'),
        uriOf(STRANGER, 'words'),
        uriOf(STRANGER, 'junk'),
        uriOf(FRIEND, 'junk'),
      ].sort(),
    );
    expect(mocks.fetchProfile).toHaveBeenCalledWith(NOBODY);
    expect(rules()).toEqual([
      'custom_feed followed admit 1',
      'custom_feed no_content drop 1',
      'custom_feed passed admit 1',
      'reply_dependency context admit 1',
    ]);
    expect(metrics.getSeries('federation_import_mention_held_total')).toHaveLength(1);
  });

  it('enforce drops a stranger’s junk with the context only it needed', async () => {
    federation.importAdmission = 'enforce';
    await follow(FRIEND);

    const uris = await importPostViews(page, 'custom_feed', context);

    expect(uris).toEqual([uriOf(STRANGER, 'words'), uriOf(FRIEND, 'junk')]);
    expect([...created().keys()]).toEqual(uris);
  });

  it('enforce keeps a refused post another post replies to, as its context', async () => {
    federation.importAdmission = 'enforce';
    const answer = view(STRANGER, 'answer', 'An answer about the harbour.', {
      reply: { parent: { uri: uriOf(STRANGER, 'asked') }, root: { uri: uriOf(STRANGER, 'asked') } },
    });

    const uris = await importPostViews([view(STRANGER, 'asked', EMPTY), answer], 'custom_feed');

    expect(uris).toEqual([uriOf(STRANGER, 'answer')]);
    expect([...created().keys()]).toEqual([uriOf(STRANGER, 'asked'), uriOf(STRANGER, 'answer')]);
  });

  it.each(['newest first', 'oldest first'])(
    'enforce keeps what a refused post needed as context needs in turn, offered %s',
    async (order) => {
      federation.importAdmission = 'enforce';
      // Its own URIs: the other suites that share this database use the rest.
      const elder = view(did('elder'), 'chain-elder', 'What the junk answered.');
      const replyingTo = (parent: string) => ({
        reply: { parent: { uri: parent }, root: { uri: uriOf(STRANGER, 'chain-top') } },
      });
      // `top` is needed by `middle`, which is junk and needed by the one kept.
      const top = view(STRANGER, 'chain-top', EMPTY);
      const middle = view(STRANGER, 'chain-middle', EMPTY, replyingTo(elder.uri as string));
      const answer = view(
        STRANGER,
        'chain-answer',
        'An answer about the harbour.',
        replyingTo(middle.uri as string),
      );
      const page = [answer, middle, top];

      const uris = await importPostViews(
        order === 'newest first' ? page : [...page].reverse(),
        'custom_feed',
        [elder],
      );

      expect(uris).toEqual([answer.uri]);
      const stored = [...created().keys()];
      expect([...stored].sort()).toEqual(
        [answer, middle, top, elder].map((post) => post.uri).sort(),
      );
      // Each after what it replies to, so the thread links.
      for (const needed of [top, elder]) {
        expect(stored.indexOf(needed.uri as string)).toBeLessThan(
          stored.indexOf(middle.uri as string),
        );
      }
    },
  );

  it('enforce keeps a stranger’s mention of an unknown account as a link', async () => {
    federation.importAdmission = 'enforce';

    await importPostViews([mentioning(STRANGER, 'words')], 'custom_feed');

    expect(mocks.fetchProfile).not.toHaveBeenCalledWith(NOBODY);
    expect(created().get(uriOf(STRANGER, 'words'))).toEqual({
      text: `Café notes for [@@bob.bsky.social](https://bsky.app/profile/${NOBODY}) about the tide`,
      mentions: undefined,
    });
  });

  it('enforce names a mentioned account already held', async () => {
    federation.importAdmission = 'enforce';
    await seedActor(scope, {
      protocol: 'atproto',
      uri: NOBODY,
      username: 'bob',
      acct: 'bob.bsky.social',
      inboxUrl: null,
      outboxUrl: null,
      oxyUserId: 'oxy-bob',
    });

    await importPostViews([mentioning(STRANGER, 'words')], 'custom_feed');

    expect(created().get(uriOf(STRANGER, 'words'))?.mentions).toEqual(['oxy-bob']);
  });

  it('enforce mints a mention when a followed account made it', async () => {
    federation.importAdmission = 'enforce';
    await follow(FRIEND);

    await importPostViews(
      [mentioning(STRANGER, 'theirs'), mentioning(FRIEND, 'ours')],
      'custom_feed',
    );

    expect(mocks.fetchProfile).toHaveBeenCalledWith(NOBODY);
    expect(created().get(uriOf(FRIEND, 'ours'))?.mentions).toHaveLength(1);
  });

  it('enforce stops one stranger at the probation cap', async () => {
    federation.importAdmission = 'enforce';
    const many = Array.from({ length: PROBATION_POST_LIMIT + 2 }, (_, index) =>
      view(STRANGER, `n${index}`, `Note number ${index} about the harbour.`),
    );

    expect(await importPostViews(many, 'custom_feed')).toHaveLength(PROBATION_POST_LIMIT);
    expect(rules()).toContain('custom_feed probation_cap drop 2');
  });

  it('never drops a post already held', async () => {
    federation.importAdmission = 'enforce';
    const uri = uriOf(STRANGER, 'junk');
    await seedPost(scope, { federation: { activityId: uri, actorUri: STRANGER } });

    expect(await importPostViews([view(STRANGER, 'junk', EMPTY)], 'custom_feed')).toEqual([uri]);
    expect(rules()).toEqual([]);
    const rows = await getDb()
      .select({ id: posts.id })
      .from(posts)
      .where(eq(posts.federationActivityId, uri));
    expect(rows).toHaveLength(1);
  });
});

/** A post whose body is followed by a link card: something to open, no media. */
function carded(post: AtprotoPostView, uri: string): AtprotoPostView {
  const external = { uri, title: 'Harbour offers', description: 'Offers by the harbour.' };
  return { ...post, embed: { $type: 'app.bsky.embed.external#view', external } };
}

/** A body opening by mentioning `count` accounts, each with the facet naming its DID. */
function mentioningMany(author: string, rkey: string, count: number, rest: string) {
  const handles = Array.from({ length: count }, (_, index) => `@reader${index}.bsky.social`);
  let byteStart = 0;
  const facets = handles.map((handle, index) => {
    const facet = {
      index: { byteStart, byteEnd: byteStart + handle.length },
      features: [{ $type: 'app.bsky.richtext.facet#mention', did: did(`reader${index}`) }],
    };
    byteStart += handle.length + 1;
    return facet;
  });
  return view(author, rkey, `${handles.join(' ')} ${rest}`, { facets });
}

describe('the judge reads a post as it is stored', () => {
  beforeEach(() => {
    federation.importAdmission = 'enforce';
  });

  const offer = (post: AtprotoPostView) => importPostViews([post], 'custom_feed');

  // Five words against four tags: junk if the closing hashtag lines are read.
  it('leaves closing hashtag lines out, as the stored body does', async () => {
    const post = view(STRANGER, 'filed', 'Low tide at the harbour\n\n#sea #tide\n#harbour #boats');

    expect(await offer(post)).toEqual([post.uri]);
    expect(rules()).toEqual(['custom_feed passed admit 1']);
  });

  it.each([
    ['inside a sentence', 'Low #tide at the #harbour with #boats'],
    ['and nothing else, which the stored body keeps', '#sea #tide #harbour #boats'],
  ])('still counts hashtags %s', async (_case, text) => {
    expect(await offer(view(STRANGER, 'stuffed', text))).toEqual([]);
    expect(rules()).toEqual(['custom_feed hashtag_stuffing drop 1']);
  });

  // The body judged is the bare link, with no tag left in it. It reaches the
  // spam threshold only with the six tags of the line that was taken off.
  it('scores the spam of a bare link with the closing hashtags taken off it', async () => {
    const link = 'https://a.example/offer';
    const post = carded(
      view(STRANGER, 'tagged', `${link}\n\n#sea #tide #harbour #boats #sails #gulls`),
      link,
    );

    expect(await offer(post)).toEqual([]);
    expect(rules()).toEqual(['custom_feed confident_spam drop 1']);
  });

  // A mention is judged as typed, and these stay junk.
  it.each([
    [
      'one mention, a bare link and closing hashtags',
      1,
      'https://a.example/offer\n\n#sea #tide #harbour #boats #sails',
    ],
    ['four mentions and a bare link', 4, 'https://a.example/offer'],
  ])('still drops the spam of %s', async (_case, mentions, rest) => {
    const post = carded(
      mentioningMany(STRANGER, 'crowd', mentions, rest),
      'https://a.example/offer',
    );

    expect(await offer(post)).toEqual([]);
    expect(rules()).toEqual(['custom_feed confident_spam drop 1']);
  });
});

describe('an author feed', () => {
  const actor = {
    network: 'atproto' as const,
    externalId: STRANGER,
    handle: 'someone.bsky.social',
    federatedUsername: 'someone@bsky.social',
    instanceDomain: 'bsky.social',
    oxyUserId: 'oxy-stranger',
  };

  beforeEach(() => {
    federation.importAdmission = 'enforce';
    mocks.xrpcGet.mockResolvedValue({ feed: [{ post: view(STRANGER, 'junk', EMPTY) }] });
  });

  it('read for a person passes whole', async () => {
    const { posts: imported } = await importAuthorFeed(actor);

    expect(imported).toHaveLength(1);
    expect(rules()).toEqual(['requested_profile requested admit 1']);
  });

  it.each(['anonymous_profile', 'discovery_backfill'] as const)(
    'read as %s is judged',
    async (origin) => {
      const { posts: imported } = await importAuthorFeed(actor, { origin });

      expect(imported).toEqual([]);
      expect(rules()).toEqual([`${origin} no_content drop 1`]);
    },
  );

  it('counts what a history walk read before against the probation', async () => {
    mocks.xrpcGet.mockResolvedValue({
      feed: [{ post: view(STRANGER, 'late', 'A later page of the history.') }],
    });

    await importAuthorFeed(actor, {
      origin: 'discovery_backfill',
      alreadyRead: PROBATION_POST_LIMIT,
    });

    expect(mocks.create).not.toHaveBeenCalled();
    expect(rules()).toEqual(['discovery_backfill probation_cap drop 1']);
  });
});
