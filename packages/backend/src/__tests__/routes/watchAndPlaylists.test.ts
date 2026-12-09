/**
 * `/watch/history` and `/playlists` against real rows: the throttled position upsert, pausing,
 * clearing and paging the history, the resume position hydration reads, and playlists — who may
 * open one, Watch later, dense ordering through add / remove / move / reorder, and the cascade
 * from a deleted post. Reading a post (`canRequestReadPost`, `loadReadablePosts`) and the follow
 * graph are faked; their own suites cover them.
 */

import express from 'express';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { eq, inArray } from 'drizzle-orm';
import { PostType } from '@mention/shared-types';

const mocks = vi.hoisted(() => ({
  /** Post ids the viewer may not read. */
  unreadable: new Set<string>(),
  /** Pairs `viewer>owner` where the viewer follows the owner. */
  follows: new Set<string>(),
}));

vi.mock('../../services/posts/access/postReadAccess', () => ({
  canRequestReadPost: async (_req: unknown, postId: string) => !mocks.unreadable.has(postId),
}));

vi.mock('../../services/posts/postBatchReads', () => ({
  loadReadablePosts: async (_req: unknown, ids: readonly string[]) =>
    ids.filter((id) => !mocks.unreadable.has(id)).map((id) => ({ id, user: { id: 'author' } })),
}));

vi.mock('../../utils/privacyHelpers', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../utils/privacyHelpers')>()),
  checkFollowAccess: async (viewerId: string, ownerId: string) =>
    mocks.follows.has(`${viewerId}>${ownerId}`),
}));

vi.mock('../../utils/oxyHelpers', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../utils/oxyHelpers')>()),
  createScopedOxyClient: () => ({}),
}));

import { closePostgres, connectPostgres, getDb } from '../../db/postgres';
import { deletePostRecord } from '../../db/posts/postRepository';
import { userSettings } from '../../db/schema/userProfile';
import {
  playlistItems,
  playlists,
  watchHistory,
  watchHistorySettings,
} from '../../db/schema/watch';
import watchRouter from '../../routes/watch.routes';
import playlistsRouter, { publicPlaylistsRouter } from '../../routes/playlists.routes';
import { populateViewerInteractions } from '../../services/posts/postHydration/viewerContext';
import type { ViewerContext } from '../../services/posts/postHydration/types';
import { clearPostScope, postScope, seedPosts } from '../helpers/postFixtures';

const scope = postScope('watch-playlists');
const createdUsers: string[] = [];

function user(label: string): string {
  const id = `oxy-watch-${label}-${randomUUID()}`;
  createdUsers.push(id);
  return id;
}

function makeApp(viewer: string | undefined) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    if (viewer) (req as typeof req & { user: { id: string } }).user = { id: viewer };
    next();
  });
  app.use('/watch', watchRouter);
  // The same order as `appRoutes.ts`: the public router first, the rest falls through.
  app.use('/playlists', publicPlaylistsRouter);
  app.use('/playlists', playlistsRouter);
  return app;
}

async function videos(n: number): Promise<string[]> {
  const records = await seedPosts(
    scope,
    Array.from({ length: n }, () => ({ type: PostType.VIDEO })),
  );
  return records.map((record) => record.id);
}

beforeAll(async () => {
  await connectPostgres();
});

beforeEach(() => {
  mocks.unreadable.clear();
  mocks.follows.clear();
});

afterEach(async () => {
  if (createdUsers.length > 0) {
    const db = getDb();
    await db.delete(watchHistory).where(inArray(watchHistory.oxyUserId, createdUsers));
    await db
      .delete(watchHistorySettings)
      .where(inArray(watchHistorySettings.oxyUserId, createdUsers));
    await db.delete(playlists).where(inArray(playlists.ownerOxyUserId, createdUsers));
    await db.delete(userSettings).where(inArray(userSettings.oxyUserId, createdUsers));
    createdUsers.length = 0;
  }
  await clearPostScope(scope);
});

afterAll(async () => {
  await closePostgres();
});

describe('watch history', () => {
  it('refuses a signed-out reader', async () => {
    await request(makeApp(undefined)).get('/watch/history').expect(401);
    await request(makeApp(undefined)).put('/watch/history/x').send({ position: 1 }).expect(401);
  });

  it('records a position, throttles a second report, and takes another video at once', async () => {
    const reader = user('reader');
    const [postId] = await videos(1);
    const app = makeApp(reader);

    const first = await request(app)
      .put(`/watch/history/${postId}`)
      .send({ position: 12.6, duration: 300 })
      .expect(200);
    expect(first.body).toEqual({ recorded: true });

    // Within the throttle window: nothing is written.
    const second = await request(app)
      .put(`/watch/history/${postId}`)
      .send({ position: 20 })
      .expect(200);
    expect(second.body).toEqual({ recorded: false });

    // Another of the post's videos is written at once, and the known duration is kept.
    const third = await request(app)
      .put(`/watch/history/${postId}`)
      .send({ position: 3, mediaIndex: 1 })
      .expect(200);
    expect(third.body).toEqual({ recorded: true });

    const [row] = await getDb()
      .select()
      .from(watchHistory)
      .where(eq(watchHistory.oxyUserId, reader));
    // Another video's length is not carried over to it.
    expect(row).toMatchObject({ postId, mediaIndex: 1, positionSec: 3, durationSec: null });
  });

  it('rewrites a row once the throttle window has passed', async () => {
    const reader = user('reader');
    const [postId] = await videos(1);
    await getDb()
      .insert(watchHistory)
      .values({
        oxyUserId: reader,
        postId,
        positionSec: 5,
        durationSec: 300,
        updatedAt: new Date(Date.now() - 60_000),
      });
    const res = await request(makeApp(reader))
      .put(`/watch/history/${postId}`)
      .send({ position: 40 })
      .expect(200);
    expect(res.body).toEqual({ recorded: true });
    const [row] = await getDb()
      .select({ positionSec: watchHistory.positionSec, durationSec: watchHistory.durationSec })
      .from(watchHistory)
      .where(eq(watchHistory.oxyUserId, reader));
    // The same video without a duration keeps the one already known.
    expect(row).toEqual({ positionSec: 40, durationSec: 300 });
  });

  it('answers 400 for a bad report and 404 for a post that does not exist', async () => {
    const reader = user('reader');
    const [postId] = await videos(1);
    const app = makeApp(reader);
    await request(app).put(`/watch/history/${postId}`).send({}).expect(400);
    await request(app).put(`/watch/history/${postId}`).send({ position: -1 }).expect(400);
    await request(app)
      .put(`/watch/history/${postId}`)
      .send({ position: 1, mediaIndex: 1.5 })
      .expect(400);
    await request(app)
      .put(`/watch/history/${postId}`)
      .send({ position: 1, duration: 0 })
      .expect(400);
    await request(app).put(`/watch/history/${randomUUID()}`).send({ position: 1 }).expect(404);
    // A post the reader may not read answers exactly like one that does not exist.
    const [hidden] = await videos(1);
    mocks.unreadable.add(hidden);
    await request(app).put(`/watch/history/${hidden}`).send({ position: 1 }).expect(404);
    expect(
      await getDb().select().from(watchHistory).where(eq(watchHistory.oxyUserId, reader)),
    ).toEqual([]);
  });

  it('records nothing while paused, and keeps what is there', async () => {
    const reader = user('reader');
    const [kept, skipped] = await videos(2);
    const app = makeApp(reader);
    await request(app).put(`/watch/history/${kept}`).send({ position: 1 }).expect(200);

    await request(app).put('/watch/history/settings').send({ paused: 'yes' }).expect(400);
    const paused = await request(app)
      .put('/watch/history/settings')
      .send({ paused: true })
      .expect(200);
    expect(paused.body).toEqual({ paused: true });
    expect((await request(app).get('/watch/history/settings').expect(200)).body).toEqual({
      paused: true,
    });

    const res = await request(app).put(`/watch/history/${skipped}`).send({ position: 1 });
    expect(res.body).toEqual({ recorded: false });
    const history = await request(app).get('/watch/history').expect(200);
    expect(history.body.items.map((item: { postId: string }) => item.postId)).toEqual([kept]);
  });

  it('pages newest first, attaches readable posts, and clears one or all', async () => {
    const reader = user('reader');
    const [a, b, c] = await videos(3);
    mocks.unreadable.add(b);
    const now = Date.now();
    await getDb()
      .insert(watchHistory)
      .values([
        { oxyUserId: reader, postId: a, positionSec: 10.9, updatedAt: new Date(now - 3000) },
        { oxyUserId: reader, postId: b, positionSec: 20, updatedAt: new Date(now - 2000) },
        { oxyUserId: reader, postId: c, positionSec: 30, updatedAt: new Date(now - 1000) },
      ]);
    const app = makeApp(reader);

    const first = await request(app).get('/watch/history?limit=2').expect(200);
    expect(first.body.items.map((item: { postId: string }) => item.postId)).toEqual([c, b]);
    expect(first.body.items[0].post).toEqual({ id: c, user: { id: 'author' } });
    expect(first.body.items[1].post).toBeUndefined();
    expect(first.body.hasMore).toBe(true);

    const second = await request(app)
      .get(`/watch/history?limit=2&cursor=${encodeURIComponent(first.body.nextCursor)}`)
      .expect(200);
    expect(second.body.items).toEqual([
      expect.objectContaining({ postId: a, position: 10, mediaIndex: 0, duration: null }),
    ]);
    expect(second.body.hasMore).toBe(false);
    await request(app).get('/watch/history?cursor=nonsense').expect(400);

    const positions = await request(app)
      .get(`/watch/history/positions?postIds=${a},${c},${randomUUID()}`)
      .expect(200);
    expect(positions.body.positions).toEqual({
      [a]: { position: 10, mediaIndex: 0 },
      [c]: { position: 30, mediaIndex: 0 },
    });

    await request(app).delete(`/watch/history/${c}`).expect(204);
    const afterOne = await request(app).get('/watch/history').expect(200);
    expect(afterOne.body.items.map((item: { postId: string }) => item.postId)).toEqual([b, a]);
    await request(app).delete('/watch/history').expect(204);
    expect((await request(app).get('/watch/history').expect(200)).body.items).toEqual([]);
  });

  it('gives hydration the resume position of the video posts asked for', async () => {
    const reader = user('reader');
    const [watched, unwatched] = await videos(2);
    await getDb()
      .insert(watchHistory)
      .values({ oxyUserId: reader, postId: watched, positionSec: 42.5, mediaIndex: 2 });
    const context = {
      viewerId: reader,
      likedPosts: new Set<string>(),
      downvotedPosts: new Set<string>(),
      savedPosts: new Set<string>(),
      boostedPosts: new Set<string>(),
    } as unknown as ViewerContext;
    await populateViewerInteractions([watched, unwatched], context, [watched, unwatched]);
    expect(context.resumePositions).toEqual(new Map([[watched, { position: 42, mediaIndex: 2 }]]));

    // No video post asked for: no read at all.
    const textOnly = { ...context, resumePositions: undefined } as ViewerContext;
    await populateViewerInteractions([watched], textOnly, []);
    expect(textOnly.resumePositions).toBeUndefined();
  });

  it('goes with its post', async () => {
    const reader = user('reader');
    const [postId] = await videos(1);
    await request(makeApp(reader))
      .put(`/watch/history/${postId}`)
      .send({ position: 1 })
      .expect(200);
    await deletePostRecord(postId, undefined);
    const rows = await getDb()
      .select()
      .from(watchHistory)
      .where(eq(watchHistory.oxyUserId, reader));
    expect(rows).toEqual([]);
  });
});

describe('playlists', () => {
  async function create(owner: string, body: Record<string, unknown>) {
    const res = await request(makeApp(owner)).post('/playlists').send(body).expect(201);
    return res.body.playlist as { id: string; visibility: string; itemCount: number };
  }

  it('creates a private playlist by default and validates its fields', async () => {
    const owner = user('owner');
    const playlist = await create(owner, { title: '  Trips  ', description: '' });
    expect(playlist).toMatchObject({
      ownerId: owner,
      kind: 'playlist',
      title: 'Trips',
      description: null,
      visibility: 'private',
      itemCount: 0,
      coverPostId: null,
    });
    const app = makeApp(owner);
    await request(app).post('/playlists').send({ title: '' }).expect(400);
    await request(app)
      .post('/playlists')
      .send({ title: 'x'.repeat(151) })
      .expect(400);
    await request(app).post('/playlists').send({ title: 'a', visibility: 'friends' }).expect(400);
    await request(makeApp(undefined)).post('/playlists').send({ title: 'a' }).expect(401);

    const list = await request(app).get('/playlists').expect(200);
    expect(list.body.playlists.map((p: { id: string }) => p.id)).toEqual([playlist.id]);
  });

  it('shows a playlist to others only when public or unlisted and the profile is visible', async () => {
    const owner = user('owner');
    const reader = user('reader');
    const priv = await create(owner, { title: 'Private' });
    const unlisted = await create(owner, { title: 'Unlisted', visibility: 'unlisted' });
    const pub = await create(owner, { title: 'Public', visibility: 'public' });

    await request(makeApp(owner)).get(`/playlists/${priv.id}`).expect(200);
    await request(makeApp(reader)).get(`/playlists/${priv.id}`).expect(404);
    await request(makeApp(undefined)).get(`/playlists/${unlisted.id}`).expect(200);
    await request(makeApp(reader)).get(`/playlists/${pub.id}`).expect(200);
    await request(makeApp(reader)).get(`/playlists/${randomUUID()}`).expect(404);

    const listed = await request(makeApp(undefined)).get(`/playlists/users/${owner}`).expect(200);
    expect(listed.body.playlists.map((p: { id: string }) => p.id)).toEqual([pub.id]);

    // A followers-only profile: its followers only.
    await getDb()
      .insert(userSettings)
      .values({ oxyUserId: owner, privacyProfileVisibility: 'followers_only' });
    await request(makeApp(reader)).get(`/playlists/${pub.id}`).expect(404);
    expect(
      (await request(makeApp(reader)).get(`/playlists/users/${owner}`).expect(200)).body.playlists,
    ).toEqual([]);
    mocks.follows.add(`${reader}>${owner}`);
    await request(makeApp(reader)).get(`/playlists/${pub.id}`).expect(200);
  });

  it('only lets the owner change a playlist', async () => {
    const owner = user('owner');
    const other = user('other');
    const playlist = await create(owner, { title: 'Mine', visibility: 'public' });
    const [postId] = await videos(1);
    await request(makeApp(other)).put(`/playlists/${playlist.id}`).send({ title: 'x' }).expect(404);
    await request(makeApp(other)).delete(`/playlists/${playlist.id}`).expect(404);
    await request(makeApp(other))
      .post(`/playlists/${playlist.id}/items`)
      .send({ postId })
      .expect(404);

    const updated = await request(makeApp(owner))
      .put(`/playlists/${playlist.id}`)
      .send({ title: 'Renamed', visibility: 'unlisted', coverPostId: postId })
      .expect(200);
    expect(updated.body.playlist).toMatchObject({
      title: 'Renamed',
      visibility: 'unlisted',
      coverPostId: postId,
    });
    await request(makeApp(owner)).delete(`/playlists/${playlist.id}`).expect(204);
    await request(makeApp(owner)).get(`/playlists/${playlist.id}`).expect(404);
  });

  it('makes one Watch later on first use, private and fixed', async () => {
    const owner = user('owner');
    const [postId] = await videos(1);
    const app = makeApp(owner);
    await request(makeApp(undefined)).get('/playlists/watch-later').expect(401);

    const [first, second] = await Promise.all([
      request(app).get('/playlists/watch-later').expect(200),
      request(app).post('/playlists/watch-later/items').send({ postId }),
    ]);
    expect(first.body.playlist).toMatchObject({ kind: 'watch_later', visibility: 'private' });
    expect(second.status).toBe(201);
    expect(second.body.playlist.id).toBe(first.body.playlist.id);
    const rows = await getDb()
      .select({ id: playlists.id })
      .from(playlists)
      .where(eq(playlists.ownerOxyUserId, owner));
    expect(rows).toHaveLength(1);

    await request(app).put('/playlists/watch-later').send({ title: 'Later' }).expect(400);
    await request(app).put('/playlists/watch-later').send({ visibility: 'public' }).expect(400);
    await request(app).delete('/playlists/watch-later').expect(400);
    await request(makeApp(user('other')))
      .get(`/playlists/${first.body.playlist.id}`)
      .expect(404);
  });

  it('keeps positions dense through add, remove, move and reorder', async () => {
    const owner = user('owner');
    const playlist = await create(owner, { title: 'Order' });
    const [a, b, c, d] = await videos(4);
    const app = makeApp(owner);
    const order = async () =>
      (await request(app).get(`/playlists/${playlist.id}`).expect(200)).body.items.map(
        (item: { postId: string; position: number }) => [item.postId, item.position],
      );

    for (const postId of [a, b, c]) {
      await request(app).post(`/playlists/${playlist.id}/items`).send({ postId }).expect(201);
    }
    // At the front: the rest move down one.
    const added = await request(app)
      .post(`/playlists/${playlist.id}/items`)
      .send({ postId: d, position: 0 })
      .expect(201);
    expect(added.body.playlist).toMatchObject({ itemCount: 4, coverPostId: d });
    expect(await order()).toEqual([
      [d, 0],
      [a, 1],
      [b, 2],
      [c, 3],
    ]);

    // Already there: left where it is.
    const again = await request(app)
      .post(`/playlists/${playlist.id}/items`)
      .send({ postId: b, position: 0 })
      .expect(200);
    expect(again.body).toMatchObject({ added: false, item: { postId: b, position: 2 } });

    await request(app).delete(`/playlists/${playlist.id}/items/${a}`).expect(200);
    expect(await order()).toEqual([
      [d, 0],
      [b, 1],
      [c, 2],
    ]);

    await request(app)
      .patch(`/playlists/${playlist.id}/items`)
      .send({ postId: d, position: 99 })
      .expect(200);
    expect(await order()).toEqual([
      [b, 0],
      [c, 1],
      [d, 2],
    ]);

    await request(app)
      .patch(`/playlists/${playlist.id}/items`)
      .send({ postIds: [c, b] })
      .expect(400);
    await request(app)
      .patch(`/playlists/${playlist.id}/items`)
      .send({ postIds: [c, c, b] })
      .expect(400);
    await request(app)
      .patch(`/playlists/${playlist.id}/items`)
      .send({ postIds: [d, c, b] })
      .expect(200);
    expect(await order()).toEqual([
      [d, 0],
      [c, 1],
      [b, 2],
    ]);

    const removed = await request(app)
      .delete(`/playlists/${playlist.id}/items`)
      .send({ postId: c })
      .expect(200);
    expect(removed.body).toMatchObject({ removed: true, playlist: { itemCount: 2 } });
    expect(await order()).toEqual([
      [d, 0],
      [b, 1],
    ]);
  });

  it('pages items in order and hides a post the reader may not read', async () => {
    const owner = user('owner');
    const playlist = await create(owner, { title: 'Paged', visibility: 'public' });
    const ids = await videos(3);
    const app = makeApp(owner);
    for (const postId of ids) {
      await request(app).post(`/playlists/${playlist.id}/items`).send({ postId }).expect(201);
    }
    mocks.unreadable.add(ids[1]);
    const first = await request(app).get(`/playlists/${playlist.id}?limit=2`).expect(200);
    expect(first.body.items.map((item: { postId: string }) => item.postId)).toEqual(
      ids.slice(0, 2),
    );
    expect(first.body.items[1].post).toBeUndefined();
    expect(first.body.hasMore).toBe(true);
    const second = await request(app)
      .get(`/playlists/${playlist.id}?limit=2&cursor=${first.body.nextCursor}`)
      .expect(200);
    expect(second.body.items.map((item: { postId: string }) => item.postId)).toEqual([ids[2]]);
    expect(second.body.hasMore).toBe(false);

    // Adding a post the owner may not read is refused.
    const [hidden] = await videos(1);
    mocks.unreadable.add(hidden);
    await request(app).post(`/playlists/${playlist.id}/items`).send({ postId: hidden }).expect(404);
  });

  it('answers which playlists hold a post, and lets a deleted post leave them', async () => {
    const owner = user('owner');
    const one = await create(owner, { title: 'One' });
    const two = await create(owner, { title: 'Two' });
    const [postId] = await videos(1);
    const app = makeApp(owner);
    await request(app).post(`/playlists/${one.id}/items`).send({ postId }).expect(201);
    await request(app).post(`/playlists/${two.id}/items`).send({ postId }).expect(201);
    const containing = await request(app).get(`/playlists/containing/${postId}`).expect(200);
    expect([...containing.body.playlistIds].sort()).toEqual([one.id, two.id].sort());
    await request(makeApp(undefined)).get(`/playlists/containing/${postId}`).expect(401);

    await deletePostRecord(postId, undefined);
    const items = await getDb()
      .select()
      .from(playlistItems)
      .where(inArray(playlistItems.playlistId, [one.id, two.id]));
    expect(items).toEqual([]);
  });

  it('closes the hole a deleted post leaves before the next change', async () => {
    const owner = user('owner');
    const playlist = await create(owner, { title: 'Holes' });
    const [a, b, c, d] = await videos(4);
    const app = makeApp(owner);
    for (const postId of [a, b, c]) {
      await request(app).post(`/playlists/${playlist.id}/items`).send({ postId }).expect(201);
    }
    await deletePostRecord(b, undefined);
    const added = await request(app)
      .post(`/playlists/${playlist.id}/items`)
      .send({ postId: d })
      .expect(201);
    expect(added.body.item).toMatchObject({ postId: d, position: 2 });
    const detail = await request(app).get(`/playlists/${playlist.id}`).expect(200);
    expect(
      detail.body.items.map((item: { postId: string; position: number }) => [
        item.postId,
        item.position,
      ]),
    ).toEqual([
      [a, 0],
      [c, 1],
      [d, 2],
    ]);
  });
});
