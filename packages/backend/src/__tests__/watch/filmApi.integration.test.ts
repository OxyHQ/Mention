import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { PostType, PostVisibility } from '@mention/shared-types';
import { closePostgres, connectPostgres, getDb } from '../../db/postgres';
import { deletePostRecord, insertPostRecord } from '../../db/posts/postRepository';
import { postFilms } from '../../db/schema/films';
import { config } from '../../config';

// The post's counts are another service's: this suite reads what the route names by id and by slug.
vi.mock('../../services/watch/filmEngagement', () => ({ filmEngagement: async () => undefined }));

import filmCatalogRoutes from '../../routes/filmCatalog.routes';

// The ladder check asks the CDN (the suite is hermetic); `filmLadder.test.ts` covers it.
vi.mock('../../services/watch/filmLadder', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../services/watch/filmLadder')>()),
  hlsLadderFinished: async () => true,
}));

const OWNER = 'official-account';
const VIDEO = '0193a1b2c3d47e5f8a9b0c1d2e3f4a5b';
const SLUG = 'api-test-film';
let postId = '';

function makeApp() {
  const app = express();
  app.use(express.json());
  app.use('/watch/films', filmCatalogRoutes);
  return app;
}

beforeAll(async () => {
  await connectPostgres();
  const post = await insertPostRecord({
    oxyUserId: OWNER,
    authorship: [{ oxyUserId: OWNER, role: 'owner', status: 'accepted' }],
    type: PostType.FILM,
    visibility: PostVisibility.CATALOG,
    status: 'published',
    content: {
      variants: [{ tag: 'en', source: 'author', text: 'Api film' }],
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
      slug: SLUG,
      kind: 'short',
      title: 'Api film',
      synopsis: [{ language: 'en', text: 'A film read by its id.' }],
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
    });
});

afterAll(async () => {
  if (postId) await deletePostRecord(postId);
  await closePostgres();
});

describe('GET /watch/films/:key', () => {
  it('answers by the film’s id, naming its page by that id', async () => {
    const res = await request(makeApp()).get(`/watch/films/${postId}`);
    expect(res.status).toBe(200);
    expect(res.body.id).toBe(postId);
    expect(res.body.slug).toBe(SLUG);
    expect(res.body.url).toBe(`${config.web.origin}/watch/${postId}`);
  });

  it('keeps answering by the slug, for the apps and links that name it, with the same page', async () => {
    const bySlug = await request(makeApp()).get(`/watch/films/${SLUG}`);
    const byId = await request(makeApp()).get(`/watch/films/${postId}`);
    expect(bySlug.status).toBe(200);
    expect(bySlug.body).toEqual(byId.body);
  });

  it('answers 404 for an id or a slug that names no published film, and for what is neither', async () => {
    for (const key of [
      '0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b',
      'no-such-film',
      'Not A Key',
      '2023',
    ]) {
      const res = await request(makeApp()).get(`/watch/films/${encodeURIComponent(key)}`);
      expect(res.status, key).toBe(404);
    }
  });

  it('takes an artwork event by the id as by the slug (none counted for a film with no pool)', async () => {
    const event = { event: 'click', surface: 'landscape', artwork: 'frame' };
    for (const key of [postId, SLUG]) {
      const res = await request(makeApp()).post(`/watch/films/${key}/artwork-events`).send(event);
      expect(res.status, key).toBe(404);
    }
    const bad = await request(makeApp()).post(`/watch/films/${postId}/artwork-events`).send({});
    expect(bad.status).toBe(400);
  });
});
