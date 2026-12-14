import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { PostType, PostVisibility } from '@mention/shared-types';
import { closePostgres, connectPostgres, getDb } from '../../db/postgres';
import { postFilms } from '../../db/schema/films';
import { postAttachments, postMedia } from '../../db/schema/postContent';
import { isDownloadableVideo } from '../../services/watch/downloadableVideo';
import { clearPostScope, postScope, seedCrosspostCluster, seedPost } from '../helpers/postFixtures';

const scope = postScope('download-video');
const author = scope.user('author');

function content(fileId: string) {
  return {
    variants: [{ source: 'author' as const, tag: 'en', text: 'Video' }],
    media: [{ id: fileId, type: 'video' as const }],
  };
}

beforeAll(async () => {
  await connectPostgres();
});
afterEach(() => clearPostScope(scope));
afterAll(() => closePostgres());

describe('the video download boundary', () => {
  it('binds a public video to its own post and author and respects withholding and federation', async () => {
    const id = randomUUID();
    const upload = await seedPost(scope, { type: PostType.VIDEO, content: content(id) });
    expect(await isDownloadableVideo(upload.id, id, author)).toBe(true);
    expect(await isDownloadableVideo(upload.id, id, scope.user('other'))).toBe(false);
    expect(await isDownloadableVideo(upload.id, randomUUID(), author)).toBe(false);
    const update = (change: Partial<typeof postMedia.$inferInsert>) =>
      getDb().update(postMedia).set(change).where(eq(postMedia.postId, upload.id));
    await update({ cachedFromFederation: true });
    expect(await isDownloadableVideo(upload.id, id, author)).toBe(false);
    await update({ cachedFromFederation: false, remoteUrl: 'https://example.test/movie' });
    expect(await isDownloadableVideo(upload.id, id, author)).toBe(false);
    await update({ remoteUrl: null, withheld: 'blocked' });
    expect(await isDownloadableVideo(upload.id, id, author)).toBe(false);
  });

  it('excludes a catalog post, copies of its media and members of the same cluster without a film row', async () => {
    const id = randomUUID();
    const film = await seedPost(scope, {
      type: PostType.FILM,
      visibility: PostVisibility.CATALOG,
      content: content(id),
    });
    const copy = await seedPost(scope, { content: content(id) });
    const alternate = randomUUID();
    const mirror = await seedPost(scope, { content: content(alternate) });
    await seedCrosspostCluster(mirror.id, film.id);
    expect(await isDownloadableVideo(film.id, id, author)).toBe(false);
    expect(await isDownloadableVideo(copy.id, id, author)).toBe(false);
    expect(await isDownloadableVideo(mirror.id, alternate, author)).toBe(false);
  });

  it('excludes a draft film even on an ordinary post, plus its original, trailer and attachments', async () => {
    const original = randomUUID();
    const trailer = randomUUID();
    const attachment = randomUUID();
    const linked = randomUUID();
    const film = await seedPost(scope, { type: PostType.VIDEO, content: content(linked) });
    await getDb()
      .insert(postFilms)
      .values({
        postId: film.id,
        slug: `download-film-${randomUUID()}`,
        kind: 'movie',
        title: 'Test film',
        synopsis: [],
        year: 2026,
        runtimeMinutes: 40,
        director: 'Test',
        genres: ['documentary'],
        videoFileId: original,
        trailerFileId: trailer,
        catalogStatus: 'draft',
        licenseName: 'CC BY 4.0',
        licenseUrl: 'https://creativecommons.org/licenses/by/4.0/',
        attribution: 'Test',
        rightsSourceUrl: 'https://example.test/title',
        rightsLicensor: 'Test',
        rightsLicense: 'CC BY 4.0',
      });
    await getDb().insert(postAttachments).values({
      postId: film.id,
      position: 5,
      type: 'media',
      attachmentId: attachment,
      mediaType: 'video',
    });
    expect(await isDownloadableVideo(film.id, linked, author)).toBe(false);
    for (const id of [original, trailer, attachment, linked]) {
      const mirror = await seedPost(scope, { type: PostType.VIDEO, content: content(id) });
      expect(await isDownloadableVideo(mirror.id, id, author)).toBe(false);
    }
  });
});
