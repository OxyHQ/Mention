import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { PostType, PostVisibility } from '@mention/shared-types';
import { closePostgres, connectPostgres, getDb } from '../../db/postgres';
import { deletePostRecord, insertPostRecord } from '../../db/posts/postRepository';
import { config } from '../../config';
import { postFilms } from '../../db/schema/films';
import { eq } from 'drizzle-orm';
import {
  filmSubtitle,
  isPublishedFilmPost,
  publishedFilm,
  publishedFilmIdOfSlug,
  readableCatalogFilmIds,
  readableCatalogFilms,
  toCatalogFilmDetail,
} from '../../services/watch/filmCatalog';

// The ladder check asks the CDN (the suite is hermetic); `filmLadder.test.ts` covers it.
const ladder = vi.hoisted(() => ({ finished: true }));
vi.mock('../../services/watch/filmLadder', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../services/watch/filmLadder')>()),
  hlsLadderFinished: async () => ladder.finished,
}));

const OWNER = 'official-account';
const VIDEO = '0193a1b2c3d47e5f8a9b0c1d2e3f4a5b';
let postId = '';

beforeAll(async () => {
  await connectPostgres();
  const post = await insertPostRecord({
    oxyUserId: OWNER,
    authorship: [{ oxyUserId: OWNER, role: 'owner', status: 'accepted' }],
    type: PostType.FILM,
    visibility: PostVisibility.CATALOG,
    status: 'published',
    content: {
      variants: [{ tag: 'en', source: 'author', text: 'Test film' }],
      media: [
        {
          id: VIDEO,
          type: 'video',
          hlsReadyAt: '2026-12-01T12:00:00.000Z',
          width: 1920,
          height: 1080,
          durationSec: 600,
        },
      ],
    },
  });
  postId = post.id;
  await getDb()
    .insert(postFilms)
    .values({
      postId,
      slug: 'test-film',
      kind: 'short',
      title: 'Test film',
      synopsis: [
        { language: 'en', text: 'A test.' },
        { language: 'es', text: 'Una prueba.' },
      ],
      year: 2026,
      runtimeMinutes: 10,
      director: 'Someone',
      videoFileId: VIDEO,
      licenseName: 'CC BY 4.0',
      licenseUrl: 'https://creativecommons.org/licenses/by/4.0/',
      attribution: 'Credit',
      rightsSourceUrl: 'https://example.org/film',
      rightsLicensor: 'Licensor',
      rightsLicense: 'CC BY 4.0',
      catalogStatus: 'published',
      subtitles: ['en', 'zh-Hans'].map((language) => ({
        language,
        label: language,
        vtt: `WEBVTT\n\n00:00:01.000 --> 00:00:02.000\n${language}\n`,
        credit: 'Someone',
        creditUrl: 'https://example.org/subtitles',
        licenseName: 'CC BY 4.0',
        licenseUrl: 'https://creativecommons.org/licenses/by/4.0/',
      })),
    });
});

afterAll(async () => {
  if (postId) await deletePostRecord(postId);
  await closePostgres();
});

describe('a catalog film, stored', () => {
  it('is not the catalog’s while its ladder is only partly stored, and is once it is whole', async () => {
    ladder.finished = false;
    try {
      expect(await publishedFilm('test-film')).toBeNull();
      // Its post is not marked a film either: nothing opens the page that would answer 404.
      expect([...(await readableCatalogFilms([postId], { country: null })).keys()]).toEqual([]);
      expect(await isPublishedFilmPost(postId)).toBe(false);
    } finally {
      ladder.finished = true;
    }
    expect(await publishedFilm('test-film')).not.toBeNull();
    expect([...(await readableCatalogFilms([postId], { country: null })).keys()]).toEqual([postId]);
    expect(await isPublishedFilmPost(postId)).toBe(true);
  });

  it('is read by its id or by its slug, and its page is named by its id', async () => {
    expect((await publishedFilm(postId))?.film.postId).toBe(postId);
    expect((await publishedFilm('test-film'))?.film.postId).toBe(postId);
    expect(await publishedFilm('another-film')).toBeNull();
    expect(await publishedFilm('0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b')).toBeNull();
    expect(await publishedFilmIdOfSlug('test-film')).toBe(postId);
    expect(await publishedFilmIdOfSlug('another-film')).toBeNull();
    const entry = await publishedFilm(postId);
    const detail = entry ? toCatalogFilmDetail(entry) : null;
    expect(detail?.id).toBe(postId);
    expect(detail?.url).toBe(`${config.web.origin}/watch/${postId}`);
    expect(detail?.subtitles?.map((track) => track.url)).toEqual([
      `${config.web.origin}/watch/${postId}/subtitles/en.vtt`,
      `${config.web.origin}/watch/${postId}/subtitles/zh-Hans.vtt`,
    ]);
  });

  it('is read by the catalog with its feature, in the reader’s language', async () => {
    const entry = await publishedFilm('test-film');
    expect(entry?.film.postId).toBe(postId);
    const detail = entry ? toCatalogFilmDetail(entry, 'es') : null;
    expect(detail?.synopsis).toBe('Una prueba.');
    expect(detail?.video.durationSec).toBe(600);
    expect(detail?.video.hlsUrl).toBeTruthy();
    expect(detail?.video.url).toBe(detail?.video.hlsUrl);
    expect(detail?.url).toMatch(new RegExp(`/watch/${postId}$`));
  });

  it("names its page from its post only once published: a draft's post address names nothing", async () => {
    expect(await isPublishedFilmPost(postId)).toBe(true);
    expect(await isPublishedFilmPost('0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b')).toBe(false);
    await getDb()
      .update(postFilms)
      .set({ catalogStatus: 'draft' })
      .where(eq(postFilms.postId, postId));
    try {
      expect(await isPublishedFilmPost(postId)).toBe(false);
      expect(await publishedFilm('test-film')).toBeNull();
      expect(await publishedFilm(postId)).toBeNull();
      expect(await publishedFilmIdOfSlug('test-film')).toBeNull();
    } finally {
      await getDb()
        .update(postFilms)
        .set({ catalogStatus: 'published' })
        .where(eq(postFilms.postId, postId));
    }
  });

  it('lists its subtitle tracks in order without their text, which each track’s address serves', async () => {
    const entry = await publishedFilm('test-film');
    expect(entry?.film.subtitles?.map((track) => track.language)).toEqual(['en', 'zh-Hans']);
    expect(entry?.film.subtitles?.[0]).not.toHaveProperty('vtt');
    expect((await filmSubtitle(postId, 'ZH-HANS', null))?.vtt).toContain('zh-Hans');
    expect((await filmSubtitle(postId, 'ZH-HANS', null))?.countryLimited).toBe(false);
    expect(await filmSubtitle(postId, 'fr', null)).toBeNull();
    // Its slug is no address of a track: the web route sends it to the id's.
    expect(await filmSubtitle('test-film', 'en', null)).toBeNull();
  });

  it('serves a track of a film shown in some countries only to those countries, and to nobody whose country is unknown', async () => {
    await getDb()
      .update(postFilms)
      .set({ allowedCountries: ['US', 'CA'] })
      .where(eq(postFilms.postId, postId));
    try {
      expect(await filmSubtitle(postId, 'en', 'US')).toMatchObject({ countryLimited: true });
      expect(await filmSubtitle(postId, 'en', 'ca')).toMatchObject({ countryLimited: true });
      expect(await filmSubtitle(postId, 'en', 'ES')).toBeNull();
      expect(await filmSubtitle(postId, 'en', null)).toBeNull();
      expect(await readableCatalogFilmIds([postId], { country: 'ES' })).toEqual([]);
      expect(await readableCatalogFilmIds([postId], { country: null })).toEqual([]);
      expect(await readableCatalogFilmIds([postId], { country: 'US' })).toEqual([postId]);
      // An empty list is no list: the film is shown worldwide.
      await getDb()
        .update(postFilms)
        .set({ allowedCountries: [] })
        .where(eq(postFilms.postId, postId));
      expect(await filmSubtitle(postId, 'en', null)).toMatchObject({ countryLimited: false });
      expect(await readableCatalogFilmIds([postId], { country: null })).toEqual([postId]);
    } finally {
      await getDb()
        .update(postFilms)
        .set({ allowedCountries: null })
        .where(eq(postFilms.postId, postId));
    }
  });

  it('is a post to read and act on once published, for the readers its rating allows; a draft is not', async () => {
    const anyone = { country: null };
    expect(await readableCatalogFilmIds([postId], anyone)).toEqual([postId]);
    // Each with its slug: what the post is called by in the app (`HydratedPostSummary.film`).
    expect([...(await readableCatalogFilms([postId], anyone))]).toEqual([[postId, 'test-film']]);
    await getDb().update(postFilms).set({ ageRating: '18' }).where(eq(postFilms.postId, postId));
    expect(await readableCatalogFilmIds([postId], { country: null, ageBand: 'teen' })).toEqual([]);
    await getDb()
      .update(postFilms)
      .set({ ageRating: null, catalogStatus: 'draft' })
      .where(eq(postFilms.postId, postId));
    try {
      expect(await readableCatalogFilmIds([postId], anyone)).toEqual([]);
    } finally {
      await getDb()
        .update(postFilms)
        .set({ catalogStatus: 'published' })
        .where(eq(postFilms.postId, postId));
    }
  });

  it('offers its intro as seconds once both ends are stored, and refuses half of one or one that ends first', async () => {
    let entry = await publishedFilm('test-film');
    expect(entry ? toCatalogFilmDetail(entry) : null).not.toHaveProperty('intro');
    await getDb()
      .update(postFilms)
      .set({ introStart: 4.5, introEnd: 62 })
      .where(eq(postFilms.postId, postId));
    try {
      entry = await publishedFilm('test-film');
      expect(entry ? toCatalogFilmDetail(entry)?.intro : null).toEqual({
        startSec: 4.5,
        endSec: 62,
      });
      await expect(
        getDb().update(postFilms).set({ introEnd: null }).where(eq(postFilms.postId, postId)),
      ).rejects.toThrow();
      await expect(
        getDb().update(postFilms).set({ introEnd: 2 }).where(eq(postFilms.postId, postId)),
      ).rejects.toThrow();
    } finally {
      await getDb()
        .update(postFilms)
        .set({ introStart: null, introEnd: null })
        .where(eq(postFilms.postId, postId));
    }
  });

  it('cannot be marked to federate', async () => {
    await expect(
      getDb().update(postFilms).set({ federate: true }).where(eq(postFilms.postId, postId)),
    ).rejects.toThrow();
  });
});
