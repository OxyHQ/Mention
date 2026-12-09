/**
 * The queries behind Subscriptions (`following_videos`), a channel's videos sorted by views or
 * oldest first, and `GET /search`'s video filters and `sort=views`, against real rows. Every
 * query here is scoped to this file's own authors, so the shared database's other rows never
 * reach an assertion.
 */

import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { and, eq, inArray, type SQL } from 'drizzle-orm';
import { PostType, type MediaItem } from '@mention/shared-types';
import { closePostgres, connectPostgres, getDb } from '../db/postgres';
import { posts } from '../db/schema/posts';
import { followingSource } from '../mtn/feed/engine/sources/forYouSources';
import { authoredSource } from '../mtn/feed/engine/sources/userSources';
import type { CandidatePost } from '../mtn/feed/engine/types';
import { findPostSearchPageByViews } from '../services/search/postSearch';
import {
  decodeViewsCursor,
  videoSearchConditions,
  viewsKeyset,
} from '../services/search/videoSearchFilters';
import { clearPostScope, postScope, seedPost } from './helpers/postFixtures';

const scope = postScope(`watch-feeds-${randomUUID()}`);
const AUTHOR = scope.user('channel');
const OTHER = scope.user('other');
const VIEWER = scope.user('viewer');

/** Every fixture leads the corpus in `created_at`, so orderings are explicit. */
const HORIZON = Date.now() + 120_000;
function at(offsetMs: number): Date {
  return new Date(HORIZON + offsetMs);
}

function video(media: Partial<MediaItem> = {}): MediaItem {
  return { id: `file-${randomUUID()}`, type: 'video', ...media };
}

async function seedVideo(
  oxyUserId: string,
  createdAt: Date,
  options: {
    views?: number;
    media?: Partial<MediaItem>;
    text?: string;
    collaborator?: string;
    communityOxyUserId?: string;
  } = {},
) {
  const record = await seedPost(scope, {
    oxyUserId,
    authorship: [
      { oxyUserId, role: 'owner', status: 'accepted' },
      ...(options.collaborator
        ? [
            {
              oxyUserId: options.collaborator,
              role: 'collaborator' as const,
              status: 'accepted' as const,
            },
          ]
        : []),
    ],
    ...(options.communityOxyUserId ? { communityOxyUserId: options.communityOxyUserId } : {}),
    type: PostType.VIDEO,
    createdAt,
    content: {
      variants: [{ source: 'author', text: options.text ?? 'a video', tag: 'en' }],
      media: [video(options.media)],
    },
  });
  if (options.views !== undefined) {
    await getDb()
      .update(posts)
      .set({ statsViewsCount: options.views })
      .where(eq(posts.id, record.id));
  }
  return record.id;
}

function ids(page: CandidatePost[]): string[] {
  return page.map((post) => String(post.id));
}

beforeAll(async () => {
  await connectPostgres();
});

afterEach(async () => {
  await clearPostScope(scope);
});

afterAll(async () => {
  await closePostgres();
});

describe('Subscriptions (following_videos)', () => {
  it('serves only top-level videos of the followed accounts, newest first', async () => {
    const older = await seedVideo(AUTHOR, at(-2_000));
    const newer = await seedVideo(AUTHOR, at(-1_000));
    // A text post by the same account, and a video by someone not followed.
    await seedPost(scope, { oxyUserId: AUTHOR, createdAt: at(0) });
    await seedVideo(OTHER, at(-500));

    const page = await followingSource.gather(
      { currentUserId: VIEWER, followingIds: [AUTHOR] },
      { timeline: true, videoOnly: true },
      31,
    );
    expect(ids(page)).toEqual([newer, older]);

    const timeline = await followingSource.gather(
      { currentUserId: VIEWER, followingIds: [AUTHOR] },
      { timeline: true },
      31,
    );
    expect(timeline).toHaveLength(3);
  });
});

describe("a channel's videos sorted", () => {
  it('pages most viewed first, ties newest first, with its own cursor', async () => {
    const low = await seedVideo(AUTHOR, at(-3_000), { views: 5 });
    const tieOld = await seedVideo(AUTHOR, at(-2_000), { views: 50 });
    const tieNew = await seedVideo(AUTHOR, at(-1_000), { views: 50 });
    const top = await seedVideo(AUTHOR, at(-4_000), { views: 900 });

    const first = await authoredSource.gather(
      { currentUserId: VIEWER, pageLimit: 2 },
      { authorId: AUTHOR, filter: 'videos', videoSort: 'popular' },
      3,
    );
    expect(ids(first)).toEqual([top, tieNew]);
    const cursor = first.at(-1)?._feedCursor;
    expect(cursor).toMatch(/^pv1\./);

    const second = await authoredSource.gather(
      { currentUserId: VIEWER, pageLimit: 2, cursor },
      { authorId: AUTHOR, filter: 'videos', videoSort: 'popular' },
      3,
    );
    expect(ids(second)).toEqual([tieOld, low]);
    expect(second.at(-1)?._feedCursor).toBeUndefined();
  });

  it('pages oldest first', async () => {
    const a = await seedVideo(AUTHOR, at(-3_000));
    const b = await seedVideo(AUTHOR, at(-2_000));
    const c = await seedVideo(AUTHOR, at(-1_000));
    const first = await authoredSource.gather(
      { currentUserId: VIEWER, pageLimit: 2 },
      { authorId: AUTHOR, filter: 'videos', videoSort: 'oldest' },
      3,
    );
    expect(ids(first)).toEqual([a, b]);
    const second = await authoredSource.gather(
      { currentUserId: VIEWER, pageLimit: 2, cursor: first.at(-1)?._feedCursor },
      { authorId: AUTHOR, filter: 'videos', videoSort: 'oldest' },
      3,
    );
    expect(ids(second)).toEqual([c]);
  });

  it("reaches the channel's videos down every route, each once", async () => {
    // Its own (owner column and authorship row: in two branches, served once), one it is an
    // accepted collaborator on, one posted in it as a community, and someone else's.
    const own = await seedVideo(AUTHOR, at(-4_000), { views: 10 });
    const collaboration = await seedVideo(OTHER, at(-3_000), { views: 30, collaborator: AUTHOR });
    const community = await seedVideo(OTHER, at(-2_000), {
      views: 20,
      communityOxyUserId: AUTHOR,
    });
    await seedVideo(OTHER, at(-1_000), { views: 99 });

    const popular = await authoredSource.gather(
      { currentUserId: VIEWER, pageLimit: 10 },
      { authorId: AUTHOR, filter: 'videos', videoSort: 'popular' },
      11,
    );
    expect(ids(popular)).toEqual([collaboration, community, own]);
    expect(popular.at(-1)?._feedCursor).toBeUndefined();

    const oldest = await authoredSource.gather(
      { currentUserId: VIEWER, pageLimit: 2 },
      { authorId: AUTHOR, filter: 'videos', videoSort: 'oldest' },
      3,
    );
    expect(ids(oldest)).toEqual([own, collaboration]);
    const rest = await authoredSource.gather(
      { currentUserId: VIEWER, pageLimit: 2, cursor: oldest.at(-1)?._feedCursor },
      { authorId: AUTHOR, filter: 'videos', videoSort: 'oldest' },
      3,
    );
    expect(ids(rest)).toEqual([community]);
  });
});

describe('search video filters', () => {
  const mine = (): SQL => inArray(posts.oxyUserId, [AUTHOR, OTHER]) as SQL;

  async function matching(conditions: SQL[]): Promise<string[]> {
    const rows = await getDb()
      .select({ id: posts.id })
      .from(posts)
      .where(and(mine(), ...conditions));
    return rows.map((row) => row.id).sort();
  }

  it('matches duration and orientation on the same video', async () => {
    const shortVertical = await seedVideo(AUTHOR, at(-1_000), {
      media: { durationSec: 30, orientation: 'portrait' },
    });
    const mediumLandscape = await seedVideo(AUTHOR, at(-2_000), {
      media: { durationSec: 600, orientation: 'landscape' },
    });
    const longByShape = await seedVideo(AUTHOR, at(-3_000), {
      media: { durationSec: 3_600, width: 1920, height: 1080 },
    });
    await seedVideo(AUTHOR, at(-4_000));

    expect(await matching(videoSearchConditions({ sort: 'relevance', duration: 'short' }))).toEqual(
      [shortVertical],
    );
    expect(
      await matching(videoSearchConditions({ sort: 'relevance', duration: 'medium' })),
    ).toEqual([mediumLandscape]);
    expect(await matching(videoSearchConditions({ sort: 'relevance', duration: 'long' }))).toEqual([
      longByShape,
    ]);
    expect(
      await matching(videoSearchConditions({ sort: 'relevance', orientation: 'landscape' })),
    ).toEqual([mediumLandscape, longByShape].sort());
    expect(
      await matching(
        videoSearchConditions({ sort: 'relevance', orientation: 'vertical', duration: 'long' }),
      ),
    ).toEqual([]);
  });

  it('bounds the upload date from now', async () => {
    const now = new Date();
    const recent = await seedVideo(AUTHOR, new Date(now.getTime() - 30 * 60_000));
    const lastWeek = await seedVideo(AUTHOR, new Date(now.getTime() - 3 * 86_400_000));
    await seedVideo(AUTHOR, new Date(now.getTime() - 400 * 86_400_000));
    expect(
      await matching(videoSearchConditions({ sort: 'date', uploadDate: 'hour' }, now)),
    ).toEqual([recent]);
    expect(
      await matching(videoSearchConditions({ sort: 'date', uploadDate: 'week' }, now)),
    ).toEqual([recent, lastWeek].sort());
  });

  it('pages a text search most viewed first', async () => {
    const word = `zebra${randomUUID().slice(0, 8)}`;
    const a = await seedVideo(AUTHOR, at(-1_000), { views: 10, text: `${word} one` });
    const b = await seedVideo(AUTHOR, at(-2_000), { views: 30, text: `${word} two` });
    const c = await seedVideo(OTHER, at(-3_000), { views: 20, text: `${word} three` });
    await seedVideo(AUTHOR, at(-4_000), { views: 99, text: 'nothing to see' });

    const first = await findPostSearchPageByViews(mine(), 2, { query: word });
    expect(first.map((row) => row.id)).toEqual([b, c]);
    const last = first.at(-1);
    const anchor = decodeViewsCursor(
      `sv1.${Buffer.from(JSON.stringify({ v: last?.stats.viewsCount, i: last?.id })).toString('base64url')}`,
    );
    expect(anchor).toEqual({ views: 20, id: c });
    const second = await findPostSearchPageByViews(
      and(mine(), viewsKeyset(anchor as { views: number; id: string })),
      2,
      { query: word },
    );
    expect(second.map((row) => row.id)).toEqual([a]);
  });
});
