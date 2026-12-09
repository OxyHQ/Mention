import { afterAll, afterEach, beforeAll, beforeEach, describe, it, expect, vi } from 'vitest';
import { PostType, PostVisibility, type MediaItem } from '@mention/shared-types';

/**
 * The media-metadata retry job, against REAL ROWS.
 *
 * Enrichment updates intrinsic columns in place. Assertions read the actual
 * stored rows, including identity and concurrent edits, rather than mocking
 * the persistence boundary.
 *
 * Oxy's probe is still stubbed: it is a network call, and the behaviour under
 * test is what the job does with its answer.
 */
const enrichFromOxy = vi.fn();
const needsOxyRetry = vi.fn();
const rejectedHls = new Map<string, string>();

vi.mock('../../services/media/MediaMetadataService', async (importOriginal) => ({
  // The real comparison: what counts as a change is part of what is under test.
  ...(await importOriginal<typeof import('../../services/media/MediaMetadataService')>()),
  mediaMetadataService: {
    enrichFromOxyWithRejections: async (...args: unknown[]) => ({
      items: await enrichFromOxy(...args),
      rejectedHls,
    }),
    needsOxyRetry: (...args: unknown[]) => needsOxyRetry(...args),
  },
}));

vi.mock('../../queue/producers', () => ({
  enqueueMediaMetadataEnrich: vi.fn().mockResolvedValue(true),
}));

vi.mock('../../utils/logger', () => ({
  logger: { warn: vi.fn(), debug: vi.fn(), info: vi.fn(), error: vi.fn() },
}));

import { eq } from 'drizzle-orm';
import { postMedia } from '../../db/schema/postContent';
import { oxyFileCaptions } from '../../db/schema/oxyFiles';
import { closePostgres, connectPostgres, getDb } from '../../db/postgres';
import { deletePostRecord, insertPostRecord, loadPostRecord } from '../../db/posts/postRepository';
import {
  processMediaMetadataEnrichJob,
  patchPostMediaMetadata,
  MediaMetadataPendingError,
} from '../../services/media/mediaMetadataEnrichJob';

const OXY_ID = '65fdc8c8c8c8c8c8c8c8c8c8';
const AUTHOR = 'oxy-media-author';
const created: string[] = [];

/** A mirrored federated video whose Oxy probe has not landed yet. */
const pendingVideo: MediaItem = { id: OXY_ID, type: 'video' };
/** The same item once Oxy has derived its intrinsics. */
const probedVideo: MediaItem = {
  id: OXY_ID,
  type: 'video',
  width: 720,
  height: 1280,
  durationSec: 117.017,
  orientation: 'portrait',
  aspectRatio: 0.5625,
};

async function seedPostWithMedia(media: MediaItem[]): Promise<string> {
  const record = await insertPostRecord({
    oxyUserId: AUTHOR,
    authorship: [{ oxyUserId: AUTHOR, role: 'owner', status: 'accepted' }],
    type: media.length > 0 ? PostType.VIDEO : PostType.TEXT,
    visibility: PostVisibility.PUBLIC,
    status: 'published',
    content: {
      variants: [{ source: 'author', text: 'a clip', tag: 'en' }],
      ...(media.length > 0 ? { media } : {}),
    },
  });
  created.push(record.id);
  return record.id;
}

async function storedMedia(postId: string): Promise<MediaItem[]> {
  const record = await loadPostRecord(postId);
  return record?.content.media ?? [];
}

beforeAll(async () => {
  await connectPostgres();
});

beforeEach(() => {
  vi.clearAllMocks();
  rejectedHls.clear();
});

afterEach(async () => {
  for (const id of created.splice(0).reverse()) {
    await deletePostRecord(id, undefined);
  }
});

afterAll(async () => {
  await closePostgres();
});

describe('processMediaMetadataEnrichJob', () => {
  it('THROWS while Oxy metadata is still pending, so BullMQ actually retries', async () => {
    // The load-bearing assertion. BullMQ only re-runs a job that throws: a
    // handler returning normally consumes its single delivery and leaves the
    // queue's `attempts`/`backoff` inert. Returning here is what the handler used
    // to do, which is why federated video never acquired a duration.
    const postId = await seedPostWithMedia([pendingVideo]);
    enrichFromOxy.mockResolvedValue([pendingVideo]);
    needsOxyRetry.mockReturnValue(true);

    await expect(processMediaMetadataEnrichJob(postId)).rejects.toThrow(MediaMetadataPendingError);
    await expect(processMediaMetadataEnrichJob(postId)).rejects.toThrow(/still pending/i);
  });

  it('resolves without throwing once Oxy has derived the metadata', async () => {
    const postId = await seedPostWithMedia([pendingVideo]);
    enrichFromOxy.mockResolvedValue([probedVideo]);
    needsOxyRetry.mockReturnValue(false);

    await expect(processMediaMetadataEnrichJob(postId)).resolves.toBeUndefined();
    expect(await storedMedia(postId)).toEqual([probedVideo]);
  });

  it('persists the enriched intrinsics onto the stored media row', async () => {
    const postId = await seedPostWithMedia([pendingVideo]);
    enrichFromOxy.mockResolvedValue([probedVideo]);
    needsOxyRetry.mockReturnValue(false);

    await patchPostMediaMetadata(postId);

    expect(await storedMedia(postId)).toEqual([probedVideo]);
  });

  it("persists Oxy's HLS ladder stamp once it arrives, with nothing else changed", async () => {
    // The ladder finishes after the probe: dimensions are already stored, and the
    // stamp alone must still be written, or the DTO never carries an `hlsUrl`.
    const postId = await seedPostWithMedia([probedVideo]);
    const stamped = { ...probedVideo, hlsReadyAt: '2026-10-10T18:00:00.000Z' };
    enrichFromOxy.mockResolvedValue([stamped]);
    needsOxyRetry.mockReturnValue(false);

    await patchPostMediaMetadata(postId);

    expect(await storedMedia(postId)).toEqual([stamped]);
  });

  it('keeps the gallery order while updating intrinsic columns', async () => {
    const first: MediaItem = { id: 'media-a', type: 'image' };
    const second: MediaItem = { id: 'media-b', type: 'image' };
    const third: MediaItem = { id: 'media-c', type: 'image' };
    const postId = await seedPostWithMedia([first, second, third]);
    enrichFromOxy.mockResolvedValue([
      { ...first, width: 10, height: 10 },
      { ...second, width: 20, height: 20 },
      { ...third, width: 30, height: 30 },
    ]);
    needsOxyRetry.mockReturnValue(false);

    await patchPostMediaMetadata(postId);

    expect((await storedMedia(postId)).map((item) => item.id)).toEqual([
      'media-a',
      'media-b',
      'media-c',
    ]);
  });

  it('clears only an explicit matching generation without replacing the media row', async () => {
    const old = '2026-10-01T00:00:00.000Z';
    const postId = await seedPostWithMedia([
      { ...probedVideo, hlsReadyAt: old, alt: 'Keep caption' },
    ]);
    const [before] = await getDb().select().from(postMedia).where(eq(postMedia.postId, postId));
    rejectedHls.set(OXY_ID, old);
    enrichFromOxy.mockResolvedValue([probedVideo]);
    needsOxyRetry.mockReturnValue(true);
    await patchPostMediaMetadata(postId);
    const [after] = await getDb().select().from(postMedia).where(eq(postMedia.postId, postId));
    expect(after).toEqual({ ...before, hlsReadyAt: null });
  });

  it.each(['new-generation', 'cleared', 'replaced-file'])(
    'does not overwrite a %s while enrichment is pending',
    async (change) => {
      const old = '2026-10-01T00:00:00.000Z';
      const newer = new Date('2026-10-23T00:00:00.000Z');
      const postId = await seedPostWithMedia([{ ...probedVideo, hlsReadyAt: old }]);
      const [before] = await getDb().select().from(postMedia).where(eq(postMedia.postId, postId));
      let expected = before;
      enrichFromOxy.mockImplementation(async () => {
        [expected] = await getDb()
          .update(postMedia)
          .set(
            change === 'new-generation'
              ? { hlsReadyAt: newer }
              : change === 'cleared'
                ? { hlsReadyAt: null }
                : { mediaId: 'replacement-file' },
          )
          .where(eq(postMedia.id, before.id))
          .returning();
        return [{ ...probedVideo, width: 123, hlsReadyAt: old }];
      });
      needsOxyRetry.mockReturnValue(false);
      await patchPostMediaMetadata(postId);
      const [after] = await getDb().select().from(postMedia).where(eq(postMedia.postId, postId));
      expect(after).toEqual(expected);
    },
  );

  it('does not write when nothing changed', async () => {
    const postId = await seedPostWithMedia([probedVideo]);
    enrichFromOxy.mockResolvedValue([probedVideo]);
    needsOxyRetry.mockReturnValue(false);

    await patchPostMediaMetadata(postId);

    expect(await storedMedia(postId)).toEqual([probedVideo]);
  });

  it('propagates a genuine patch failure rather than reporting it as pending', async () => {
    const postId = await seedPostWithMedia([pendingVideo]);
    enrichFromOxy.mockRejectedValue(new Error('oxy unreachable'));

    await expect(processMediaMetadataEnrichJob(postId)).rejects.toThrow('oxy unreachable');
    // A transport failure must NOT be relabelled as a pending probe — the two
    // have different causes and the pending path must stay attributable.
    await expect(processMediaMetadataEnrichJob(postId)).rejects.not.toThrow(
      MediaMetadataPendingError,
    );
  });

  it("stores the video's caption tracks on its file and its poster revision on the row, and clears them", async () => {
    const fileId = '019b0c4a-7a0c-7000-8000-00000000c0de';
    const video: MediaItem = { ...probedVideo, id: fileId };
    const postId = await seedPostWithMedia([video]);
    const es = { lang: 'es', label: 'Español', auto: false, readyAt: '2026-12-09T10:00:00.000Z' };
    enrichFromOxy.mockResolvedValue([
      { ...video, captions: [es], posterRevision: '2026-12-09T12:00:00.000Z' },
    ]);
    needsOxyRetry.mockReturnValue(false);

    try {
      await patchPostMediaMetadata(postId);

      const [stored] = await storedMedia(postId);
      expect(stored.captions).toEqual([es]);
      expect(stored.posterRevision).toBe('2026-12-09T12:00:00.000Z');

      // The tracks belong to the FILE: a second post showing it shows them too.
      const otherPostId = await seedPostWithMedia([video]);
      expect((await storedMedia(otherPostId))[0].captions).toEqual([es]);

      // The job reads the stored tracks back, so an answer with none clears them.
      enrichFromOxy.mockImplementation(async (items: MediaItem[]) => {
        expect(items[0].captions).toEqual([es]);
        return [{ ...video, captions: [] }];
      });
      await patchPostMediaMetadata(postId);

      const [cleared] = await storedMedia(postId);
      expect(cleared).not.toHaveProperty('captions');
      expect(cleared).not.toHaveProperty('posterRevision');
    } finally {
      await getDb().delete(oxyFileCaptions).where(eq(oxyFileCaptions.fileId, fileId));
    }
  });

  it('is a no-op for a post with no media', async () => {
    const postId = await seedPostWithMedia([]);

    await expect(processMediaMetadataEnrichJob(postId)).resolves.toBeUndefined();
    expect(enrichFromOxy).not.toHaveBeenCalled();
  });

  it('is a no-op for a post that no longer exists', async () => {
    await expect(processMediaMetadataEnrichJob('gone-for-good')).resolves.toBeUndefined();
    expect(enrichFromOxy).not.toHaveBeenCalled();
  });
});
