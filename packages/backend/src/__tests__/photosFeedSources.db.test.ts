/**
 * The photos feed's two sources against real rows: the SQL half of the photo rule
 * (`mtn/feed/photos.ts`), and what each source leaves out. Every assertion is
 * narrowed to this file's own posts, so the shared database's other rows never
 * reach one.
 *
 * Each excluded fixture is given MORE engagement than the photos that qualify, so
 * a predicate that stopped excluding it would put it at the head of the trending
 * pool rather than somewhere an assertion could miss it.
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { PostType, PostVisibility, type MediaItem } from '@mention/shared-types';
import { closePostgres, connectPostgres, getDb } from '../db/postgres';
import { posts } from '../db/schema/posts';
import {
  followedPhotosSource,
  readTrendingPhotoPool,
  resetTrendingPhotoPool,
  trendingPhotosSource,
} from '../mtn/feed/engine/sources/photoSources';
import type { CandidatePost, FeedEngineContext } from '../mtn/feed/engine/types';
import { clearPostScope, postScope, seedPost } from './helpers/postFixtures';

const scope = postScope(`photos-feed-${randomUUID()}`);
const A = scope.user('a');
const B = scope.user('b');
const VIEWER = scope.user('viewer');

const MINUTE = 60_000;
const NOW = Date.now();
const ago = (minutes: number) => new Date(NOW - minutes * MINUTE);

const mine = new Set<string>();
const ids: Record<string, string> = {};

function image(width: number, height: number, overrides: Partial<MediaItem> = {}): MediaItem {
  return { id: `file-${randomUUID()}`, type: 'image', width, height, ...overrides };
}

async function seed(
  label: string,
  likes: number,
  overrides: Parameters<typeof seedPost>[1],
): Promise<string> {
  const record = await seedPost(scope, {
    type: PostType.IMAGE,
    content: { variants: [{ source: 'author', text: label, tag: 'en' }] },
    ...overrides,
  });
  // Through an UPDATE, as the engagement write path does, so the triggers run.
  await getDb().update(posts).set({ statsLikesCount: likes }).where(eq(posts.id, record.id));
  mine.add(record.id);
  ids[label] = record.id;
  return record.id;
}

function onlyMine(page: CandidatePost[] | { id: string }[]): string[] {
  return page.map((post) => String(post.id)).filter((id) => mine.has(id));
}

const TOP = 9_000_000;

beforeAll(async () => {
  await connectPostgres();
  const media = (...items: MediaItem[]) => ({
    variants: [{ source: 'author' as const, text: 'a photo', tag: 'en' }],
    media: items,
  });

  // The three that qualify.
  await seed('landA', TOP + 3, {
    oxyUserId: A,
    createdAt: ago(30),
    content: media(image(4000, 3000)),
  });
  await seed('portA', TOP + 2, {
    oxyUserId: A,
    createdAt: ago(20),
    content: media(image(3000, 4000)),
  });
  await seed('landB', TOP + 1, {
    oxyUserId: B,
    createdAt: ago(10),
    content: media(image(2048, 1536)),
  });

  // Everything else is A's, so the followed source is asked about it too.
  const excluded = TOP + 100;
  await seed('video', excluded, {
    oxyUserId: A,
    type: PostType.VIDEO,
    createdAt: ago(5),
    content: media({ id: `file-${randomUUID()}`, type: 'video', width: 1920, height: 1080 }),
  });
  await seed('gif', excluded, {
    oxyUserId: A,
    createdAt: ago(5),
    content: media(image(2000, 2000, { type: 'gif' })),
  });
  await seed('small', excluded, {
    oxyUserId: A,
    createdAt: ago(5),
    content: media(image(800, 600)),
  });
  await seed('remote', excluded, {
    oxyUserId: A,
    createdAt: ago(5),
    content: media(image(4000, 3000, { id: `https://remote.example/${randomUUID()}.jpg` })),
  });
  await seed('followersOnly', excluded, {
    oxyUserId: A,
    visibility: PostVisibility.FOLLOWERS_ONLY,
    createdAt: ago(5),
    content: media(image(4000, 3000)),
  });
  await seed('sensitive', excluded, {
    oxyUserId: A,
    metadata: { isSensitive: true },
    createdAt: ago(5),
    content: media(image(4000, 3000)),
  });
  await seed('nsfwTag', excluded, {
    oxyUserId: A,
    hashtags: ['nsfw'],
    createdAt: ago(5),
    content: media(image(4000, 3000)),
  });
  await seed('reply', excluded, {
    oxyUserId: A,
    parentPostId: ids.landA,
    createdAt: ago(4),
    content: media(image(4000, 3000)),
  });
  await seed('textOnly', excluded, {
    oxyUserId: A,
    type: PostType.TEXT,
    createdAt: ago(4),
  });
});

afterAll(async () => {
  resetTrendingPhotoPool();
  await clearPostScope(scope);
  await closePostgres();
});

describe('the trending photo pool', () => {
  it('holds public, sensitive-free photo roots only, each with its orientation', async () => {
    const pool = (await readTrendingPhotoPool()).filter((photo) => mine.has(photo.id));
    expect(pool.map((photo) => photo.id).sort()).toEqual([ids.landA, ids.portA, ids.landB].sort());
    const orientation = new Map(pool.map((photo) => [photo.id, photo.orientation]));
    expect(orientation.get(ids.landA)).toBe('landscape');
    expect(orientation.get(ids.portA)).toBe('portrait');
    expect(orientation.get(ids.landB)).toBe('landscape');
    // Each orientation keeps its engagement order.
    expect(
      pool.filter((photo) => photo.orientation === 'landscape').map((photo) => photo.id),
    ).toEqual([ids.landA, ids.landB]);
  });
});

describe('trendingPhotos', () => {
  async function gather(ctx: FeedEngineContext): Promise<string[]> {
    resetTrendingPhotoPool();
    return onlyMine(await trendingPhotosSource.gather(ctx, {}, 400));
  }

  it('serves the pool as full records, the photo media included', async () => {
    resetTrendingPhotoPool();
    const page = (await trendingPhotosSource.gather({}, {}, 400)).filter((post) =>
      mine.has(post.id),
    );
    expect(page.map((post) => post.id).sort()).toEqual([ids.landA, ids.portA, ids.landB].sort());
    for (const post of page) expect(post.content?.media?.[0]?.type).toBe('image');
  });

  it('leaves out what the reader has seen', async () => {
    expect(await gather({ seenPostIds: [ids.landA] })).not.toContain(ids.landA);
  });

  it('leaves out blocked and muted authors', async () => {
    const muted = await gather({ currentUserId: VIEWER, excludedAuthorIds: [B] });
    expect(muted).not.toContain(ids.landB);
    expect(muted).toContain(ids.landA);
    const blocked = await gather({
      currentUserId: VIEWER,
      viewerPrivacy: { blockedIds: [A], restrictedIds: [] },
    });
    expect(blocked).toEqual([ids.landB]);
  });
});

describe('followedPhotos', () => {
  const following = (extra: Partial<FeedEngineContext> = {}): FeedEngineContext => ({
    currentUserId: VIEWER,
    followingIds: [A],
    ...extra,
  });

  it("serves the followed accounts' public photo roots, newest first", async () => {
    const page = onlyMine(await followedPhotosSource.gather(following(), {}, 50));
    expect(page).toEqual([ids.portA, ids.landA]);
  });

  it('serves nothing signed out, and nothing of a muted or blocked account', async () => {
    expect(await followedPhotosSource.gather({ followingIds: [A] }, {}, 50)).toEqual([]);
    expect(
      onlyMine(await followedPhotosSource.gather(following({ excludedAuthorIds: [A] }), {}, 50)),
    ).toEqual([]);
    expect(
      onlyMine(
        await followedPhotosSource.gather(
          following({ userBehavior: { mutedAuthors: [A] } } as Partial<FeedEngineContext>),
          {},
          50,
        ),
      ),
    ).toEqual([]);
  });

  it('leaves out what the reader has seen', async () => {
    const page = onlyMine(
      await followedPhotosSource.gather(following({ seenPostIds: [ids.portA] }), {}, 50),
    );
    expect(page).toEqual([ids.landA]);
  });
});
