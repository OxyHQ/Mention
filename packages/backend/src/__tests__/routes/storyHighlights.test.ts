import { lookupManyOf } from '../helpers/oxyLookup';
/**
 * The story archive and highlights against real rows: the archive is the author's alone, newest
 * first and paged; a highlight gathers the author's own stories (down ones too) in their order;
 * who sees which highlight (profile access, each story's audience); editing, the cover's
 * fallbacks, and what a deleted story or highlight leaves. Oxy (follows, profile access,
 * identities) is faked, as in `stories.test.ts`.
 */

import express from 'express';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { eq, inArray } from 'drizzle-orm';

import { adultSafetyFixture } from '../helpers/adultSafety';

const mocks = vi.hoisted(() => ({
  getUsersByIds: vi.fn(),
  following: vi.fn(),
  hiddenProfiles: new Set<string>(),
  ensurePublic: vi.fn(async () => undefined),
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
  profilesVisibleTo: async (_requester: unknown, ids: readonly string[]) =>
    new Set(ids.filter((id) => !mocks.hiddenProfiles.has(id))),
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

vi.mock('../../services/posts/access/postMediaVisibility', () => ({
  ensurePostMediaPublic: mocks.ensurePublic,
}));

vi.mock('../../services/posts/PostCreationService', () => ({
  postCreationService: { create: vi.fn() },
}));

import { closePostgres, connectPostgres, type Database } from '../../db/postgres';
import {
  stories,
  storyCloseFriends,
  storyHighlightItems,
  storyHighlights,
} from '../../db/schema/stories';
import storiesRouter from '../../routes/stories.routes';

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

/** A story of `author` posted `hoursAgo` hours ago (down once that is past 24). */
async function story(
  author: string,
  hoursAgo: number,
  overrides: Partial<typeof stories.$inferInsert> = {},
): Promise<string> {
  const createdAt = new Date(Date.now() - hoursAgo * 3600_000);
  const [row] = await db
    .insert(stories)
    .values({
      oxyUserId: author,
      kind: 'image',
      mediaId: `file-${randomUUID()}`,
      createdAt,
      expiresAt: new Date(createdAt.getTime() + 24 * 3600_000),
      ...overrides,
    })
    .returning({ id: stories.id });
  return row.id;
}

function createHighlight(author: string, body: Record<string, unknown>) {
  return request(makeApp(author)).post('/highlights').send(body);
}

beforeAll(async () => {
  db = await connectPostgres();
});

beforeEach(() => {
  vi.clearAllMocks();
  mocks.hiddenProfiles.clear();
  mocks.getUsersByIds.mockImplementation(async (ids: string[]) =>
    ids.map((id) => ({ id, username: id.slice(4, 12), name: { displayName: id } })),
  );
  mocks.following.mockResolvedValue([]);
});

afterEach(async () => {
  if (createdUserIds.length > 0) {
    await db.delete(storyHighlights).where(inArray(storyHighlights.oxyUserId, createdUserIds));
    await db.delete(stories).where(inArray(stories.oxyUserId, createdUserIds));
    await db
      .delete(storyCloseFriends)
      .where(inArray(storyCloseFriends.ownerOxyUserId, createdUserIds));
    createdUserIds.length = 0;
  }
});

afterAll(async () => {
  await closePostgres();
});

describe('GET /stories/archive', () => {
  it("lists the reader's own stories, up and down, newest first, a page at a time", async () => {
    const author = userId('author');
    const other = userId('other');
    const ids: string[] = [];
    // 31 stories an hour apart: a page of 30 and one more.
    for (let hour = 0; hour < 31; hour += 1) ids.push(await story(author, hour * 30));
    await story(other, 1);

    const first = await request(makeApp(author)).get('/archive').expect(200);
    expect(first.body.items.map((item: { id: string }) => item.id)).toEqual(ids.slice(0, 30));
    expect(first.body.items[0].viewerCount).toBe(0);
    expect(first.body.nextCursor).toEqual(expect.any(String));

    const second = await request(makeApp(author))
      .get('/archive')
      .query({ cursor: first.body.nextCursor })
      .expect(200);
    expect(second.body.items.map((item: { id: string }) => item.id)).toEqual([ids[30]]);
    expect(second.body.nextCursor).toBeUndefined();

    await request(makeApp(author)).get('/archive').query({ cursor: 'nope' }).expect(400);
    await request(makeApp(undefined)).get('/archive').expect(401);
  });
});

describe('POST /stories/highlights', () => {
  it("gathers the author's own stories, down ones too, in the order given", async () => {
    const author = userId('author');
    const old = await story(author, 72);
    const recent = await story(author, 1);
    const res = await createHighlight(author, {
      title: '  Summer ',
      storyIds: [recent, old],
      coverStoryId: old,
    }).expect(201);

    expect(res.body.isOwn).toBe(true);
    expect(res.body.highlight).toMatchObject({
      title: 'Summer',
      itemCount: 2,
      coverStoryId: old,
    });
    expect(res.body.highlight.coverUrl).toMatch(/^https:\/\/cdn\.test\/file-/);
    expect(res.body.items.map((item: { id: string }) => item.id)).toEqual([recent, old]);
  });

  it("refuses someone else's story, a cover outside the highlight and a missing title", async () => {
    const author = userId('author');
    const other = userId('other');
    const mine = await story(author, 30);
    const theirs = await story(other, 30);
    const refused = await createHighlight(author, { title: 'x', storyIds: [mine, theirs] });
    expect(refused.status).toBe(400);
    expect(refused.body.code).toBe('STORY_NOT_IN_ARCHIVE');
    await createHighlight(author, { title: 'x', storyIds: [mine], coverStoryId: theirs }).expect(
      400,
    );
    await createHighlight(author, { title: '', storyIds: [mine] }).expect(400);
    expect(
      await db.select().from(storyHighlights).where(eq(storyHighlights.oxyUserId, author)),
    ).toEqual([]);
  });

  it('makes an uploaded cover public, as a story picture is', async () => {
    const author = userId('author');
    const mine = await story(author, 30);
    const res = await createHighlight(author, {
      title: 'Cover',
      storyIds: [mine],
      coverMediaId: 'upload-1',
    }).expect(201);
    expect(res.body.highlight.coverUrl).toBe('https://cdn.test/upload-1');
    expect(mocks.ensurePublic).toHaveBeenCalledWith(expect.anything(), {
      media: [{ id: 'upload-1', type: 'image' }],
    });
  });
});

describe('who sees a highlight', () => {
  it('shows it by the profile and each story audience, and hides one with nothing to show', async () => {
    const author = userId('author');
    const friend = userId('friend');
    const stranger = userId('stranger');
    const blocked = userId('blocked');
    await db.insert(storyCloseFriends).values({ ownerOxyUserId: author, memberOxyUserId: friend });
    const open = await story(author, 50);
    const closeOnly = await story(author, 40, { audience: 'close_friends' });
    const mixed = (
      await createHighlight(author, { title: 'Mixed', storyIds: [open, closeOnly] }).expect(201)
    ).body.highlight.id;
    const secret = (
      await createHighlight(author, { title: 'Friends', storyIds: [closeOnly] }).expect(201)
    ).body.highlight.id;
    // Newest first; two highlights made back to back may share a millisecond, so say which is older.
    await db
      .update(storyHighlights)
      .set({ createdAt: new Date(Date.now() - 3600_000) })
      .where(eq(storyHighlights.id, mixed));

    const forFriend = await request(makeApp(friend)).get(`/highlights/users/${author}`).expect(200);
    expect(
      forFriend.body.highlights.map((h: { id: string; itemCount: number }) => [h.id, h.itemCount]),
    ).toEqual([
      [secret, 1],
      [mixed, 2],
    ]);
    // The author's choice of cover is theirs alone.
    expect(forFriend.body.highlights[0].coverStoryId).toBeUndefined();

    const forStranger = await request(makeApp(stranger))
      .get(`/highlights/users/${author}`)
      .expect(200);
    expect(
      forStranger.body.highlights.map((h: { id: string; itemCount: number }) => [
        h.id,
        h.itemCount,
      ]),
    ).toEqual([[mixed, 1]]);
    const strangerItems = await request(makeApp(stranger)).get(`/highlights/${mixed}`).expect(200);
    expect(strangerItems.body.items.map((item: { id: string }) => item.id)).toEqual([open]);
    expect(strangerItems.body.isOwn).toBe(false);
    await request(makeApp(stranger)).get(`/highlights/${secret}`).expect(404);

    mocks.hiddenProfiles.add(author);
    const forBlocked = await request(makeApp(blocked))
      .get(`/highlights/users/${author}`)
      .expect(200);
    expect(forBlocked.body.highlights).toEqual([]);
    await request(makeApp(blocked)).get(`/highlights/${mixed}`).expect(404);
  });

  it('shows a down story through a highlight while the tray and the profile ring no longer do', async () => {
    const author = userId('author');
    const reader = userId('reader');
    mocks.following.mockResolvedValue([author]);
    const old = await story(author, 48);
    const id = (await createHighlight(author, { title: 'Old', storyIds: [old] }).expect(201)).body
      .highlight.id;

    expect((await request(makeApp(reader)).get('/tray').expect(200)).body.users).toEqual([]);
    expect(
      (await request(makeApp(reader)).get(`/users/${author}`).expect(200)).body.stories,
    ).toBeNull();
    const shown = await request(makeApp(reader)).get(`/highlights/${id}`).expect(200);
    expect(shown.body.items.map((item: { id: string }) => item.id)).toEqual([old]);
  });
});

describe('PATCH /stories/highlights/:id', () => {
  it('renames, reorders, and lets go of a cover story that leaves the highlight', async () => {
    const author = userId('author');
    const a = await story(author, 30);
    const b = await story(author, 31);
    const c = await story(author, 32);
    const id = (
      await createHighlight(author, { title: 'One', storyIds: [a, b], coverStoryId: b }).expect(201)
    ).body.highlight.id;

    const renamed = await request(makeApp(author))
      .patch(`/highlights/${id}`)
      .send({ title: 'Two' })
      .expect(200);
    expect(renamed.body.highlight).toMatchObject({ title: 'Two', coverStoryId: b });

    const reordered = await request(makeApp(author))
      .patch(`/highlights/${id}`)
      .send({ storyIds: [c, a] })
      .expect(200);
    expect(reordered.body.items.map((item: { id: string }) => item.id)).toEqual([c, a]);
    expect(reordered.body.highlight.coverStoryId).toBeUndefined();

    const image = await request(makeApp(author))
      .patch(`/highlights/${id}`)
      .send({ coverMediaId: 'upload-2' })
      .expect(200);
    expect(image.body.highlight).toMatchObject({
      coverMediaId: 'upload-2',
      coverUrl: 'https://cdn.test/upload-2',
    });
    const backToStory = await request(makeApp(author))
      .patch(`/highlights/${id}`)
      .send({ coverStoryId: a })
      .expect(200);
    expect(backToStory.body.highlight.coverStoryId).toBe(a);
    expect(backToStory.body.highlight.coverMediaId).toBeUndefined();
  });

  it("refuses anyone but the author, and a story that is not the author's", async () => {
    const author = userId('author');
    const other = userId('other');
    const mine = await story(author, 30);
    const theirs = await story(other, 30);
    const id = (await createHighlight(author, { title: 'Mine', storyIds: [mine] }).expect(201)).body
      .highlight.id;
    await request(makeApp(other)).patch(`/highlights/${id}`).send({ title: 'x' }).expect(404);
    await request(makeApp(author))
      .patch(`/highlights/${id}`)
      .send({ storyIds: [theirs] })
      .expect(400);
  });
});

describe('deleting', () => {
  it('a story leaves every highlight; an emptied highlight stays for its author only', async () => {
    const author = userId('author');
    const reader = userId('reader');
    const only = await story(author, 30);
    const id = (
      await createHighlight(author, { title: 'Gone', storyIds: [only], coverStoryId: only }).expect(
        201,
      )
    ).body.highlight.id;

    await request(makeApp(author)).delete(`/${only}`).expect(204);
    expect(
      await db.select().from(storyHighlightItems).where(eq(storyHighlightItems.highlightId, id)),
    ).toEqual([]);
    const [row] = await db.select().from(storyHighlights).where(eq(storyHighlights.id, id));
    expect(row.coverStoryId).toBeNull();

    const own = await request(makeApp(author)).get(`/highlights/users/${author}`).expect(200);
    expect(own.body.highlights).toHaveLength(1);
    expect(own.body.highlights[0].itemCount).toBe(0);
    const others = await request(makeApp(reader)).get(`/highlights/users/${author}`).expect(200);
    expect(others.body.highlights).toEqual([]);
  });

  it('a highlight goes for its author alone, and its stories stay in the archive', async () => {
    const author = userId('author');
    const other = userId('other');
    const kept = await story(author, 30);
    const id = (await createHighlight(author, { title: 'Bye', storyIds: [kept] }).expect(201)).body
      .highlight.id;
    await request(makeApp(other)).delete(`/highlights/${id}`).expect(404);
    await request(makeApp(author)).delete(`/highlights/${id}`).expect(204);
    await request(makeApp(author)).get(`/highlights/${id}`).expect(404);
    const archive = await request(makeApp(author)).get('/archive').expect(200);
    expect(archive.body.items.map((item: { id: string }) => item.id)).toEqual([kept]);
  });
});
