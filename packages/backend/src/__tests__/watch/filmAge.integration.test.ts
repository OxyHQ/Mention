import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import express from 'express';
import { rateLimit } from 'express-rate-limit';
import request from 'supertest';
import {
  type CatalogFilm,
  type FilmCatalogResponse,
  PostType,
  PostVisibility,
} from '@mention/shared-types';
import { closePostgres, connectPostgres, getDb } from '../../db/postgres';
import { deletePostRecord, insertPostRecord } from '../../db/posts/postRepository';
import { postFilms } from '../../db/schema/films';
import { createOptionalAuth } from '../../middleware/optionalAuth';
import { clearWatchHistory, recordWatchPosition } from '../../services/watch/watchHistory';
import { oxyWithSession } from '../helpers/oxySession';

// The post's counts and the history's ordinary posts are other suites'.
vi.mock('../../services/watch/filmEngagement', () => ({ filmEngagement: async () => undefined }));
vi.mock('../../services/posts/postBatchReads', () => ({ loadReadablePosts: async () => [] }));
// The ladder check asks the CDN (the suite is hermetic); `filmLadder.test.ts` covers it.
vi.mock('../../services/watch/filmLadder', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../services/watch/filmLadder')>()),
  hlsLadderFinished: async () => true,
}));

import filmCatalogRoutes, { filmSearchRoutes } from '../../routes/filmCatalog.routes';
import watchRoutes from '../../routes/watch.routes';
import { loadPostEngagementAudience } from '../../services/engagement/postEngagementAudience';
import { postHydrationService } from '../../services/posts/PostHydrationService';
import { catalogReader, readableCatalogFilmIds } from '../../services/watch/filmCatalog';

const OWNER = 'official-account';
const WORD = 'Agelimited';
const RATINGS = { all: '0', thirteen: '13', eighteen: '18', unrated: null } as const;
type Title = keyof typeof RATINGS;
const EVERY: Title[] = ['all', 'eighteen', 'thirteen', 'unrated'];
const FOR_TEENS: Title[] = ['all', 'thirteen'];
const READER = 'film-age-reader';
const ids = {} as Record<Title, string>;

const slugOf = (title: Title) => `film-age-${title}`;
/** Which of this suite's films a list names (the database holds other suites' films too). */
const named = (films: readonly Pick<CatalogFilm, 'slug'>[]) =>
  EVERY.filter((title) => films.some((film) => film.slug === slugOf(title)));

beforeAll(async () => {
  await connectPostgres();
  for (const title of EVERY) {
    const video = crypto.randomUUID().replaceAll('-', '');
    const post = await insertPostRecord({
      oxyUserId: OWNER,
      authorship: [{ oxyUserId: OWNER, role: 'owner', status: 'accepted' }],
      type: PostType.FILM,
      visibility: PostVisibility.CATALOG,
      status: 'published',
      content: {
        variants: [{ tag: 'en', source: 'author', text: title }],
        media: [
          {
            id: video,
            type: 'video',
            hlsReadyAt: '2026-12-01T12:00:00.000Z',
            width: 1920,
            height: 1080,
            durationSec: 600,
          },
        ],
      },
    });
    ids[title] = post.id;
    await getDb()
      .insert(postFilms)
      .values({
        postId: post.id,
        slug: slugOf(title),
        kind: 'movie',
        title: `${WORD} ${title}`,
        synopsis: [{ language: 'en', text: 'A film with an age rating.' }],
        year: 2026,
        runtimeMinutes: 10,
        director: 'Someone',
        genres: ['drama'],
        ageRating: RATINGS[title],
        spokenAudioLanguages: ['en'],
        videoFileId: video,
        licenseName: 'CC BY 4.0',
        licenseUrl: 'https://creativecommons.org/licenses/by/4.0/',
        attribution: 'Credit',
        rightsSourceUrl: 'https://example.org/film',
        rightsLicensor: 'Licensor',
        rightsLicense: 'CC BY 4.0',
        catalogStatus: 'published',
      });
    await recordWatchPosition(
      READER,
      post.id,
      { mediaIndex: 0, position: 60, duration: 600 },
      async () => true,
    );
  }
});

afterAll(async () => {
  await clearWatchHistory(READER);
  for (const id of Object.values(ids)) await deletePostRecord(id);
  await closePostgres();
});

/** Watch's own routes behind the production session check, for a reader Oxy answers for. */
async function watchAs(reader: Parameters<typeof oxyWithSession>[1] | 'signed-out') {
  const session = await oxyWithSession(READER, reader === 'signed-out' ? {} : reader);
  const app = express();
  // As in production (`app.ts`, `appRoutes.ts`): the rate limiter, then the session, checked once,
  // then the routes.
  app.use(rateLimit({ windowMs: 60_000, limit: 100 }), createOptionalAuth(session.oxy));
  app.use('/watch/films', filmCatalogRoutes);
  app.use('/search/films', filmSearchRoutes);
  app.use('/watch', watchRoutes);
  const get = (path: string) => {
    const call = request(app).get(path);
    return reader === 'signed-out' ? call : call.set('Authorization', session.authorization);
  };
  try {
    const browse = await get('/watch/films?langs=en');
    const search = await get(`/search/films?q=${WORD}&langs=en`);
    const pages = {} as Record<Title, number>;
    for (const title of EVERY) pages[title] = (await get(`/watch/films/${ids[title]}`)).status;
    const history = await get('/watch/history');
    return { browse, search, pages, history, safetyActions: session.safetyActions };
  } finally {
    await session.close();
  }
}

/** Every film a browse answer names: its hero, its rows and its sections. */
function browsed(body: FilmCatalogResponse): Title[] {
  const films = [
    ...(body.featured ? [body.featured] : []),
    ...body.rows.flatMap((row) => row.films),
    ...(body.sections ?? []).flatMap((section) => section.films),
  ];
  return named(films);
}

const historyFilms = (body: { items: { film?: CatalogFilm }[] }) =>
  named(body.items.flatMap((item) => (item.film ? [item.film] : [])));

describe('age limits of Watch’s films, through the real session check', () => {
  it.each([
    ['teen', FOR_TEENS],
    ['adult', EVERY],
    [undefined, EVERY],
  ] as const)('shows a reader of band %s the same titles everywhere', async (ageBand, shown) => {
    const watch = await watchAs({ ageBand });
    expect(watch.browse.status).toBe(200);
    expect(browsed(watch.browse.body)).toEqual(shown);
    expect(named(watch.search.body.films)).toEqual(shown);
    expect(EVERY.filter((title) => watch.pages[title] === 200)).toEqual(shown);
    expect(EVERY.filter((title) => watch.pages[title] === 404)).toEqual(
      EVERY.filter((title) => !(shown as readonly Title[]).includes(title)),
    );
    expect(historyFilms(watch.history.body)).toEqual(shown);
    // The ordinary check gives no band: each request asked Oxy's safety session once.
    expect(watch.safetyActions).toEqual(Array(3 + EVERY.length).fill('content'));
  });

  it('shows a signed-out reader every title, an adults-only one naming its rating, and asks nothing', async () => {
    const watch = await watchAs('signed-out');
    expect(browsed(watch.browse.body)).toEqual(EVERY);
    expect(named(watch.search.body.films)).toEqual(EVERY);
    const adult = watch.search.body.films.find(
      (film: CatalogFilm) => film.slug === slugOf('eighteen'),
    );
    expect(adult.ageRating).toBe('18');
    expect(watch.history.status).toBe(401);
    expect(watch.safetyActions).toEqual([]);
  });

  it('shows no film when Oxy cannot say the reader’s age', async () => {
    const watch = await watchAs({ ageBand: 'teen', safetyDown: true });
    for (const answer of [watch.browse, watch.search]) {
      expect(answer.status).toBe(503);
      expect(answer.headers['cache-control']).toBe('no-store');
      expect(answer.text).not.toContain(WORD);
    }
    expect(Object.values(watch.pages)).toEqual([503, 503, 503, 503]);
    expect(watch.history.text).not.toContain(WORD);
  });

  it('opens nothing to a supervised account', async () => {
    const watch = await watchAs({ ageBand: 'under13', supervised: true });
    expect([watch.browse.status, watch.search.status, watch.history.status]).toEqual([
      401, 401, 401,
    ]);
    expect(Object.values(watch.pages)).toEqual([401, 401, 401, 401]);
    expect(watch.safetyActions).toEqual([]);
  });
});

describe('a film read as a post', () => {
  it('asks for the age only when a film is named', async () => {
    const viewerAge = vi.fn(async () => 'teen' as const);
    const reader = catalogReader({ user: { id: READER }, viewerAge });
    expect(await readableCatalogFilmIds([crypto.randomUUID()], reader)).toEqual([]);
    expect(viewerAge).not.toHaveBeenCalled();
    const readable = await readableCatalogFilmIds(Object.values(ids), reader);
    expect(EVERY.filter((title) => readable.includes(ids[title]))).toEqual(FOR_TEENS);
    expect(viewerAge).toHaveBeenCalledTimes(1);
  });

  it('does not ask when the session already gave the band', async () => {
    const viewerAge = vi.fn(async () => 'adult' as const);
    const reader = catalogReader({ user: { id: READER, ageBand: 'teen' }, viewerAge });
    expect(await readableCatalogFilmIds([ids.eighteen], reader)).toEqual([]);
    expect(viewerAge).not.toHaveBeenCalled();
  });

  it('asks who liked a film as the reader it is', async () => {
    const hydrate = vi.spyOn(postHydrationService, 'hydratePosts').mockResolvedValue([]);
    const reader = { country: null, ageBand: async () => 'teen' as const };
    const audience = await loadPostEngagementAudience(ids.eighteen, {
      safetyRequester: { accessToken: null },
      catalogReader: reader,
    });
    expect(audience).toBeNull();
    expect(hydrate.mock.calls[0]?.[1]?.catalogReader).toBe(reader);
    hydrate.mockRestore();
  });
});
