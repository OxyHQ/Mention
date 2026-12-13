/**
 * The media-metadata repair, against real rows — and specifically the agreement
 * between its SQL candidate filter and its JS predicate.
 *
 * The script hydrates a post's whole content graph to decide whether its media
 * needs enriching. Hydrating every post that carries media was affordable when
 * the backlog was small; it is not now, and it is not merely slow: the sweep has
 * no persisted cursor, so a run stopped at its container time bound restarts at
 * the top of `posts.id` order and re-hydrates the same repaired prefix forever.
 * The candidate `EXISTS` is what makes a repaired post LEAVE the set.
 *
 * That turns `mediaNeedsEnrichment` into a rule expressed TWICE — once in SQL to
 * choose what to hydrate, once in TypeScript to decide. A narrower SQL arm skips
 * rows the authority would have repaired, and nothing downstream would ever say
 * so: the counters would report a clean sweep over a set that quietly excluded
 * them. So each arm gets a fixture here, and the assertion is on `scanned` —
 * what the SQL chose — as well as on `updated`.
 *
 * The Oxy client is stubbed to answer for the file ids these fixtures use, so
 * the test exercises selection and writing rather than the network.
 */

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { asc, eq, inArray, sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { PostType, PostVisibility } from '@mention/shared-types';

const metadataByIds = vi.fn();
const mediaChanges = vi.fn();
const { invalidatePostDetailCache } = vi.hoisted(() => ({ invalidatePostDetailCache: vi.fn() }));
vi.mock('../../services/posts/postDetailCache', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../services/posts/postDetailCache')>()),
  invalidate: invalidatePostDetailCache,
}));
vi.mock('../../utils/oxyHelpers', () => ({
  getServiceOxyClient: () => ({ assets: { metadataByIds, mediaChanges } }),
}));

import { closePostgres, connectPostgres, type Database } from '../../db/postgres';
import { posts } from '../../db/schema/posts';
import {
  postAuthorships,
  postContentVariants,
  postMedia,
  postVariantMedia,
} from '../../db/schema/postContent';
import { findPostRecords, insertPostRecord } from '../../db/posts/postRepository';
import {
  backfillMediaMetadata,
  backfillRemoteFromCache,
  uuidV7Floor,
  uuidV7Time,
} from '../../scripts/backfillMediaMetadata';
import { federatedMediaCache } from '../../db/schema/federation';
import { logger } from '../../utils/logger';
import { reconcileVideoMetadata } from '../../scripts/lib/reconcileVideoMetadata';
import { backfillMediaByteSize } from '../../scripts/backfillMediaByteSize';
import { MEDIA_CHANGES_CURSOR, syncMediaChanges } from '../../services/media/mediaChangeSync';
import { clearFeedCursor, readFeedCursor } from '../../db/oxyFiles/feedCursorRepository';

let db: Database;
const created: string[] = [];

const AUTHOR = 'oxy-mediameta-backfill-author';

/** A post-cutover Oxy file id. The shape the enrichment must recognise. */
const UUID_FILE_ID = '01a0821e-d61a-7a78-b5d1-afb1850bd5a4';
/** A pre-cutover Oxy file id. Still live, still enrichable. */
const HEX_FILE_ID = '65fdc8c8c8c8c8c8c8c8c8c8';
/** Federated media the cache never mirrored: its `id` IS its origin URL. */
const REMOTE_URL = 'https://remote.example/clip.mp4';

async function seedWithMedia(media: Record<string, unknown>[]): Promise<string> {
  const record = await insertPostRecord({
    oxyUserId: AUTHOR,
    authorship: [{ oxyUserId: AUTHOR, role: 'owner', status: 'accepted' }],
    type: PostType.TEXT,
    visibility: PostVisibility.PUBLIC,
    status: 'published',
    content: {
      variants: [{ source: 'author', text: 'a post with media', tag: 'en' }],
      media: media as never,
    },
  });
  created.push(record.id);
  return record.id;
}

async function mediaOf(postId: string) {
  return db
    .select({
      mediaId: postMedia.mediaId,
      width: postMedia.width,
      height: postMedia.height,
      durationSec: postMedia.durationSec,
      orientation: postMedia.orientation,
    })
    .from(postMedia)
    .where(eq(postMedia.postId, postId));
}

beforeAll(async () => {
  db = await connectPostgres();
});

beforeEach(() => {
  invalidatePostDetailCache.mockReset();
  invalidatePostDetailCache.mockResolvedValue(undefined);
  metadataByIds.mockReset();
  metadataByIds.mockImplementation(async (ids: string[]) =>
    ids.map((id) => ({
      id,
      width: 720,
      height: 1280,
      durationSec: 12,
      orientation: 'portrait',
      aspectRatio: 0.5625,
      size: 4242,
    })),
  );
});

afterEach(async () => {
  if (created.length > 0) {
    await db.delete(posts).where(inArray(posts.id, [...created]));
    created.length = 0;
  }
  await db.delete(posts).where(eq(posts.oxyUserId, AUTHOR));
});

afterAll(async () => {
  await closePostgres();
});

describe('backfillMediaMetadata', () => {
  it('selects a post whose Oxy-backed video has no dimensions, and repairs it', async () => {
    const id = await seedWithMedia([{ id: UUID_FILE_ID, type: 'video' }]);

    const result = await backfillMediaMetadata({ dryRun: false });

    expect(result.scanned).toBe(1);
    expect(result.updated).toBe(1);
    expect(await mediaOf(id)).toEqual([
      {
        mediaId: UUID_FILE_ID,
        width: 720,
        height: 1280,
        durationSec: 12,
        orientation: 'portrait',
      },
    ]);
  });

  it('selects a legacy 24-hex id on the same arm', async () => {
    await seedWithMedia([{ id: HEX_FILE_ID, type: 'image' }]);

    const result = await backfillMediaMetadata({ dryRun: false });

    expect(result.scanned).toBe(1);
    expect(result.updated).toBe(1);
  });

  /**
   * The other side of the discriminator. Oxy cannot answer for a remote URL it
   * never mirrored, so such a row is never a candidate (re-read on every run, a
   * large federated corpus used the whole time bound); the run counts those
   * posts apart, and only while a video still lacks orientation or duration.
   */
  it('never visits a remote-URL video, and counts the incomplete ones apart', async () => {
    await seedWithMedia([{ id: REMOTE_URL, type: 'video' }]);
    await seedWithMedia([
      { id: `${REMOTE_URL}?done`, type: 'video', orientation: 'portrait', durationSec: 9 },
    ]);

    const result = await backfillMediaMetadata({ dryRun: true });

    expect(result.scanned).toBe(0);
    expect(result.remoteOnly).toBe(1);
    expect(result.reachedEnd).toBe(true);
  });

  /**
   * The time budget and the cursor: a run stops after the page that crosses its
   * budget, says where, and the next run resumes after that post.
   */
  /**
   * A remote video whose bytes the media cache copied to Oxy: its facts come
   * from Oxy's probe of the copy, its id stays the remote URL, and a remote
   * video the cache never copied is left alone.
   */
  it('fills a remote video from its cached Oxy copy, and leaves an uncached one alone', async () => {
    const CACHED_URL = 'https://remote.example/cached.mp4';
    const cached = await seedWithMedia([{ id: CACHED_URL, type: 'video' }]);
    await seedWithMedia([{ id: 'https://remote.example/never-cached.mp4', type: 'video' }]);
    await db.insert(federatedMediaCache).values({
      remoteUrl: CACHED_URL,
      oxyFileId: UUID_FILE_ID,
      state: 'cached',
    });
    metadataByIds.mockImplementation(async (ids: string[]) =>
      ids.map((id) => ({
        id,
        width: 480,
        height: 480,
        durationSec: 6,
        size: 300_000,
        hasAudio: false,
        hlsReadyAt: '2026-10-10T18:00:00.000Z',
      })),
    );

    const result = await backfillRemoteFromCache({ dryRun: false });

    expect(result.scanned).toBe(1);
    expect(result.updated).toBe(1);
    expect(result.reachedEnd).toBe(true);
    expect(result.filled).toEqual({
      dimensions: 1,
      durationSec: 1,
      sizeBytes: 1,
      hasAudio: 1,
      noAudio: 1,
    });
    const [row] = await db
      .select({
        mediaId: postMedia.mediaId,
        durationSec: postMedia.durationSec,
        hasAudio: postMedia.hasAudio,
        hlsReadyAt: postMedia.hlsReadyAt,
      })
      .from(postMedia)
      .where(eq(postMedia.postId, cached));
    // The row keeps its remote URL and never takes the copy's HLS stamp.
    expect(row).toEqual({ mediaId: CACHED_URL, durationSec: 6, hasAudio: false, hlsReadyAt: null });
    await db.delete(federatedMediaCache).where(eq(federatedMediaCache.remoteUrl, CACHED_URL));
  });

  it('turns a uuid v7 id into its time and back into the smallest id of that time', () => {
    const id = '01a2052e-2388-7a41-b7ce-73ddeb5154f7';
    const time = uuidV7Time(id) ?? '';
    expect(time).toMatch(/^2026-/);
    expect(uuidV7Floor(time) <= id).toBe(true);
    expect(uuidV7Time('65fdc8c8c8c8c8c8c8c8c8c8')).toBeNull();
  });

  it('stops at its time budget with a cursor, and resumes after it', async () => {
    const first = await seedWithMedia([{ id: UUID_FILE_ID, type: 'video' }]);
    const second = await seedWithMedia([{ id: `${UUID_FILE_ID}-b`, type: 'video' }]);
    const [early, late] = [first, second].sort();
    let clock = 0;
    const now = () => {
      clock += 2_000;
      return clock;
    };

    const cut = await backfillMediaMetadata({ dryRun: true, batchSize: 1, maxSeconds: 1, now });
    expect(cut.scanned).toBe(1);
    expect(cut.reachedEnd).toBe(false);
    expect(cut.resumeAfterTime).toBe(uuidV7Time(early));

    // The time cursor re-reads the posts of that millisecond, never one before it.
    const rest = await backfillMediaMetadata({
      dryRun: true,
      afterTime: cut.resumeAfterTime ?? '',
    });
    expect(rest.reachedEnd).toBe(true);
    expect(rest.scanned).toBeGreaterThanOrEqual(1);
    expect(rest.resumeAfterTime).toBe(uuidV7Time(late));
  });

  /**
   * The ladder arm. A video probed long ago still lacks its HLS stamp — nothing
   * copied it before 2026-10-10 — and without it every player is handed the
   * uploaded original, which an iPhone cannot decode when it is VP9.
   */
  it('selects a probed Oxy video whose HLS ladder was never stamped, and stamps it', async () => {
    metadataByIds.mockImplementation(async (ids: string[]) =>
      ids.map((id) => ({
        id,
        width: 720,
        height: 1280,
        durationSec: 12,
        orientation: 'portrait',
        hlsReadyAt: '2026-10-10T18:00:00.000Z',
      })),
    );
    const id = await seedWithMedia([
      {
        id: UUID_FILE_ID,
        type: 'video',
        width: 720,
        height: 1280,
        durationSec: 12,
        orientation: 'portrait',
      },
    ]);

    const result = await backfillMediaMetadata({ dryRun: false });

    expect(result.scanned).toBe(1);
    expect(result.updated).toBe(1);
    const [row] = await db
      .select({ hlsReadyAt: postMedia.hlsReadyAt })
      .from(postMedia)
      .where(eq(postMedia.postId, id));
    expect(row.hlsReadyAt?.toISOString()).toBe('2026-10-10T18:00:00.000Z');
  });

  /**
   * The size and audio arms. A video with every other fact still lacks its byte
   * size or its audio bit, which the GIF-like rule reads: the sweep fills both
   * and says, per fact, how many it filled; a remote URL it cannot ask about is
   * counted apart.
   */
  it("fills a video's size and audio bit, counts what it filled, and counts remote-only posts apart", async () => {
    metadataByIds.mockImplementation(async (ids: string[]) =>
      ids.map((id) => ({
        id,
        width: 720,
        height: 1280,
        durationSec: 12,
        orientation: 'portrait',
        aspectRatio: 0.5625,
        size: 4242,
        hasAudio: false,
        hlsReadyAt: '2026-10-10T18:00:00.000Z',
      })),
    );
    const id = await seedWithMedia([
      {
        id: UUID_FILE_ID,
        type: 'video',
        width: 720,
        height: 1280,
        durationSec: 12,
        orientation: 'portrait',
        hlsReadyAt: '2026-10-10T18:00:00.000Z',
      },
    ]);
    await seedWithMedia([{ id: REMOTE_URL, type: 'video' }]);

    const preview = await backfillMediaMetadata({ dryRun: true });
    expect(preview.updated).toBe(1);
    expect(preview.remoteOnly).toBe(1);
    expect(preview.filled).toEqual({
      dimensions: 0,
      durationSec: 0,
      sizeBytes: 1,
      hasAudio: 1,
      noAudio: 1,
    });

    const result = await backfillMediaMetadata({ dryRun: false });
    expect(result.updated).toBe(1);
    const [row] = await db
      .select({ sizeBytes: postMedia.sizeBytes, hasAudio: postMedia.hasAudio })
      .from(postMedia)
      .where(eq(postMedia.postId, id));
    expect(row).toEqual({ sizeBytes: 4242, hasAudio: false });

    // Filled, the row leaves the candidate set: a re-run has nothing to do for it.
    const again = await backfillMediaMetadata({ dryRun: true });
    expect(again.updated).toBe(0);
  });

  it('does not select an Oxy-backed image that already has its dimensions', async () => {
    await seedWithMedia([{ id: HEX_FILE_ID, type: 'image', width: 800, height: 600 }]);

    const result = await backfillMediaMetadata({ dryRun: true });

    expect(result.scanned).toBe(0);
    expect(result.updated).toBe(0);
    expect(metadataByIds).not.toHaveBeenCalled();
  });

  /**
   * The counters have to survive a killed process. The sweep is bounded by its
   * container's `timeout` and holds no cursor, so a run that outlives the bound
   * is SIGTERMed before the summary line — and on a DRY run the summary is the
   * only thing anyone wanted. A per-page progress line is what makes a partial
   * preview still answer "how big is the backlog".
   */
  it('logs progress per page, so a killed run still reports a number', async () => {
    await seedWithMedia([{ id: UUID_FILE_ID, type: 'video' }]);
    const progress = vi.spyOn(logger, 'info');

    await backfillMediaMetadata({ dryRun: true });

    const lines = progress.mock.calls.filter(([message]) =>
      String(message).includes('[backfillMediaMetadata] progress'),
    );
    expect(lines.length).toBeGreaterThan(0);
    expect(lines[0][1]).toMatchObject({ dryRun: true, scanned: 1, updated: 1 });
    progress.mockRestore();
  });

  /**
   * ONE Oxy round trip for the whole page, not one per post.
   *
   * The sweep called `enrichFromOxy` inside the row loop, so a page of 200
   * posts was 200 requests to `/assets/service/by-ids` carrying one to four ids
   * each. Oxy rate-limits its service endpoints and answered the first
   * production run with a wall of 429s — each of which left that post
   * un-enriched while the counters recorded it as "nothing to do".
   */
  it('asks Oxy once for the whole page, not once per post', async () => {
    await seedWithMedia([{ id: UUID_FILE_ID, type: 'video' }]);
    await seedWithMedia([{ id: HEX_FILE_ID, type: 'image' }]);
    await seedWithMedia([{ id: `${UUID_FILE_ID}-b`, type: 'video' }]);

    const result = await backfillMediaMetadata({ dryRun: true });

    expect(result.scanned).toBe(3);
    expect(metadataByIds).toHaveBeenCalledTimes(1);
    expect(metadataByIds.mock.calls[0][0]).toHaveLength(3);
  });

  /**
   * A throttled page is not a clean page. `enrichFromOxy` swallows the failure
   * and returns the items unchanged, which is indistinguishable from "Oxy has
   * nothing to add" — so the sweep used to count those posts as `skipped` and
   * report a clean run over a set it had failed to resolve.
   */
  it('reports posts it could not resolve instead of counting them clean', async () => {
    await seedWithMedia([{ id: UUID_FILE_ID, type: 'video' }]);
    metadataByIds.mockRejectedValue(
      new Error('Could not resolve asset metadata for 1 id(s) — status 429'),
    );

    const result = await backfillMediaMetadata({ dryRun: true });

    expect(result.unresolved).toBe(1);
    expect(result.updated).toBe(0);
    expect(result.skipped).toBe(0);
    // Retried before giving up: a 429 is "ask again later", not a verdict.
    expect(metadataByIds.mock.calls.length).toBeGreaterThan(1);
  }, 30_000);

  /**
   * The repair updates media rows IN PLACE. It used to call
   * `replacePostContent`, which deletes and re-inserts the post's whole content
   * graph — right for an edit, wrong for enrichment: it rewrites variants,
   * attachments, sources and mentions whose contents are not changing, and it
   * cost ~120 ms per post (230/sec reading, 8-25/sec writing) on a 63,705-post
   * backlog.
   *
   * The row IDENTITY is what proves it: a delete-then-insert mints new ids, so
   * an unchanged `post_media.id` and an unchanged variant id say the rows
   * survived rather than being recreated.
   */
  it('updates the media rows in place, keeping their identity and their siblings', async () => {
    const postId = await seedWithMedia([
      { id: UUID_FILE_ID, type: 'video', alt: 'a caption worth keeping' },
    ]);

    const before = await db
      .select({ id: postMedia.id, mediaId: postMedia.mediaId, alt: postMedia.alt })
      .from(postMedia)
      .where(eq(postMedia.postId, postId));
    const variantsBefore = await db
      .select({ id: postContentVariants.id })
      .from(postContentVariants)
      .where(eq(postContentVariants.postId, postId));

    await backfillMediaMetadata({ dryRun: false });

    const after = await db
      .select({
        id: postMedia.id,
        mediaId: postMedia.mediaId,
        alt: postMedia.alt,
        width: postMedia.width,
      })
      .from(postMedia)
      .where(eq(postMedia.postId, postId));
    const variantsAfter = await db
      .select({ id: postContentVariants.id })
      .from(postContentVariants)
      .where(eq(postContentVariants.postId, postId));

    expect(after[0].width).toBe(720);
    // Same row, not a replacement — and the fields enrichment does not own are
    // exactly as they were.
    expect(after[0].id).toBe(before[0].id);
    expect(after[0].mediaId).toBe(before[0].mediaId);
    expect(after[0].alt).toBe('a caption worth keeping');
    // And the rest of the content graph was never in the write's path.
    expect(variantsAfter.map((v) => v.id)).toEqual(variantsBefore.map((v) => v.id));
  });

  /**
   * The write addresses rows by `(post_id, position)`, so a post with several
   * media must have each row take ITS OWN values — an off-by-one here would be
   * invisible in the counters and would put a portrait video's dimensions on a
   * landscape one.
   */
  it('gives each position its own values', async () => {
    const postId = await seedWithMedia([
      { id: UUID_FILE_ID, type: 'video' },
      { id: HEX_FILE_ID, type: 'image' },
    ]);
    metadataByIds.mockImplementation(async (ids: string[]) =>
      ids.map((id) => ({
        id,
        width: id === UUID_FILE_ID ? 720 : 1600,
        height: id === UUID_FILE_ID ? 1280 : 900,
        durationSec: id === UUID_FILE_ID ? 12 : undefined,
        orientation: id === UUID_FILE_ID ? 'portrait' : 'landscape',
      })),
    );

    await backfillMediaMetadata({ dryRun: false });

    const rows = await db
      .select({
        position: postMedia.position,
        mediaId: postMedia.mediaId,
        width: postMedia.width,
        orientation: postMedia.orientation,
      })
      .from(postMedia)
      .where(eq(postMedia.postId, postId))
      .orderBy(postMedia.position);

    expect(rows).toEqual([
      { position: 0, mediaId: UUID_FILE_ID, width: 720, orientation: 'portrait' },
      { position: 1, mediaId: HEX_FILE_ID, width: 1600, orientation: 'landscape' },
    ]);
  });

  it('writes nothing on a dry run', async () => {
    const id = await seedWithMedia([{ id: UUID_FILE_ID, type: 'video' }]);

    const result = await backfillMediaMetadata({ dryRun: true });

    expect(result.updated).toBe(1);
    expect(await mediaOf(id)).toEqual([
      {
        mediaId: UUID_FILE_ID,
        width: null,
        height: null,
        durationSec: null,
        orientation: null,
      },
    ]);
  });
});

describe('backfillMediaMetadata — targeted video refresh', () => {
  const staleVideo = {
    id: UUID_FILE_ID,
    type: 'video' as const,
    width: 1920,
    height: 1080,
    orientation: 'landscape' as const,
    aspectRatio: 1920 / 1080,
    durationSec: 12,
    sizeBytes: 4242,
    hlsReadyAt: '2026-10-01T00:00:00.000Z',
    alt: 'Keep this caption',
  };
  const readyAt = '2026-10-23T08:00:00.000Z';
  const metadata = {
    id: UUID_FILE_ID,
    width: 720,
    height: 1280,
    durationSec: 12,
    orientation: 'portrait',
    aspectRatio: 0.5625,
    size: 4242,
    hlsReadyAt: readyAt,
  };

  beforeEach(() => {
    metadataByIds.mockResolvedValue([metadata]);
  });

  it('refreshes complete metadata only for the target file and remains idempotent', async () => {
    const postId = await seedWithMedia([staleVideo, { ...staleVideo, id: HEX_FILE_ID }]);
    const unrelatedId = await seedWithMedia([{ ...staleVideo, id: `${HEX_FILE_ID}-other` }]);
    const before = await db
      .select()
      .from(postMedia)
      .where(eq(postMedia.postId, postId))
      .orderBy(postMedia.position);
    const unrelated = await mediaOf(unrelatedId);
    const variantsBefore = await db
      .select()
      .from(postContentVariants)
      .where(eq(postContentVariants.postId, postId));
    const authorsBefore = await db
      .select()
      .from(postAuthorships)
      .where(eq(postAuthorships.postId, postId));

    const result = await backfillMediaMetadata({ fileId: UUID_FILE_ID });

    expect(result).toEqual({ scanned: 1, updated: 1, skipped: 0, unresolved: 0 });
    expect(metadataByIds).toHaveBeenCalledWith([UUID_FILE_ID]);
    const after = await db
      .select()
      .from(postMedia)
      .where(eq(postMedia.postId, postId))
      .orderBy(postMedia.position);
    expect(after[0]).toEqual({
      ...before[0],
      width: 720,
      height: 1280,
      orientation: 'portrait',
      aspectRatio: 0.5625,
      hlsReadyAt: new Date(readyAt),
    });
    expect(after[1]).toEqual(before[1]);
    expect(await mediaOf(unrelatedId)).toEqual(unrelated);
    expect(
      await db.select().from(postContentVariants).where(eq(postContentVariants.postId, postId)),
    ).toEqual(variantsBefore);
    expect(
      await db.select().from(postAuthorships).where(eq(postAuthorships.postId, postId)),
    ).toEqual(authorsBefore);
    expect(await backfillMediaMetadata({ fileId: UUID_FILE_ID })).toEqual({
      scanned: 1,
      updated: 0,
      skipped: 1,
      unresolved: 0,
    });
  });

  it('refreshes language overrides, including posts with no shared target, in bounded pages', async () => {
    const sharedPostId = await seedWithMedia([staleVideo]);
    const sharedVariants = await db
      .select()
      .from(postContentVariants)
      .where(eq(postContentVariants.postId, sharedPostId));
    await db.insert(postVariantMedia).values({
      variantId: sharedVariants[0].id,
      position: 0,
      mediaId: UUID_FILE_ID,
      type: 'video',
      width: 1920,
      height: 1080,
      alt: 'English override',
    });
    const variantOnly = await insertPostRecord({
      oxyUserId: AUTHOR,
      authorship: [{ oxyUserId: AUTHOR, role: 'owner', status: 'accepted' }],
      type: PostType.TEXT,
      visibility: PostVisibility.PUBLIC,
      status: 'published',
      content: {
        variants: [
          { source: 'author', tag: 'es', text: 'Texto original', media: [staleVideo] },
          {
            source: 'author',
            tag: 'fr',
            text: 'Texte original',
            media: [{ ...staleVideo, id: HEX_FILE_ID }],
          },
        ],
      },
    });
    created.push(variantOnly.id);
    const before = await db.select().from(postVariantMedia).orderBy(postVariantMedia.id);

    const result = await backfillMediaMetadata({ fileId: UUID_FILE_ID, batchSize: 1 });

    expect(result).toEqual({ scanned: 2, updated: 2, skipped: 0, unresolved: 0 });
    const after = await db.select().from(postVariantMedia).orderBy(postVariantMedia.id);
    for (let index = 0; index < before.length; index++) {
      const previous = before[index];
      if (previous.mediaId !== UUID_FILE_ID) {
        expect(after[index]).toEqual(previous);
      } else {
        expect(after[index]).toEqual({
          ...previous,
          width: 720,
          height: 1280,
          durationSec: 12,
          sizeBytes: 4242,
          orientation: 'portrait',
          aspectRatio: 0.5625,
          hlsReadyAt: new Date(readyAt),
        });
      }
    }
    expect(await backfillMediaMetadata({ fileId: UUID_FILE_ID, batchSize: 1 })).toEqual({
      scanned: 2,
      updated: 0,
      skipped: 2,
      unresolved: 0,
    });
  });

  it('reports a dry-run change without replacing existing values', async () => {
    const postId = await seedWithMedia([staleVideo]);
    const before = await db.select().from(postMedia).where(eq(postMedia.postId, postId));
    expect(await backfillMediaMetadata({ fileId: UUID_FILE_ID, dryRun: true })).toEqual({
      scanned: 1,
      updated: 1,
      skipped: 0,
      unresolved: 0,
    });
    expect(await db.select().from(postMedia).where(eq(postMedia.postId, postId))).toEqual(before);
  });

  it('reports an omitted Oxy file as unresolved rather than already repaired', async () => {
    const postId = await seedWithMedia([staleVideo]);
    metadataByIds.mockResolvedValue([]);
    expect(await backfillMediaMetadata({ fileId: UUID_FILE_ID })).toEqual({
      scanned: 1,
      updated: 0,
      skipped: 0,
      unresolved: 1,
    });
    expect((await mediaOf(postId))[0].width).toBe(1920);
  });

  it('does not combine incomplete Oxy metadata with the old ready stamp and report success', async () => {
    const postId = await seedWithMedia([staleVideo]);
    metadataByIds.mockResolvedValue([{ id: UUID_FILE_ID, width: 720, height: 1280 }]);
    expect(await backfillMediaMetadata({ fileId: UUID_FILE_ID })).toEqual({
      scanned: 1,
      updated: 0,
      skipped: 0,
      unresolved: 1,
    });
    expect((await mediaOf(postId))[0].width).toBe(1920);
  });

  it('reports a failed Oxy lookup as unresolved and preserves the stored dimensions', async () => {
    const postId = await seedWithMedia([staleVideo]);
    metadataByIds.mockRejectedValue(new Error('Oxy metadata temporarily unavailable'));
    expect(await backfillMediaMetadata({ fileId: UUID_FILE_ID })).toEqual({
      scanned: 1,
      updated: 0,
      skipped: 0,
      unresolved: 1,
    });
    expect((await mediaOf(postId))[0].width).toBe(1920);
  }, 30_000);

  it.each(['row', 'file'])(
    'does not overwrite a %s replaced while the lookup was running',
    async (change) => {
      const postId = await seedWithMedia([staleVideo]);
      metadataByIds.mockImplementationOnce(async () => {
        await db
          .update(postMedia)
          .set(change === 'row' ? { id: randomUUID() } : { mediaId: HEX_FILE_ID })
          .where(eq(postMedia.postId, postId));
        return [metadata];
      });
      expect(await backfillMediaMetadata({ fileId: UUID_FILE_ID })).toEqual({
        scanned: 1,
        updated: 0,
        skipped: 1,
        unresolved: 0,
      });
      expect((await mediaOf(postId))[0].width).toBe(1920);
    },
  );

  it('does not treat a missing or remote file selector as a full backfill', async () => {
    await seedWithMedia([staleVideo]);
    for (const fileId of ['', REMOTE_URL, ` ${UUID_FILE_ID}`]) {
      await expect(backfillMediaMetadata({ fileId })).rejects.toThrow('--file-id');
    }
    expect(metadataByIds).not.toHaveBeenCalled();
  });
});

describe('bounded video metadata reconciliation', () => {
  const readyAt = '2026-10-23T18:00:00.000Z';
  const oldReadyAt = '2026-10-01T00:00:00.000Z';
  const stale = (id: string) => ({
    id,
    type: 'video',
    width: 1920,
    height: 1080,
    orientation: 'landscape',
    aspectRatio: 1920 / 1080,
    durationSec: 12,
    sizeBytes: 4242,
    hlsReadyAt: oldReadyAt,
    alt: 'Preserve the caption',
  });
  const current = (id: string) => ({
    id,
    width: 720,
    height: 1280,
    orientation: 'portrait',
    aspectRatio: 0.5625,
    durationSec: 12,
    size: 4242,
    hlsReadyAt: readyAt,
  });
  const read = () => db.select().from(postMedia).orderBy(postMedia.id);

  beforeEach(() => {
    metadataByIds.mockImplementation(async (ids: string[]) => ids.map(current));
  });

  it.each(['2026-09-01T00:00:00.000Z', oldReadyAt])(
    'clears observed generation %s through rejection in both tables, preserving other columns',
    async (storedAt) => {
      const postId = await seedWithMedia([{ ...stale(UUID_FILE_ID), hlsReadyAt: storedAt }]);
      const [variant] = await db
        .select()
        .from(postContentVariants)
        .where(eq(postContentVariants.postId, postId));
      await db.insert(postVariantMedia).values({
        variantId: variant.id,
        position: 0,
        mediaId: UUID_FILE_ID,
        type: 'video',
        width: 1920,
        height: 1080,
        hlsReadyAt: new Date(storedAt),
        alt: 'Variant caption',
      });
      metadataByIds.mockResolvedValue([{ id: UUID_FILE_ID, hlsRejectedReadyAt: oldReadyAt }]);
      const before = await read();
      const variantsBefore = await db.select().from(postVariantMedia);
      invalidatePostDetailCache.mockClear();
      expect((await reconcileVideoMetadata({ dryRun: true })).passes[0]).toMatchObject({
        updated: 1,
        rowsUpdated: 2,
        unresolved: 0,
      });
      expect(await read()).toEqual(before);
      expect(invalidatePostDetailCache).not.toHaveBeenCalled();
      expect((await reconcileVideoMetadata()).passes[0]).toMatchObject({
        updated: 1,
        rowsUpdated: 2,
        unresolved: 0,
      });
      expect(await read()).toEqual(before.map((row) => ({ ...row, hlsReadyAt: null })));
      expect(await db.select().from(postVariantMedia)).toEqual(
        variantsBefore.map((row) => ({ ...row, hlsReadyAt: null })),
      );
      expect(invalidatePostDetailCache).toHaveBeenCalledExactlyOnceWith(postId);
      expect((await reconcileVideoMetadata()).passes[0]).toMatchObject({
        updated: 0,
        unchanged: 1,
        unresolved: 0,
      });
      metadataByIds.mockResolvedValue([current(UUID_FILE_ID)]);
      expect((await reconcileVideoMetadata()).passes[0].rowsUpdated).toBe(2);
      expect((await read())[0].hlsReadyAt?.toISOString()).toBe(readyAt);
    },
  );

  it.each(['new-generation', 'replaced-file', 'replaced-row'])(
    'does not clear a %s installed during rejection lookup',
    async (change) => {
      const postId = await seedWithMedia([stale(UUID_FILE_ID)]);
      const [before] = await read();
      let expected = before;
      metadataByIds.mockImplementation(async () => {
        if (change === 'replaced-row') {
          await db.delete(postMedia).where(eq(postMedia.id, before.id));
          [expected] = await db
            .insert(postMedia)
            .values({ ...before, id: randomUUID() })
            .returning();
        } else {
          [expected] = await db
            .update(postMedia)
            .set(
              change === 'new-generation'
                ? { hlsReadyAt: new Date(readyAt) }
                : { mediaId: HEX_FILE_ID },
            )
            .where(eq(postMedia.id, before.id))
            .returning();
        }
        return [{ id: UUID_FILE_ID, hlsRejectedReadyAt: oldReadyAt }];
      });
      invalidatePostDetailCache.mockClear();
      expect((await reconcileVideoMetadata()).passes[0].rowsUpdated).toBe(0);
      expect(await read()).toEqual([expected]);
      expect(invalidatePostDetailCache).not.toHaveBeenCalledWith(postId);
    },
  );

  it('preserves a different stored generation and treats absent authority as unresolved', async () => {
    await seedWithMedia([{ ...stale(UUID_FILE_ID), hlsReadyAt: readyAt }]);
    const before = await read();
    metadataByIds.mockResolvedValue([{ id: UUID_FILE_ID, hlsRejectedReadyAt: oldReadyAt }]);
    expect((await reconcileVideoMetadata()).passes[0]).toMatchObject({
      updated: 0,
      unchanged: 1,
      unresolved: 0,
    });
    metadataByIds.mockResolvedValue([{ id: UUID_FILE_ID }]);
    expect((await reconcileVideoMetadata()).passes[0]).toMatchObject({ updated: 0, unresolved: 1 });
    expect(await read()).toEqual(before);
  });

  it('does not resurrect a generation cleared concurrently during an ordinary metadata sweep', async () => {
    const postId = await seedWithMedia([{ ...stale(UUID_FILE_ID), durationSec: undefined }]);
    const [before] = await read();
    metadataByIds.mockImplementation(async () => {
      await db.update(postMedia).set({ hlsReadyAt: null }).where(eq(postMedia.id, before.id));
      return [{ ...current(UUID_FILE_ID), hlsReadyAt: oldReadyAt }];
    });
    invalidatePostDetailCache.mockClear();
    await backfillMediaMetadata();
    expect((await read())[0]).toEqual({ ...before, hlsReadyAt: null });
    expect(invalidatePostDetailCache).not.toHaveBeenCalledWith(postId);
  });

  it('rolls back a targeted shared clear when its variant write fails, without publishing cache invalidation', async () => {
    const postId = await seedWithMedia([stale(UUID_FILE_ID)]);
    const [variant] = await db
      .select()
      .from(postContentVariants)
      .where(eq(postContentVariants.postId, postId));
    await db.insert(postVariantMedia).values({
      variantId: variant.id,
      position: 0,
      mediaId: UUID_FILE_ID,
      type: 'video',
      hlsReadyAt: new Date(oldReadyAt),
    });
    const before = await read();
    metadataByIds.mockResolvedValue([{ id: UUID_FILE_ID, hlsRejectedReadyAt: oldReadyAt }]);
    invalidatePostDetailCache.mockClear();
    await db.execute(
      sql`alter table post_variant_media add constraint test_rejected_hls_write_failure check (hls_ready_at is not null) not valid`,
    );
    try {
      await expect(backfillMediaMetadata({ fileId: UUID_FILE_ID })).rejects.toThrow();
      expect(await read()).toEqual(before);
      expect(invalidatePostDetailCache).not.toHaveBeenCalled();
    } finally {
      await db.execute(
        sql`alter table post_variant_media drop constraint test_rejected_hls_write_failure`,
      );
    }
  });

  it('applies explicit rejection through ordinary and targeted metadata enrichment', async () => {
    await seedWithMedia([{ ...stale(UUID_FILE_ID), durationSec: undefined }]);
    metadataByIds.mockResolvedValue([
      { ...current(UUID_FILE_ID), hlsReadyAt: undefined, hlsRejectedReadyAt: oldReadyAt },
    ]);
    const [before] = await read();
    await backfillMediaMetadata();
    expect((await read())[0]).toEqual({ ...before, hlsReadyAt: null });
    await db
      .update(postMedia)
      .set({ hlsReadyAt: new Date(oldReadyAt) })
      .where(eq(postMedia.id, before.id));
    expect(await backfillMediaMetadata({ fileId: UUID_FILE_ID })).toMatchObject({
      updated: 1,
      unresolved: 0,
    });
    expect((await read())[0]).toEqual({ ...before, hlsReadyAt: null });
  });

  it('excludes authoritative audio fallbacks without changing rows and retains incomplete video as unresolved', async () => {
    const ids = Array.from({ length: 4 }, () => randomUUID()).sort();
    const postId = await seedWithMedia(
      ids.map((id) => ({ id, type: 'video', alt: 'Keep this attachment' })),
    );
    const [variant] = await db
      .select()
      .from(postContentVariants)
      .where(eq(postContentVariants.postId, postId));
    await db.insert(postVariantMedia).values({
      variantId: variant.id,
      position: 0,
      mediaId: ids[0],
      type: 'video',
      alt: 'Audio language override',
    });
    metadataByIds.mockResolvedValue([
      { id: ids[0], mime: 'audio/x-wav', durationSec: 12 },
      { id: ids[1], mime: ' Audio/MP4; codecs=mp4a.40.2 ', durationSec: 12, hlsReadyAt: readyAt },
      { id: ids[2], mime: 'audio/mpeg', durationSec: 12 },
      { id: ids[3], mime: 'video/mp4', durationSec: 12, hlsReadyAt: readyAt },
    ]);
    const before = await read();
    const overrides = await db.select().from(postVariantMedia);
    invalidatePostDetailCache.mockClear();
    const {
      passes: [report],
    } = await reconcileVideoMetadata();
    expect(report).toMatchObject({
      scanned: 4,
      excludedAudio: 3,
      updated: 0,
      unchanged: 0,
      unresolved: 1,
      rowsUpdated: 0,
      postsUpdated: 0,
      reachedEnd: true,
      resumeAfterFileId: ids[2],
    });
    expect(await read()).toEqual(before);
    expect(await db.select().from(postVariantMedia)).toEqual(overrides);
    expect(invalidatePostDetailCache).not.toHaveBeenCalled();
    // Once the real video becomes ready, the same pass can finish; audio never
    // requires video geometry or a synthetic HLS stamp to be reported complete.
    metadataByIds.mockResolvedValue([
      { id: ids[0], mime: 'audio/x-wav', durationSec: 12 },
      { id: ids[1], mime: 'audio/mp4', durationSec: 12 },
      { id: ids[2], mime: 'audio/mpeg', durationSec: 12 },
      { ...current(ids[3]), mime: 'video/mp4' },
    ]);
    expect((await reconcileVideoMetadata()).passes[0]).toMatchObject({
      scanned: 4,
      excludedAudio: 3,
      updated: 1,
      unchanged: 0,
      unresolved: 0,
      reachedEnd: true,
      resumeAfterFileId: null,
    });
    expect(await db.select().from(postVariantMedia)).toEqual(overrides);
    expect((await read()).filter((row) => row.mediaId !== ids[3])).toEqual(
      before.filter((row) => row.mediaId !== ids[3]),
    );
  });

  it('does not exclude missing assets or incomplete video based on a client MIME hint', async () => {
    const ids = Array.from({ length: 3 }, () => randomUUID()).sort();
    await seedWithMedia(ids.map((id) => ({ id, type: 'video', mime: 'audio/mpeg' })));
    metadataByIds.mockResolvedValue([
      { id: ids[0], mime: 'video/mp4', width: -1, height: 0 },
      { id: ids[1], durationSec: 12 },
    ]);
    expect((await reconcileVideoMetadata()).passes[0]).toMatchObject({
      scanned: 3,
      excludedAudio: 0,
      unresolved: 3,
      unchanged: 0,
      // The one with a probed duration and no ladder keeps what is known.
      updated: 1,
      resumeAfterFileId: null,
    });
  });

  it('deduplicates both tables, preserves content identity, and invalidates only committed changed posts', async () => {
    const sharedId = await seedWithMedia([stale(UUID_FILE_ID), { id: HEX_FILE_ID, type: 'image' }]);
    const variantOnly = await seedWithMedia([]);
    const variants = await db
      .select()
      .from(postContentVariants)
      .where(inArray(postContentVariants.postId, [sharedId, variantOnly]));
    for (const variant of variants) {
      await db.insert(postVariantMedia).values({
        variantId: variant.id,
        position: 0,
        mediaId: variant.postId === variantOnly ? HEX_FILE_ID : UUID_FILE_ID,
        type: 'video',
        width: 1920,
        height: 1080,
        alt: 'Local override',
        hlsReadyAt: new Date(oldReadyAt),
      });
    }
    const remoteId = await seedWithMedia([stale(REMOTE_URL)]);
    const before = await read();
    const variantBefore = await db.select().from(postVariantMedia).orderBy(postVariantMedia.id);
    invalidatePostDetailCache.mockClear();
    invalidatePostDetailCache.mockImplementation(async (postId: string) => {
      // A separate connection observes committed values when invalidation starts.
      expect([sharedId, variantOnly]).toContain(postId);
      expect(
        (await db.select().from(postVariantMedia)).every(
          (row) => row.hlsReadyAt?.toISOString() === readyAt,
        ),
      ).toBe(true);
      expect(
        (await db.select().from(postMedia).where(eq(postMedia.mediaId, UUID_FILE_ID)))[0].width,
      ).toBe(720);
    });

    const {
      passes: [result],
    } = await reconcileVideoMetadata();

    expect(result).toMatchObject({
      scanned: 2,
      updated: 2,
      unresolved: 0,
      rowsUpdated: 3,
      postsUpdated: 2,
      reachedEnd: true,
    });
    expect(metadataByIds).toHaveBeenCalledExactlyOnceWith([UUID_FILE_ID, HEX_FILE_ID]);
    expect(new Set(invalidatePostDetailCache.mock.calls.map(([id]) => id))).toEqual(
      new Set([sharedId, variantOnly]),
    );
    const after = await read();
    for (let i = 0; i < before.length; i++) {
      const row = before[i];
      expect(after[i]).toEqual(
        row.mediaId === UUID_FILE_ID
          ? {
              ...row,
              width: 720,
              height: 1280,
              orientation: 'portrait',
              aspectRatio: 0.5625,
              hlsReadyAt: new Date(readyAt),
            }
          : row,
      );
    }
    expect(after.find((row) => row.postId === remoteId)).toEqual(
      before.find((row) => row.postId === remoteId),
    );
    const variantAfter = await db.select().from(postVariantMedia).orderBy(postVariantMedia.id);
    expect(variantAfter).toEqual(
      variantBefore.map((row) => ({
        ...row,
        width: 720,
        height: 1280,
        orientation: 'portrait',
        aspectRatio: 0.5625,
        durationSec: 12,
        sizeBytes: 4242,
        hlsReadyAt: new Date(readyAt),
      })),
    );
    invalidatePostDetailCache.mockClear();
    expect((await reconcileVideoMetadata()).passes[0]).toMatchObject({
      scanned: 2,
      updated: 0,
      unchanged: 2,
      rowsUpdated: 0,
    });
    expect(invalidatePostDetailCache).not.toHaveBeenCalled();
  });

  it('bounds Oxy lookups to 100 deduplicated files and resumes from the exact keyset boundary', async () => {
    const ids = Array.from({ length: 103 }, () => randomUUID()).sort();
    await seedWithMedia(ids.map(stale));
    await seedWithMedia([stale(ids[0])]);
    invalidatePostDetailCache.mockClear();
    const first = (await reconcileVideoMetadata({ limitFiles: 101, dryRun: true })).passes[0];
    expect(first).toMatchObject({
      scanned: 101,
      updated: 101,
      reachedEnd: false,
      resumeAfterFileId: ids[100],
    });
    expect(metadataByIds.mock.calls.map(([batch]) => batch.length)).toEqual([100, 1]);
    expect(metadataByIds.mock.calls.flatMap(([batch]) => batch)).toEqual(ids.slice(0, 101));
    metadataByIds.mockClear();
    const last = (
      await reconcileVideoMetadata({
        afterFileId: first.resumeAfterFileId ?? undefined,
        limitFiles: 101,
        dryRun: true,
      })
    ).passes[0];
    expect(last).toMatchObject({ scanned: 2, reachedEnd: true, resumeAfterFileId: null });
    expect(metadataByIds).toHaveBeenCalledExactlyOnceWith(ids.slice(101));
    expect((await read()).every((row) => row.width === 1920)).toBe(true);
    expect(invalidatePostDetailCache).not.toHaveBeenCalled();
  });

  it('keeps a resumable checkpoint before unresolved files and never treats a failed source as current', async () => {
    const ids = [randomUUID(), randomUUID(), randomUUID()].sort();
    await seedWithMedia(ids.map(stale));
    metadataByIds.mockResolvedValue([current(ids[0]), current(ids[2])]);
    const partial = (await reconcileVideoMetadata()).passes[0];
    expect(partial).toMatchObject({
      scanned: 3,
      updated: 2,
      unresolved: 1,
      reachedEnd: true,
      scannedThroughFileId: ids[2],
      resumeAfterFileId: ids[0],
    });
    metadataByIds.mockRejectedValue(new Error('upstream unavailable'));
    invalidatePostDetailCache.mockClear();
    const before = await read();
    expect((await reconcileVideoMetadata({ afterFileId: ids[0] })).passes[0]).toMatchObject({
      scanned: 2,
      updated: 0,
      unchanged: 0,
      unresolved: 2,
      resumeAfterFileId: ids[0],
    });
    expect(await read()).toEqual(before);
    expect(invalidatePostDetailCache).not.toHaveBeenCalled();
    metadataByIds.mockImplementation(async (batch: string[]) => batch.map(current));
    expect((await reconcileVideoMetadata({ afterFileId: ids[0] })).passes[0]).toMatchObject({
      scanned: 2,
      updated: 1,
      unchanged: 1,
      unresolved: 0,
    });
  });

  it('does not overwrite a row edited to another file while Oxy responds', async () => {
    const id = await seedWithMedia([stale(UUID_FILE_ID)]);
    const [original] = await read();
    invalidatePostDetailCache.mockClear();
    metadataByIds.mockImplementation(async () => {
      await db
        .update(postMedia)
        .set({ mediaId: HEX_FILE_ID, width: 400, alt: 'Concurrent edit' })
        .where(eq(postMedia.id, original.id));
      return [current(UUID_FILE_ID)];
    });
    expect((await reconcileVideoMetadata()).passes[0]).toMatchObject({
      updated: 0,
      rowsUpdated: 0,
    });
    expect((await read())[0]).toMatchObject({
      id: original.id,
      postId: id,
      mediaId: HEX_FILE_ID,
      width: 400,
      alt: 'Concurrent edit',
    });
    expect(invalidatePostDetailCache).not.toHaveBeenCalled();
  });

  it('never rolls a newer readiness stamp back, including an update during lookup', async () => {
    await seedWithMedia([stale(UUID_FILE_ID)]);
    const [row] = await read();
    const later = new Date('2026-10-24T00:00:00.000Z');
    metadataByIds.mockImplementation(async () => {
      await db
        .update(postMedia)
        .set({ hlsReadyAt: later, width: 1080 })
        .where(eq(postMedia.id, row.id));
      return [current(UUID_FILE_ID)];
    });
    expect((await reconcileVideoMetadata()).passes[0].rowsUpdated).toBe(0);
    expect((await read())[0]).toMatchObject({ width: 1080, hlsReadyAt: later });
    metadataByIds.mockResolvedValue([current(UUID_FILE_ID)]);
    expect((await reconcileVideoMetadata()).passes[0]).toMatchObject({
      updated: 0,
      unresolved: 1,
      resumeAfterFileId: null,
    });
  });

  it('runs later complete passes even when the first is unchanged while Oxy is still encoding', async () => {
    await seedWithMedia([{ ...stale(UUID_FILE_ID), ...current(UUID_FILE_ID) }]);
    const later = '2026-10-24T00:00:00.000Z';
    metadataByIds
      .mockResolvedValueOnce([current(UUID_FILE_ID)])
      .mockResolvedValueOnce([{ ...current(UUID_FILE_ID), hlsReadyAt: later }]);
    const result = await reconcileVideoMetadata({ passes: 2, passDelaySeconds: 0 });
    expect(result.passes.map((pass) => [pass.updated, pass.unchanged, pass.reachedEnd])).toEqual([
      [0, 1, true],
      [1, 0, true],
    ]);
    expect((await read())[0].hlsReadyAt?.toISOString()).toBe(later);
  });

  it('stops at a bounded partial pass rather than repeatedly scanning its prefix', async () => {
    await seedWithMedia([stale(UUID_FILE_ID), stale(HEX_FILE_ID)]);
    const result = await reconcileVideoMetadata({ passes: 3, limitFiles: 1, passDelaySeconds: 0 });
    expect(result.passes).toHaveLength(1);
    expect(result.passes[0]).toMatchObject({
      scanned: 1,
      reachedEnd: false,
      resumeAfterFileId: UUID_FILE_ID,
    });
  });

  it('allows only one manual or scheduled scan and releases the lock on completion', async () => {
    await seedWithMedia([stale(UUID_FILE_ID)]);
    let finishLookup: (value: ReturnType<typeof current>[]) => void = () => {};
    let lookupStarted: () => void = () => {};
    const started = new Promise<void>((resolve) => {
      lookupStarted = resolve;
    });
    metadataByIds.mockImplementationOnce(() => {
      lookupStarted();
      return new Promise<ReturnType<typeof current>[]>((resolve) => {
        finishLookup = resolve;
      });
    });
    const first = reconcileVideoMetadata();
    try {
      await started;
      expect(await reconcileVideoMetadata()).toEqual({ passes: [], alreadyRunning: true });
      expect(metadataByIds).toHaveBeenCalledTimes(1);
    } finally {
      finishLookup([current(UUID_FILE_ID)]);
    }
    expect((await first).alreadyRunning).toBe(false);
    expect((await reconcileVideoMetadata()).alreadyRunning).toBe(false);
    expect(metadataByIds).toHaveBeenCalledTimes(2);
  });

  it('releases the advisory lock even if a post-commit dependency fails', async () => {
    await seedWithMedia([stale(UUID_FILE_ID)]);
    invalidatePostDetailCache.mockRejectedValueOnce(new Error('cache unavailable'));
    await expect(reconcileVideoMetadata()).rejects.toThrow('cache unavailable');
    const retry = await reconcileVideoMetadata();
    expect(retry.alreadyRunning).toBe(false);
    expect(retry.passes[0]).toMatchObject({ scanned: 1, unchanged: 1, updated: 0 });
  });

  it.each([
    { limitFiles: 0 },
    { limitFiles: 1.5 },
    { limitFiles: 1000001 },
    { passes: 0 },
    { passes: 11 },
    { passDelaySeconds: -1 },
    { afterFileId: REMOTE_URL },
    { afterFileId: ` ${UUID_FILE_ID}` },
  ])('rejects invalid bounds or cursor before reading Oxy: %j', async (options) => {
    await expect(reconcileVideoMetadata(options)).rejects.toThrow();
    expect(metadataByIds).not.toHaveBeenCalled();
  });
});

describe('video media sync', () => {
  /** A film's original: past what a 32-bit column holds. */
  const FILM_BYTES = 2_469_806_847;
  const readyAt = '2026-12-13T15:00:00.000Z';
  const fileA = '01a0821e-d61a-7a78-b5d1-000000000001';
  const fileB = '01a0821e-d61a-7a78-b5d1-000000000002';
  const asset = (id: string, over: Record<string, unknown> = {}) => ({
    id,
    width: 1920,
    height: 1080,
    orientation: 'landscape',
    aspectRatio: 1920 / 1080,
    durationSec: 3888,
    size: FILM_BYTES,
    hlsReadyAt: readyAt,
    ...over,
  });
  const rowsOf = (postId: string) =>
    db.select().from(postMedia).where(eq(postMedia.postId, postId)).orderBy(postMedia.position);

  beforeEach(async () => {
    mediaChanges.mockReset();
    await clearFeedCursor(MEDIA_CHANGES_CURSOR);
  });

  it('follows the change feed, stores a size past 2 GiB, and keeps the cursor on a failed lookup', async () => {
    const postId = await seedWithMedia([{ id: fileA, type: 'video' }]);
    mediaChanges.mockResolvedValue({
      changes: [
        { id: fileA, changedAt: readyAt },
        { id: fileB, changedAt: readyAt },
      ],
      cursor: 'after-a',
      hasMore: false,
    });
    metadataByIds.mockRejectedValueOnce(new Error('Oxy is down'));

    await syncMediaChanges();
    expect(await readFeedCursor(MEDIA_CHANGES_CURSOR)).toBeUndefined();

    metadataByIds.mockResolvedValue([
      asset(fileA, { captions: [{ lang: 'en', label: 'English', auto: true, readyAt }] }),
    ]);
    await expect(syncMediaChanges()).resolves.toMatchObject({ updatedPosts: 1 });

    // Only a file a post shows is asked about.
    expect(metadataByIds).toHaveBeenLastCalledWith([fileA]);
    expect(await rowsOf(postId)).toMatchObject([
      { sizeBytes: FILM_BYTES, hlsReadyAt: new Date(readyAt) },
    ]);
    expect(await readFeedCursor(MEDIA_CHANGES_CURSOR)).toBe('after-a');
    expect(invalidatePostDetailCache).toHaveBeenCalledWith(postId);

    // The next run starts after what it read.
    await syncMediaChanges();
    expect(mediaChanges).toHaveBeenLastCalledWith({ cursor: 'after-a' });
  });

  it('stores the probe of a video that gets no ladder', async () => {
    const postId = await seedWithMedia([{ id: fileA, type: 'video' }]);
    mediaChanges.mockResolvedValue({
      changes: [{ id: fileA, changedAt: readyAt }],
      cursor: 'after-a',
      hasMore: false,
    });
    metadataByIds.mockResolvedValue([asset(fileA, { hlsReadyAt: undefined, hasAudio: true })]);

    await expect(syncMediaChanges()).resolves.toMatchObject({ updatedPosts: 1 });

    expect(await rowsOf(postId)).toMatchObject([
      { durationSec: 3888, width: 1920, hasAudio: true, sizeBytes: FILM_BYTES, hlsReadyAt: null },
    ]);
  });

  it('writes the other rows when the database refuses one', async () => {
    const postId = await seedWithMedia([
      { id: fileA, type: 'video' },
      { id: fileB, type: 'video' },
    ]);
    metadataByIds.mockResolvedValue([asset(fileA, { width: 3_000_000_000 }), asset(fileB)]);

    const [pass] = (await reconcileVideoMetadata()).passes;

    expect(pass.rowsUpdated).toBe(1);
    expect(await rowsOf(postId)).toMatchObject([
      { mediaId: fileA, hlsReadyAt: null },
      { mediaId: fileB, hlsReadyAt: new Date(readyAt) },
    ]);
  });

  it('goes on where the last bounded pass stopped, so every file is reached', async () => {
    const postId = await seedWithMedia([
      { id: fileA, type: 'video' },
      { id: fileB, type: 'video' },
    ]);
    metadataByIds.mockImplementation(async (ids: string[]) => ids.map((id) => asset(id)));
    const run = () => reconcileVideoMetadata({ limitFiles: 1, resume: true });

    expect((await run()).passes[0]).toMatchObject({ scannedThroughFileId: fileA });
    expect((await run()).passes[0]).toMatchObject({
      scannedThroughFileId: fileB,
      reachedEnd: true,
    });
    expect((await rowsOf(postId)).map((row) => row.hlsReadyAt)).toEqual([
      new Date(readyAt),
      new Date(readyAt),
    ]);
    // Wrapped: the next run starts over.
    expect((await run()).passes[0]).toMatchObject({ scannedThroughFileId: fileA });
  });

  it('reads a size still in the 32-bit column, and copies it to the 64-bit one', async () => {
    const postId = await seedWithMedia([{ id: fileA, type: 'video' }]);
    await db.update(postMedia).set({ legacySizeBytes: 4242 }).where(eq(postMedia.postId, postId));
    const sizeRead = async () =>
      (await findPostRecords(eq(posts.id, postId), { orderBy: [asc(posts.id)] }))[0].content
        .media?.[0].sizeBytes;
    expect(await sizeRead()).toBe(4242);

    expect(await backfillMediaByteSize({ batchSize: 1, pauseMs: 0 })).toMatchObject({
      postMedia: 1,
    });

    expect(await rowsOf(postId)).toMatchObject([{ sizeBytes: 4242 }]);
    expect(await backfillMediaByteSize({ pauseMs: 0 })).toMatchObject({ postMedia: 0 });
  });
});
