import { lookupManyOf } from '../helpers/oxyLookup';
/**
 * `/stories` against real rows: who sees which story (profile access, audience, mutes, expiry),
 * the tray's order, seen state, "Seen by", and the notifications a like, a reaction, a reply and a
 * mention write. Oxy (follows, profile access, identities) is faked; the reply's private mention is
 * created by `PostCreationService`, faked here and covered by `privateMentions.test.ts`.
 */

import express from 'express';
import request from 'supertest';
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from 'vitest';
import { randomUUID } from 'node:crypto';
import { eq, inArray, or } from 'drizzle-orm';

import { adultSafetyFixture } from '../helpers/adultSafety';

const mocks = vi.hoisted(() => ({
  getUsersByIds: vi.fn(),
  /** The reader's follow graph. */
  following: vi.fn(),
  /** The authors Oxy lets the reader see. `undefined` = all of them. */
  hiddenProfiles: new Set<string>(),
  /** Oxy cannot decide profile access (an outage, a refusal). */
  profileAccessDown: false,
  createPost: vi.fn(),
  /** The posts each reader may read, as `loadReadablePosts` would hydrate them, by id. */
  readablePosts: new Map<string, { id: string; visibility: string; readers?: Set<string> }>(),
  /** Oxy's measurements of the files a story attaches, by id; a file left out is not measured. */
  assets: new Map<string, { mime: string; width?: number; height?: number }>(),
  hasPlus: false,
}));

vi.mock('../../utils/oxyHelpers', async () => ({
  getServiceOxyClient: () => ({
    users: {
      getMany: mocks.getUsersByIds,
      lookupMany: lookupManyOf((ids: string[]) => mocks.getUsersByIds(ids)),
    },
    safety: adultSafetyFixture(),
  }),
  ...(await import('../helpers/accountAccess')).rosterMocks(() => undefined),
  createScopedOxyClient: () => ({}),
}));

vi.mock('../../utils/privacyHelpers', () => ({
  getFollowingIds: (viewerId: string) => mocks.following(viewerId),
  profilesVisibleTo: async (_requester: unknown, ids: readonly string[]) => {
    if (mocks.profileAccessDown)
      throw new Error('HTTP 503: profile access could not be determined');
    return new Set(ids.filter((id) => !mocks.hiddenProfiles.has(id)));
  },
}));

vi.mock('../../utils/push', () => ({
  loadPushTargets: vi.fn(async () => new Map()),
  sendPushToTokens: vi.fn(),
  formatPushForNotification: vi.fn(),
}));

vi.mock('../../runtime/socketServer', () => ({
  getRuntimeSocketServer: () => undefined,
}));

vi.mock('../../utils/mediaResolver', () => ({
  resolveAvatarUrl: (value?: string) => value,
  resolveMediaItems: (items: { id: string; type: string }[]) =>
    items.map((item) => ({ ...item, url: `https://cdn.test/${item.id}` })),
}));

vi.mock('../../services/posts/access/postMediaVisibility', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../services/posts/access/postMediaVisibility')>()),
  ensurePostMediaPublic: vi.fn(async () => undefined),
}));

vi.mock('../../services/media/MediaMetadataService', () => ({
  mediaMetadataService: {
    resolveOxyAssets: vi.fn(
      async (ids: readonly string[]) =>
        new Map(
          ids.flatMap((id) => {
            const asset = mocks.assets.get(id);
            return asset ? [[id, { id, sha256: '', size: 1, status: 'active', ...asset }]] : [];
          }),
        ),
    ),
  },
}));

vi.mock('../../services/accounts/mentionPlusAccess', () => ({
  hasMentionPlus: vi.fn(async () => mocks.hasPlus),
}));

vi.mock('../../services/posts/postBatchReads', () => ({
  loadReadablePosts: async (req: { user?: { id: string } }, ids: readonly string[]) =>
    ids.flatMap((id) => {
      const post = mocks.readablePosts.get(id);
      if (!post || (post.readers && !post.readers.has(req.user?.id ?? ''))) return [];
      return [
        {
          id,
          user: { id: 'clip-author', name: { displayName: 'Clip author' } },
          content: {
            text: 'A clip',
            media: [
              { id: `${id}-video`, type: 'video', durationSec: 95, url: 'https://cdn.test/v' },
            ],
          },
          metadata: { visibility: post.visibility },
        },
      ];
    }),
}));

vi.mock('../../services/posts/PostCreationService', () => ({
  postCreationService: { create: mocks.createPost },
}));

import { closePostgres, connectPostgres, type Database } from '../../db/postgres';
import { notifications } from '../../db/schema/discovery';
import { stories, storyCloseFriends, storyMutes, storyViews } from '../../db/schema/stories';
import storiesRouter, { publicStoriesRouter } from '../../routes/stories.routes';
import { originalPhotoGate } from '../../services/posts/access/postMediaLimits';

let db: Database;
const createdUserIds: string[] = [];

function userId(label: string): string {
  const id = `oxy-${label}-${randomUUID()}`;
  createdUserIds.push(id);
  return id;
}

function makeApp(viewer: string | undefined) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    if (viewer) {
      (req as typeof req & { user: { id: string } }).user = { id: viewer };
      (req as { accessToken?: string }).accessToken = `bearer-${viewer}`;
    }
    next();
  });
  app.use('/', storiesRouter);
  return app;
}

async function postStory(author: string, body: Record<string, unknown> = {}) {
  const res = await request(makeApp(author))
    .post('/')
    .send({ kind: 'text', text: 'hello', background: '#112233', ...body })
    .expect(201);
  return res.body.story as { id: string; audience: string; seen: boolean };
}

beforeAll(async () => {
  db = await connectPostgres();
});

beforeEach(() => {
  vi.clearAllMocks();
  mocks.hiddenProfiles.clear();
  mocks.profileAccessDown = false;
  mocks.readablePosts.clear();
  mocks.assets.clear();
  mocks.hasPlus = false;
  mocks.getUsersByIds.mockImplementation(async (ids: string[]) =>
    ids.map((id) => ({ id, username: id.slice(4, 12), name: { displayName: id } })),
  );
  mocks.following.mockResolvedValue([]);
  mocks.createPost.mockImplementation(async () => ({ id: `post-${randomUUID()}` }));
});

afterEach(async () => {
  if (createdUserIds.length > 0) {
    await db.delete(stories).where(inArray(stories.oxyUserId, createdUserIds));
    await db
      .delete(storyCloseFriends)
      .where(inArray(storyCloseFriends.ownerOxyUserId, createdUserIds));
    await db.delete(storyMutes).where(inArray(storyMutes.userId, createdUserIds));
    await db
      .delete(notifications)
      .where(
        or(
          inArray(notifications.recipientId, createdUserIds),
          inArray(notifications.actorId, createdUserIds),
        ),
      );
    createdUserIds.length = 0;
  }
});

afterAll(async () => {
  await closePostgres();
});

describe('POST /stories', () => {
  it('stores a text story that comes down in 24 hours', async () => {
    const author = userId('author');
    const story = await postStory(author);
    const [row] = await db.select().from(stories).where(eq(stories.id, story.id));
    expect(row).toMatchObject({ kind: 'text', text: 'hello', audience: 'everyone' });
    const lifetime = row.expiresAt.getTime() - row.createdAt.getTime();
    expect(Math.abs(lifetime - 24 * 3600 * 1000)).toBeLessThan(5000);
  });

  it("keeps a picture's caption", async () => {
    const author = userId('author');
    const res = await request(makeApp(author))
      .post('/')
      .send({
        kind: 'image',
        mediaId: 'captioned-file',
        fit: 'cover',
        text: '  A day at the sea  ',
      })
      .expect(201);
    expect(res.body.story).toMatchObject({ kind: 'image', text: 'A day at the sea' });
    const [row] = await db.select().from(stories).where(eq(stories.id, res.body.story.id));
    expect(row.text).toBe('A day at the sea');
  });

  it('takes an original-quality photo, as the story or a photo layer, from Mention Plus only', async () => {
    originalPhotoGate.enforced = true;
    onTestFinished(() => {
      originalPhotoGate.enforced = false;
    });
    const author = userId('author');
    mocks.assets.set('hd-photo', { mime: 'image/jpeg', width: 2560, height: 1440 });
    mocks.assets.set('original-photo', { mime: 'image/jpeg', width: 4032, height: 3024 });
    mocks.assets.set('long-video', { mime: 'video/mp4', width: 3840, height: 2160 });
    const layer = { kind: 'photo', x: 0.5, y: 0.5, mediaId: 'original-photo' };

    await request(makeApp(author))
      .post('/')
      .send({ kind: 'image', mediaId: 'hd-photo', overlays: [] })
      .expect(201);
    // A story's video keeps the limits it had: none of the posts' video limits.
    await request(makeApp(author))
      .post('/')
      .send({ kind: 'video', mediaId: 'long-video' })
      .expect(201);
    // A photo Oxy has not measured yet goes up.
    await request(makeApp(author))
      .post('/')
      .send({ kind: 'image', mediaId: 'unmeasured' })
      .expect(201);

    for (const body of [
      { kind: 'image', mediaId: 'original-photo' },
      { kind: 'image', mediaId: 'hd-photo', overlays: [layer] },
    ]) {
      const refused = await request(makeApp(author)).post('/').send(body).expect(403);
      expect(refused.body).toMatchObject({
        code: 'MENTION_PLUS_REQUIRED',
        message: 'Original-quality photos require Mention Plus.',
      });
    }

    mocks.hasPlus = true;
    await request(makeApp(author))
      .post('/')
      .send({ kind: 'image', mediaId: 'original-photo', overlays: [layer] })
      .expect(201);
  });

  it('refuses a picture without its file, a bad colour and an anonymous caller', async () => {
    const author = userId('author');
    await request(makeApp(author)).post('/').send({ kind: 'image' }).expect(400);
    await request(makeApp(author))
      .post('/')
      .send({ kind: 'text', text: 'x', background: 'red' })
      .expect(400);
    await request(makeApp(undefined)).post('/').send({ kind: 'text', text: 'x' }).expect(401);
  });

  it('tells the people its mention overlays name, once each', async () => {
    const author = userId('author');
    const named = userId('named');
    const story = await postStory(author, {
      overlays: [
        { kind: 'mention', x: 0.5, y: 0.5, text: '@named', mentionedUserId: named },
        { kind: 'mention', x: 0.2, y: 0.8, text: '@named', mentionedUserId: named },
      ],
    });
    await vi.waitFor(async () => {
      const rows = await db
        .select()
        .from(notifications)
        .where(eq(notifications.recipientId, named));
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        actorId: author,
        type: 'story_mention',
        entityId: story.id,
        entityType: 'story',
      });
    });
  });
});

describe('a shared post or clip', () => {
  it('goes up when the sharer may read it and it is public, with its card and the clip resolved', async () => {
    const author = userId('author');
    mocks.readablePosts.set('clip-1', { id: 'clip-1', visibility: 'public' });
    const res = await request(makeApp(author))
      .post('/')
      .send({
        kind: 'post',
        sharedPostId: 'clip-1',
        card: { x: 0.5, y: 0.5, scale: 0.8, rotation: 0 },
      })
      .expect(201);
    expect(res.body.story).toMatchObject({
      kind: 'post',
      duration: 60,
      card: { x: 0.5, y: 0.5, scale: 0.8, rotation: 0 },
      sharedPost: { id: 'clip-1', available: true, user: { id: 'clip-author' } },
    });
    expect(res.body.story.sharedPost.media.id).toBe('clip-1-video');
  });

  it('refuses a post the sharer may not read as missing, and one that is not public', async () => {
    const author = userId('author');
    mocks.readablePosts.set('hidden', { id: 'hidden', visibility: 'public', readers: new Set() });
    mocks.readablePosts.set('followers', { id: 'followers', visibility: 'followers_only' });
    const missing = await request(makeApp(author))
      .post('/')
      .send({ kind: 'post', sharedPostId: 'hidden' })
      .expect(404);
    expect(missing.body.code).toBe('POST_NOT_FOUND');
    const closed = await request(makeApp(author))
      .post('/')
      .send({ kind: 'post', sharedPostId: 'followers' })
      .expect(400);
    expect(closed.body.code).toBe('STORY_POST_NOT_SHAREABLE');
    expect(await db.select().from(stories).where(eq(stories.oxyUserId, author))).toEqual([]);
  });

  it('reads as not available, with nothing of it, once a reader may no longer read the post', async () => {
    const author = userId('author');
    const reader = userId('reader');
    mocks.following.mockResolvedValue([author]);
    mocks.readablePosts.set('clip-2', { id: 'clip-2', visibility: 'public' });
    await request(makeApp(author))
      .post('/')
      .send({ kind: 'post', sharedPostId: 'clip-2' })
      .expect(201);

    const before = await request(makeApp(reader)).get('/tray').expect(200);
    expect(before.body.users[0].items[0].sharedPost.available).toBe(true);

    // The clip was deleted, made private, or its author blocked the reader.
    mocks.readablePosts.set('clip-2', {
      id: 'clip-2',
      visibility: 'public',
      readers: new Set([author]),
    });
    const after = await request(makeApp(reader)).get('/tray').expect(200);
    expect(after.body.users[0].items[0].sharedPost).toEqual({ id: 'clip-2', available: false });
    expect(after.body.users[0].items[0].duration).toBeUndefined();
    const own = await request(makeApp(author)).get('/tray').expect(200);
    expect(own.body.users[0].items[0].sharedPost.available).toBe(true);
  });
});

describe('GET /stories/tray', () => {
  it('puts the reader first, then unseen before seen, newest first', async () => {
    const reader = userId('reader');
    const seenAuthor = userId('seen');
    const older = userId('older');
    const newer = userId('newer');
    mocks.following.mockResolvedValue([seenAuthor, older, newer]);

    const seenStory = await postStory(seenAuthor);
    await postStory(older);
    await postStory(newer);
    await postStory(reader);
    await db
      .update(stories)
      .set({ createdAt: new Date(Date.now() - 3600_000) })
      .where(eq(stories.oxyUserId, older));
    await request(makeApp(reader))
      .post('/seen')
      .send({ ids: [seenStory.id] })
      .expect(200);

    const res = await request(makeApp(reader)).get('/tray').expect(200);
    expect(res.body.users.map((entry: { user: { id: string } }) => entry.user.id)).toEqual([
      reader,
      newer,
      older,
      seenAuthor,
    ]);
    expect(res.body.users[0].isOwn).toBe(true);
    expect(res.body.users[3].allSeen).toBe(true);
  });

  it('leaves out muted authors, expired stories and profiles Oxy hides', async () => {
    const reader = userId('reader');
    const muted = userId('muted');
    const expired = userId('expired');
    const blocked = userId('blocked');
    const shown = userId('shown');
    mocks.following.mockResolvedValue([muted, expired, blocked, shown]);
    mocks.hiddenProfiles.add(blocked);
    for (const author of [muted, expired, blocked, shown]) await postStory(author);
    await db
      .update(stories)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(stories.oxyUserId, expired));
    await request(makeApp(reader)).post(`/mutes/${muted}`).expect(204);

    const res = await request(makeApp(reader)).get('/tray').expect(200);
    expect(res.body.users.map((entry: { user: { id: string } }) => entry.user.id)).toEqual([shown]);
  });

  it('shows a close-friends story only to the close friends, with the green ring', async () => {
    const author = userId('author');
    const friend = userId('friend');
    const other = userId('other');
    mocks.following.mockResolvedValue([author]);
    await request(makeApp(author)).post(`/close-friends/${friend}`).expect(204);
    await postStory(author, { audience: 'close_friends' });

    const forFriend = await request(makeApp(friend)).get('/tray').expect(200);
    expect(forFriend.body.users).toHaveLength(1);
    expect(forFriend.body.users[0].closeFriends).toBe(true);
    const forOther = await request(makeApp(other)).get('/tray').expect(200);
    expect(forOther.body.users).toEqual([]);
  });
});

describe('GET /stories/users/:userId', () => {
  it('answers a followers-only story to a follower and null to anyone else', async () => {
    const author = userId('author');
    const follower = userId('follower');
    const stranger = userId('stranger');
    await postStory(author, { audience: 'followers' });

    mocks.following.mockImplementation(async (viewerId: string) =>
      viewerId === follower ? [author] : [],
    );
    const seen = await request(makeApp(follower)).get(`/users/${author}`).expect(200);
    expect(seen.body.stories.items).toHaveLength(1);
    const unseen = await request(makeApp(stranger)).get(`/users/${author}`).expect(200);
    expect(unseen.body.stories).toBeNull();
  });
});

describe('when Oxy cannot decide who may see a profile', () => {
  it("answers no stories of others instead of a 500, and the reader's own still", async () => {
    const author = userId('author');
    const reader = userId('reader');
    await postStory(author);
    await postStory(reader);
    mocks.following.mockResolvedValue([author]);
    mocks.profileAccessDown = true;

    const person = await request(makeApp(reader)).get(`/users/${author}`).expect(200);
    expect(person.body.stories).toBeNull();
    const tray = await request(makeApp(reader)).get('/tray').expect(200);
    expect(tray.body.users.map((user: { user: { id: string } }) => user.user.id)).toEqual([reader]);
  });
});

describe('a story by its address', () => {
  function publicApp(viewer: string | undefined) {
    const app = express();
    app.use((req, _res, next) => {
      if (viewer) (req as typeof req & { user: { id: string } }).user = { id: viewer };
      next();
    });
    app.use('/', publicStoriesRouter);
    // What the public router hands on: the signed-in router in the app, a marker here.
    app.use((_req, res) => res.status(299).json({ handedOn: true }));
    return app;
  }

  it("reads a story with its author's reel, signed in", async () => {
    const author = userId('author');
    const reader = userId('reader');
    const first = await postStory(author);
    const second = await postStory(author, { text: 'again' });
    const res = await request(makeApp(reader)).get(`/${second.id}`).expect(200);
    expect(res.body.story.id).toBe(second.id);
    expect(res.body.reel.user.id).toBe(author);
    expect(res.body.reel.items.map((item: { id: string }) => item.id)).toEqual(
      expect.arrayContaining([first.id, second.id]),
    );
  });

  it('signed out reads a story for everyone from a public profile, as a post, and nothing else', async () => {
    const author = userId('author');
    const open = await postStory(author);
    const friends = await postStory(author, { audience: 'close_friends' });
    const followers = await postStory(author, { audience: 'followers' });
    const res = await request(publicApp(undefined)).get(`/${open.id}`).expect(200);
    expect(res.body.story.id).toBe(open.id);
    expect(res.body.reel.items.map((item: { id: string }) => item.id)).toEqual([open.id]);
    await request(publicApp(undefined)).get(`/${friends.id}`).expect(404);
    await request(publicApp(undefined)).get(`/${followers.id}`).expect(404);
    mocks.hiddenProfiles.add(author);
    await request(publicApp(undefined)).get(`/${open.id}`).expect(404);
  });

  it('hands a signed-in reader, and every path that is not a story id, on to the signed-in routes', async () => {
    const author = userId('author');
    const story = await postStory(author);
    await request(publicApp(author)).get(`/${story.id}`).expect(299);
    await request(publicApp(undefined)).get('/tray').expect(299);
  });
});

describe('seen, viewers and likes', () => {
  it('records a view once, lists it to the author only, and notifies a like once', async () => {
    const author = userId('author');
    const reader = userId('reader');
    const story = await postStory(author);

    await request(makeApp(reader))
      .post('/seen')
      .send({ ids: [story.id, story.id] })
      .expect(200);
    await request(makeApp(reader))
      .post('/seen')
      .send({ ids: [story.id] })
      .expect(200);
    expect(await db.select().from(storyViews).where(eq(storyViews.storyId, story.id))).toHaveLength(
      1,
    );

    await request(makeApp(reader)).post(`/${story.id}/like`).expect(204);
    await request(makeApp(reader)).post(`/${story.id}/like`).expect(204);

    const viewers = await request(makeApp(author)).get(`/${story.id}/viewers`).expect(200);
    expect(viewers.body.total).toBe(1);
    expect(viewers.body.viewers[0]).toMatchObject({ user: { id: reader }, liked: true });
    await request(makeApp(reader)).get(`/${story.id}/viewers`).expect(404);

    const liked = await db
      .select()
      .from(notifications)
      .where(eq(notifications.recipientId, author));
    expect(liked).toHaveLength(1);
    expect(liked[0]).toMatchObject({ type: 'story_like', entityType: 'story', entityId: story.id });

    const own = await request(makeApp(author)).get(`/users/${author}`).expect(200);
    expect(own.body.stories.items[0].viewerCount).toBe(1);
  });

  it('pages "Seen by" with a cursor, newest first, every viewer once and the total of all', async () => {
    const author = userId('author');
    const story = await postStory(author);
    const readers = Array.from({ length: 53 }, (_, index) => userId(`reader${index}`));
    for (const reader of readers) {
      await request(makeApp(reader))
        .post('/seen')
        .send({ ids: [story.id] })
        .expect(200);
    }
    const first = await request(makeApp(author)).get(`/${story.id}/viewers`).expect(200);
    expect(first.body.total).toBe(53);
    expect(first.body.viewers).toHaveLength(50);
    expect(typeof first.body.nextCursor).toBe('string');
    const second = await request(makeApp(author))
      .get(`/${story.id}/viewers`)
      .query({ cursor: first.body.nextCursor })
      .expect(200);
    expect(second.body.viewers).toHaveLength(3);
    expect(second.body.nextCursor).toBeUndefined();
    const seen = [...first.body.viewers, ...second.body.viewers].map(
      (viewer: { user: { id: string } }) => viewer.user.id,
    );
    expect(new Set(seen)).toEqual(new Set(readers));
    await request(makeApp(author))
      .get(`/${story.id}/viewers`)
      .query({ cursor: 'not-a-cursor' })
      .expect(400);
  });

  it('ignores a seen mark for a story the reader may not see', async () => {
    const author = userId('author');
    const reader = userId('reader');
    const story = await postStory(author, { audience: 'close_friends' });
    const res = await request(makeApp(reader))
      .post('/seen')
      .send({ ids: [story.id] })
      .expect(200);
    expect(res.body.marked).toBe(0);
    await request(makeApp(reader)).post(`/${story.id}/like`).expect(404);
  });
});

describe('reactions and replies', () => {
  it('stores the latest emoji and tells the author', async () => {
    const author = userId('author');
    const reader = userId('reader');
    const story = await postStory(author);
    await request(makeApp(reader)).post(`/${story.id}/reactions`).send({ emoji: '🔥' }).expect(204);
    await request(makeApp(reader)).post(`/${story.id}/reactions`).send({ emoji: '😂' }).expect(204);
    await request(makeApp(reader)).post(`/${story.id}/reactions`).send({ emoji: 'hi' }).expect(400);
    await request(makeApp(reader))
      .post('/seen')
      .send({ ids: [story.id] })
      .expect(200);

    const viewers = await request(makeApp(author)).get(`/${story.id}/viewers`).expect(200);
    expect(viewers.body.viewers[0].reaction).toBe('😂');
    const rows = await db.select().from(notifications).where(eq(notifications.recipientId, author));
    expect(rows.map((row) => row.type)).toEqual(['story_reaction']);
  });

  it('turns a reply into a private mention to the author and a story_reply about it', async () => {
    const author = userId('author');
    const reader = userId('reader');
    const story = await postStory(author);
    const res = await request(makeApp(reader))
      .post(`/${story.id}/replies`)
      .send({ text: 'Nice!' })
      .expect(201);

    expect(mocks.createPost).toHaveBeenCalledWith(
      expect.objectContaining({
        oxyUserId: reader,
        content: { text: `[mention:${author}] Nice!` },
        mentions: [author],
        visibility: 'direct',
        skipNotifications: true,
      }),
    );
    const rows = await db.select().from(notifications).where(eq(notifications.recipientId, author));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      type: 'story_reply',
      entityType: 'post',
      entityId: res.body.postId,
    });
    await request(makeApp(author)).post(`/${story.id}/replies`).send({ text: 'me' }).expect(400);
  });
});

describe('DELETE /stories/:id', () => {
  it("deletes the author's own story and refuses anyone else's", async () => {
    const author = userId('author');
    const other = userId('other');
    const story = await postStory(author);
    await request(makeApp(other)).delete(`/${story.id}`).expect(404);
    await request(makeApp(author)).delete(`/${story.id}`).expect(204);
    expect(await db.select().from(stories).where(eq(stories.id, story.id))).toEqual([]);
  });
});

/** Wait for a fire-and-forget write (a notification after the response) to land. */
async function eventually<T>(read: () => Promise<T>, done: (value: T) => boolean): Promise<T> {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    const value = await read();
    if (done(value)) return value;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  return read();
}

type Layer = { id: string; kind: string; state?: Record<string, unknown> } & Record<
  string,
  unknown
>;

async function stickerStory(author: string, overlays: Record<string, unknown>[]) {
  const res = await request(makeApp(author))
    .post('/')
    .send({ kind: 'text', text: 'stickers', background: '#112233', overlays })
    .expect(201);
  return res.body.story as { id: string; overlays: Layer[] } & Record<string, unknown>;
}

const IN_A_DAY = () => new Date(Date.now() + 24 * 3600 * 1000).toISOString();

describe('stickers', () => {
  it('reads one story, and none the reader may not see', async () => {
    const author = userId('author');
    const reader = userId('reader');
    const story = await postStory(author, { audience: 'close_friends' });
    await request(makeApp(author)).get(`/${story.id}`).expect(200);
    await request(makeApp(reader)).get(`/${story.id}`).expect(404);
    const open = await postStory(author);
    const res = await request(makeApp(reader)).get(`/${open.id}`).expect(200);
    expect(res.body.story).toMatchObject({ id: open.id, kind: 'text' });
    mocks.hiddenProfiles.add(author);
    await request(makeApp(reader)).get(`/${open.id}`).expect(404);
  });

  it('stores and hydrates every new layer kind, with a song for the story', async () => {
    const author = userId('author');
    const story = await stickerStory(author, [
      { kind: 'hashtag', x: 0.5, y: 0.1, text: '#bloom' },
      {
        kind: 'music',
        x: 0.5,
        y: 0.2,
        music: { trackId: 'trk', title: 'Song', artist: 'Band', startSec: 15 },
      },
      {
        kind: 'photo',
        x: 0.5,
        y: 0.3,
        mediaId: 'photo-file',
        scale: 0.8,
        photo: { frame: 'polaroid', caption: 'Hi' },
      },
      { kind: 'gif', x: 0.5, y: 0.4, mediaId: 'gif-file' },
      {
        kind: 'reply',
        x: 0.5,
        y: 0.45,
        text: 'Love it',
        subtitle: 'Ana',
        image: 'https://cdn.test/ana.jpg',
      },
      { kind: 'poll', x: 0.5, y: 0.5, text: 'Which?', poll: { options: ['A', 'B'] } },
      {
        kind: 'drawing',
        x: 0.5,
        y: 0.5,
        drawing: {
          strokes: [{ tool: 'pen', color: '#ffffff', width: 0.01, points: [0.1, 0.1, 0.4, 0.4] }],
        },
      },
    ]);
    const byKind = new Map(story.overlays.map((layer) => [layer.kind, layer]));
    expect(byKind.get('hashtag')).toMatchObject({ text: 'bloom' });
    expect(byKind.get('music')).toMatchObject({
      text: 'Song',
      subtitle: 'Band',
      music: {
        trackId: 'trk',
        previewUrl: expect.stringContaining('/api/preview/trk.mp3?start=15'),
      },
    });
    expect(byKind.get('photo')).toMatchObject({
      image: 'https://cdn.test/photo-file',
      scale: 0.8,
      photo: { frame: 'polaroid', caption: 'Hi' },
    });
    expect(byKind.get('gif')).toMatchObject({ videoUrl: 'https://cdn.test/gif-file' });
    expect(byKind.get('reply')).toMatchObject({
      text: 'Love it',
      subtitle: 'Ana',
      image: 'https://cdn.test/ana.jpg',
    });
    expect(byKind.get('poll')).toMatchObject({
      poll: { options: ['A', 'B'] },
      state: { counts: [0, 0], responders: 0 },
    });
    expect(byKind.get('drawing')?.drawing).toBeDefined();
    expect(story.music).toMatchObject({ title: 'Song', artist: 'Band' });
  });

  it('refuses a second poll on one story', async () => {
    const author = userId('author');
    const poll = { kind: 'poll', x: 0.5, y: 0.5, poll: { options: ['A', 'B'] } };
    await request(makeApp(author))
      .post('/')
      .send({ kind: 'text', text: 'x', overlays: [poll, poll] })
      .expect(400);
  });

  it('counts a vote once, shows the tallies only after voting, and the voters to the author', async () => {
    const author = userId('author');
    const reader = userId('reader');
    const other = userId('other');
    const story = await stickerStory(author, [
      { kind: 'poll', x: 0.5, y: 0.5, text: 'Which?', poll: { options: ['A', 'B', 'C'] } },
    ]);
    const poll = story.overlays[0];
    const before = await request(makeApp(reader)).get(`/${story.id}`).expect(200);
    expect(before.body.story.overlays[0].state).toEqual({});
    await request(makeApp(reader))
      .post(`/${story.id}/stickers/${poll.id}/vote`)
      .send({ option: 3 })
      .expect(400);
    const voted = await request(makeApp(reader))
      .post(`/${story.id}/stickers/${poll.id}/vote`)
      .send({ option: 1 })
      .expect(200);
    expect(voted.body.state).toEqual({ counts: [0, 1, 0], voted: 1 });
    await request(makeApp(reader))
      .post(`/${story.id}/stickers/${poll.id}/vote`)
      .send({ option: 1 })
      .expect(200);
    await request(makeApp(reader))
      .post(`/${story.id}/stickers/${poll.id}/vote`)
      .send({ option: 2 })
      .expect(409);
    await request(makeApp(author))
      .post(`/${story.id}/stickers/${poll.id}/vote`)
      .send({ option: 0 })
      .expect(400);
    await request(makeApp(other))
      .post(`/${story.id}/stickers/${poll.id}/vote`)
      .send({ option: 0 })
      .expect(200);

    await request(makeApp(reader)).get(`/${story.id}/stickers/${poll.id}/responses`).expect(404);
    const responses = await request(makeApp(author))
      .get(`/${story.id}/stickers/${poll.id}/responses`)
      .expect(200);
    expect(responses.body.total).toBe(2);
    expect(
      responses.body.responses.map((entry: { option: number }) => entry.option).sort(),
    ).toEqual([0, 1]);
    // Someone the author can no longer see is left out of the list.
    mocks.hiddenProfiles.add(other);
    const hidden = await request(makeApp(author))
      .get(`/${story.id}/stickers/${poll.id}/responses`)
      .expect(200);
    expect(hidden.body.responses).toHaveLength(1);
    const own = await request(makeApp(author)).get(`/${story.id}`).expect(200);
    expect(own.body.story.overlays[0].state).toEqual({ counts: [1, 1, 0], responders: 2 });
  });

  it('keeps a reader out of a sticker on a story they may not see', async () => {
    const author = userId('author');
    const reader = userId('reader');
    const story = await stickerStory(author, [
      { kind: 'slider', x: 0.5, y: 0.5, slider: { emoji: '🔥' } },
    ]);
    mocks.hiddenProfiles.add(author);
    await request(makeApp(reader))
      .post(`/${story.id}/stickers/${story.overlays[0].id}/slide`)
      .send({ value: 0.5 })
      .expect(404);
  });

  it('averages a slider once each reader slid', async () => {
    const author = userId('author');
    const reader = userId('reader');
    const story = await stickerStory(author, [
      { kind: 'slider', x: 0.5, y: 0.5, text: 'How much?', slider: { emoji: '😍' } },
    ]);
    const slider = story.overlays[0];
    await request(makeApp(reader))
      .post(`/${story.id}/stickers/${slider.id}/slide`)
      .send({ value: 2 })
      .expect(400);
    const res = await request(makeApp(reader))
      .post(`/${story.id}/stickers/${slider.id}/slide`)
      .send({ value: 0.75 })
      .expect(200);
    expect(res.body.state).toEqual({ value: 0.75, average: 0.75 });
    await request(makeApp(reader))
      .post(`/${story.id}/stickers/${slider.id}/slide`)
      .send({ value: 0.1 })
      .expect(409);
  });

  it('takes answers to a question, tells the author, and lets the author put one away', async () => {
    const author = userId('author');
    const reader = userId('reader');
    const story = await stickerStory(author, [
      { kind: 'question', x: 0.5, y: 0.5, text: 'Ask me' },
    ]);
    const question = story.overlays[0];
    const res = await request(makeApp(reader))
      .post(`/${story.id}/stickers/${question.id}/answers`)
      .send({ text: '  Pizza?  ' })
      .expect(201);
    expect(res.body.state).toEqual({ answered: true });
    await request(makeApp(reader))
      .post(`/${story.id}/stickers/${question.id}/answers`)
      .send({ text: '' })
      .expect(400);
    const rows = await eventually(
      () => db.select().from(notifications).where(eq(notifications.recipientId, author)),
      (found) => found.length > 0,
    );
    expect(rows[0]).toMatchObject({
      type: 'story_answer',
      entityType: 'story',
      entityId: story.id,
    });

    const list = await request(makeApp(author))
      .get(`/${story.id}/stickers/${question.id}/responses`)
      .expect(200);
    expect(list.body.responses).toEqual([
      expect.objectContaining({ text: 'Pizza?', user: expect.objectContaining({ id: reader }) }),
    ]);
    const answerId = list.body.responses[0].id;
    await request(makeApp(reader))
      .delete(`/${story.id}/stickers/${question.id}/responses/${answerId}`)
      .expect(404);
    await request(makeApp(author))
      .delete(`/${story.id}/stickers/${question.id}/responses/${answerId}`)
      .expect(204);
    const after = await request(makeApp(author))
      .get(`/${story.id}/stickers/${question.id}/responses`)
      .expect(200);
    expect(after.body.total).toBe(0);
  });

  it('refuses answers to a shared answer', async () => {
    const author = userId('author');
    const reader = userId('reader');
    const story = await stickerStory(author, [
      { kind: 'question', x: 0.5, y: 0.5, text: 'Ask me', question: { answer: 'Pizza' } },
    ]);
    await request(makeApp(reader))
      .post(`/${story.id}/stickers/${story.overlays[0].id}/answers`)
      .send({ text: 'Me too' })
      .expect(400);
  });

  it('keeps and drops a countdown reminder', async () => {
    const author = userId('author');
    const reader = userId('reader');
    const story = await stickerStory(author, [
      { kind: 'countdown', x: 0.5, y: 0.5, text: 'Launch', countdown: { endsAt: IN_A_DAY() } },
    ]);
    const countdown = story.overlays[0];
    const on = await request(makeApp(reader))
      .put(`/${story.id}/stickers/${countdown.id}/reminder`)
      .expect(200);
    expect(on.body.state).toEqual({ reminded: true });
    const own = await request(makeApp(author)).get(`/${story.id}`).expect(200);
    expect(own.body.story.overlays[0].state).toEqual({ responders: 1 });
    const off = await request(makeApp(reader))
      .delete(`/${story.id}/stickers/${countdown.id}/reminder`)
      .expect(200);
    expect(off.body.state).toEqual({ reminded: false });
  });

  it('chains the stories that answer an "Add yours", and tells its author', async () => {
    const author = userId('author');
    const reader = userId('reader');
    const outsider = userId('outsider');
    const prompt = await stickerStory(author, [
      { kind: 'add_yours', x: 0.5, y: 0.5, text: 'Your pet' },
    ]);
    const sticker = prompt.overlays[0];
    const answer = await request(makeApp(reader))
      .post('/')
      .send({ kind: 'text', text: 'my cat', respondsTo: { overlayId: sticker.id } })
      .expect(201);
    expect(answer.body.story.respondsTo).toMatchObject({
      storyId: prompt.id,
      overlayId: sticker.id,
      prompt: 'Your pet',
    });
    await request(makeApp(reader))
      .post('/')
      .send({ kind: 'text', text: 'x', respondsTo: { overlayId: 'nope' } })
      .expect(404);

    const chain = await request(makeApp(outsider))
      .get(`/stickers/${sticker.id}/add-yours`)
      .expect(200);
    expect(chain.body.prompt).toMatchObject({
      storyId: prompt.id,
      text: 'Your pet',
      variant: 'prompt',
    });
    expect(chain.body.total).toBe(1);
    expect(chain.body.responses).toHaveLength(1);
    expect(chain.body.responses[0].story.id).toBe(answer.body.story.id);
    const seen = await request(makeApp(outsider)).get(`/${prompt.id}`).expect(200);
    expect(seen.body.story.overlays[0].state).toEqual({ responders: 1 });

    const rows = await eventually(
      () => db.select().from(notifications).where(eq(notifications.recipientId, author)),
      (found) => found.length > 0,
    );
    expect(rows[0]).toMatchObject({ type: 'story_add_yours', entityId: answer.body.story.id });

    mocks.hiddenProfiles.add(author);
    await request(makeApp(outsider)).get(`/stickers/${sticker.id}/add-yours`).expect(404);
  });

  it('blurs a reveal story until the reader replies or reacts', async () => {
    const author = userId('author');
    const reader = userId('reader');
    const reactor = userId('reactor');
    const res = await request(makeApp(author))
      .post('/')
      .send({
        kind: 'image',
        mediaId: 'secret-file',
        overlays: [
          { kind: 'reveal', x: 0.5, y: 0.5, text: 'Reply to see' },
          { kind: 'hashtag', x: 0.5, y: 0.2, text: 'hidden' },
        ],
      })
      .expect(201);
    const story = res.body.story;
    expect(story).toMatchObject({ revealed: true, url: 'https://cdn.test/secret-file' });

    const locked = await request(makeApp(reader)).get(`/${story.id}`).expect(200);
    expect(locked.body.story.revealed).toBe(false);
    expect(locked.body.story.url).toBeUndefined();
    expect(locked.body.story.overlays.map((layer: Layer) => layer.kind)).toEqual(['reveal']);

    await request(makeApp(reader))
      .post(`/${story.id}/replies`)
      .send({ text: 'Show me' })
      .expect(201);
    const open = await request(makeApp(reader)).get(`/${story.id}`).expect(200);
    expect(open.body.story).toMatchObject({ revealed: true, url: 'https://cdn.test/secret-file' });
    expect(open.body.story.overlays).toHaveLength(2);

    await request(makeApp(reactor))
      .post(`/${story.id}/reactions`)
      .send({ emoji: '🔥' })
      .expect(204);
    const reacted = await request(makeApp(reactor)).get(`/${story.id}`).expect(200);
    expect(reacted.body.story.revealed).toBe(true);
  });

  it('takes a canvas story of layers alone with its gradient', async () => {
    const author = userId('author');
    const res = await request(makeApp(author))
      .post('/')
      .send({
        kind: 'text',
        background: '#112233',
        backgroundEnd: '#445566',
        overlays: [{ kind: 'emoji', x: 0.5, y: 0.5, text: '🎉' }],
      })
      .expect(201);
    expect(res.body.story).toMatchObject({ background: '#112233', backgroundEnd: '#445566' });
    expect(res.body.story.text).toBeUndefined();
  });
});
