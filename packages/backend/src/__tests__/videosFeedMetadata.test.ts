/**
 * The Videos feed's METADATA OPTIONS — orientation and minimum duration —
 * against a real database.
 *
 * ## Why the old shape had to go
 *
 * This suite used to assert the `$elemMatch` sub-object `buildVideosQuery`
 * produced (`elemMatch.orientation === 'portrait'`, `$or` containing
 * `{durationSec: {$gte: 20}}`). There is no query object any more, and even when
 * there was, the shape could not answer the only question that matters: does a
 * landscape clip appear in a portrait feed?
 *
 * ## Division of labour with its two sibling files
 *
 * - `videosFeed.test.ts` pins the BASE predicate (public / published / not a
 *   boost / a video row with real dimensions).
 * - `videosQueryUnknownMetadata.test.ts` pins the "unknown is not a value" rule
 *   that governs an ABSENT duration or orientation.
 * - This file pins what the OPTIONS do when the metadata IS present.
 */

import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { and, inArray } from 'drizzle-orm';
import { MtnConfig, PostType, PostVisibility } from '@mention/shared-types';
import type { MediaItem } from '@mention/shared-types';

import { closePostgres, connectPostgres, type Database } from '../db/postgres';
import { posts } from '../db/schema/posts';
import { postMedia } from '../db/schema/postContent';
import { CHRONO_DESC, findPostRecords, insertPostRecord } from '../db/posts/postRepository';
import type { PostRecordInput } from '../db/posts/postRecord';
import { FeedQueryBuilder, type VideosQueryOptions } from '../utils/feedQueryBuilder';
import { videosSource } from '../mtn/feed/engine/sources/discoverySources';
import type { FeedEngineContext } from '../mtn/feed/engine/types';

let db: Database;

/** Unique to this file: the suite runs in parallel against ONE database. */
const AUTHOR = 'videos-metadata-author';
/** A second author so `diversifyByAuthor` cannot be what decides the order. */
const OTHER_AUTHOR = 'videos-metadata-author-2';

function video(overrides: Partial<MediaItem> & { id: string }): MediaItem {
  return { type: 'video', width: 1080, height: 1920, ...overrides };
}

async function create(
  media: MediaItem[],
  overrides: Partial<PostRecordInput> = {},
): Promise<string> {
  const input: PostRecordInput = {
    oxyUserId: AUTHOR,
    authorship: [{ oxyUserId: AUTHOR, role: 'owner', status: 'accepted' }],
    type: PostType.VIDEO,
    visibility: PostVisibility.PUBLIC,
    status: 'published',
    content: { variants: [{ source: 'author', text: 'clip' }], media },
    ...overrides,
  };
  const record = await insertPostRecord(input);
  return record.id;
}

/** Ids the predicate admits, scoped to this file's authors. */
async function admitted(options: VideosQueryOptions): Promise<string[]> {
  const records = await findPostRecords(
    and(
      FeedQueryBuilder.buildVideosQuery([], options),
      inArray(posts.oxyUserId, [AUTHOR, OTHER_AUTHOR]),
    ),
    { orderBy: CHRONO_DESC },
  );
  return records.map((record) => record.id).sort();
}

beforeAll(async () => {
  db = await connectPostgres();
});

afterEach(async () => {
  await db.delete(posts).where(inArray(posts.oxyUserId, [AUTHOR, OTHER_AUTHOR]));
});

afterAll(async () => {
  await closePostgres();
});

describe('the orientation option', () => {
  /**
   * Four posts, one per stored orientation plus one with none, inserted once per
   * case so each assertion is an exact set over a KNOWN universe. A predicate
   * that admits too much and a predicate that admits too little both fail.
   */
  async function orientationFixtures() {
    return {
      portrait: await create([
        video({ id: 'm-portrait', orientation: 'portrait', durationSec: 30 }),
      ]),
      landscape: await create([
        video({
          id: 'm-landscape',
          width: 1920,
          height: 1080,
          orientation: 'landscape',
          durationSec: 30,
        }),
      ]),
      square: await create([
        video({
          id: 'm-square',
          width: 1080,
          height: 1080,
          orientation: 'square',
          durationSec: 30,
        }),
      ]),
      unset: await create([video({ id: 'm-unset', durationSec: 30 })]),
    };
  }

  it('defaults to portrait — the Reels surface is portrait-first', async () => {
    const { portrait } = await orientationFixtures();
    expect(MtnConfig.videosFeed.defaultOrientation).toBe('portrait');
    expect(await admitted({})).toEqual([portrait]);
  });

  it.each(['portrait', 'landscape'] as const)(
    'restricts to %s when asked for it explicitly',
    async (orientation) => {
      const fixtures = await orientationFixtures();
      expect(await admitted({ orientation })).toEqual([fixtures[orientation]]);
    },
  );

  it('reads a square video, or one with no orientation, in neither lane', async () => {
    // Clips reads `portrait`, Watch reads `landscape`, and nothing reads a lane
    // of every orientation: a square video belongs to neither surface.
    const { portrait, landscape } = await orientationFixtures();
    expect(await admitted({ orientation: 'portrait' })).toEqual([portrait]);
    expect(await admitted({ orientation: 'landscape' })).toEqual([landscape]);
  });

  it('requires real dimensions, which the player needs for layout', async () => {
    const sized = await create([
      video({ id: 'm-sized', orientation: 'landscape', width: 1920, height: 1080 }),
    ]);
    await create([{ id: 'm-no-width', type: 'video', height: 1080, orientation: 'landscape' }]);
    await create([{ id: 'm-no-height', type: 'video', width: 1920, orientation: 'landscape' }]);
    await create([{ id: 'm-no-dimensions', type: 'video', orientation: 'landscape' }]);

    expect(await admitted({ orientation: 'landscape' })).toEqual([sized]);
  });
});

describe('the minimum-duration option', () => {
  it('carries the configured minimum through rather than a hardcoded one', async () => {
    const tenSeconds = await create([
      video({ id: 'm-10s', orientation: 'portrait', durationSec: 10 }),
    ]);
    const thirtySeconds = await create([
      video({ id: 'm-30s', orientation: 'portrait', durationSec: 30 }),
    ]);

    expect(await admitted({ minDurationSec: 7 })).toEqual([tenSeconds, thirtySeconds].sort());
    expect(await admitted({ minDurationSec: 20 })).toEqual([thirtySeconds]);
    expect(await admitted({ minDurationSec: 40 })).toEqual([]);
  });

  it('treats the minimum as inclusive at the boundary', async () => {
    const exactly = await create([
      video({
        id: 'm-exact',
        orientation: 'portrait',
        durationSec: MtnConfig.videosFeed.minDurationSec,
      }),
    ]);
    const justUnder = await create([
      video({
        id: 'm-under',
        orientation: 'portrait',
        durationSec: MtnConfig.videosFeed.minDurationSec - 0.5,
      }),
    ]);

    const ids = await admitted({});
    expect(ids).toEqual([exactly]);
    expect(ids).not.toContain(justUnder);
  });

  it('keeps the public / published / non-boost base match under any override', async () => {
    // The options widen the CONTENT predicate; they must never relax the base.
    const visible = await create([video({ id: 'm-ok', orientation: 'portrait', durationSec: 30 })]);
    await create([video({ id: 'm-private', orientation: 'portrait', durationSec: 30 })], {
      visibility: PostVisibility.PRIVATE,
    });
    await create([video({ id: 'm-draft', orientation: 'portrait', durationSec: 30 })], {
      status: 'draft',
    });
    const original = await create([
      video({ id: 'm-original', orientation: 'portrait', durationSec: 30 }),
    ]);
    await create([video({ id: 'm-boost', orientation: 'portrait', durationSec: 30 })], {
      type: PostType.REPOST,
      boostOf: original,
    });

    expect(await admitted({ minDurationSec: 1 })).toEqual([visible, original].sort());
  });
});

/**
 * A video shorter than GIF_LIKE_MAX_DURATION_SEC is GIF-like and never
 * recommended: both forms of the lane's media rule hold that floor whatever
 * floor a request asks for. (The other GIF-like signals are the
 * `notGifLikeVideo` filter's, on the candidates: `videoDurationFloor`.)
 */
describe('the GIF-like duration floor', () => {
  const WIDEST: VideosQueryOptions = { orientation: 'portrait', minDurationSec: 1 };

  it('keeps a video under 10 s out of both forms of the rule, whatever the request', async () => {
    const short = await create([
      video({ id: 'g-short', orientation: 'portrait', durationSec: 9.5 }),
    ]);
    const ten = await create([video({ id: 'g-10s', orientation: 'portrait', durationSec: 10 })]);
    const unprobed = await create([video({ id: 'g-unprobed', orientation: 'portrait' })]);

    expect(await admitted(WIDEST)).toEqual([ten, unprobed].sort());
    const rows = await db
      .selectDistinct({ postId: postMedia.postId })
      .from(postMedia)
      .where(
        and(
          FeedQueryBuilder.videoMediaConditions(WIDEST),
          inArray(postMedia.postId, [short, ten, unprobed]),
        ),
      );
    expect(rows.map((row) => row.postId).sort()).toEqual([ten, unprobed].sort());
  });
});

describe('the videos source composes the predicate with the discovery safety gate', () => {
  it('withholds a sensitive video from the ranked pool', async () => {
    // The source ANDs `discoverySafeSql()` onto the content predicate. Asserting
    // it here rather than in `feedSafety`'s own suite is deliberate: the question
    // is whether THIS source wired the gate up, which a safety-module test cannot
    // answer.
    const safe = await create([video({ id: 'm-safe', orientation: 'portrait', durationSec: 30 })]);
    const sensitive = await create(
      [video({ id: 'm-nsfw', orientation: 'portrait', durationSec: 30 })],
      {
        metadata: { isSensitive: true },
      },
    );

    const pool = await videosSource.gather({} as FeedEngineContext, {}, 500);
    const mine = pool
      .map((candidate) => candidate.id)
      .filter((id) => [safe, sensitive].includes(id));
    expect(mine).toEqual([safe]);
  });
});
