import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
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
import { clearRuntimeOxyClient, setRuntimeOxyClient } from '../../runtime/oxyClient';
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
// Community notes are CrowdSource's, a service of its own.
vi.mock('../../services/moderation/crowdSourceClient', () => ({
  getCrowdSourceClient: () => undefined,
}));
vi.mock('../../services/monetization/promotion/impressions', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../services/monetization/promotion/impressions')>()),
  recordPromotionImpressions: vi.fn(async () => undefined),
}));

import { registerAllModules } from '../../mtn/feed/engine';
import { feedEngine } from '../../mtn/feed/engine/FeedEngine';
import { createRuntimeApp } from '../../runtimeApp';
import { loadPostEngagementAudience } from '../../services/engagement/postEngagementAudience';
import { postHydrationService } from '../../services/posts/PostHydrationService';
import { recordPromotionImpressions } from '../../services/monetization/promotion/impressions';
import { catalogReader, readableCatalogFilmIds } from '../../services/watch/filmCatalog';

const OWNER = 'official-account';
const WORD = 'Agelimited';
const RATINGS = { all: '0', thirteen: '13', eighteen: '18', unrated: null } as const;
type Title = keyof typeof RATINGS;
const EVERY: Title[] = ['all', 'eighteen', 'thirteen', 'unrated'];
const FOR_TEENS: Title[] = ['all', 'thirteen'];
const READER = 'film-age-reader';
const ids = {} as Record<Title, string>;
/** The reader's own posts, one quoting each film. */
const quotes = {} as Record<Title, string>;

const slugOf = (title: Title) => `film-age-${title}`;
/** Which of this suite's films a list names (the database holds other suites' films too). */
const named = (films: readonly Pick<CatalogFilm, 'slug'>[]) =>
  EVERY.filter((title) => films.some((film) => film.slug === slugOf(title)));

beforeAll(async () => {
  await connectPostgres();
  // The server does this at boot (`server.ts`).
  registerAllModules();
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
    const quote = await insertPostRecord({
      oxyUserId: READER,
      authorship: [{ oxyUserId: READER, role: 'owner', status: 'accepted' }],
      type: PostType.QUOTE,
      visibility: PostVisibility.PUBLIC,
      status: 'published',
      quoteOf: post.id,
      content: { variants: [{ tag: 'en', source: 'author', text: 'Look at this.' }] },
    });
    quotes[title] = quote.id;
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
  for (const id of [...Object.values(quotes), ...Object.values(ids)]) await deletePostRecord(id);
  await closePostgres();
});

type Reader = Parameters<typeof oxyWithSession>[1] | 'signed-out';

/**
 * The app production serves (`createRuntimeApp`), middleware order and all: Oxy's rate limiter signs
 * the request in first, and the session check then finds it signed in. An app put together here
 * would hide an age loaded in the wrong one of the two.
 */
async function appFor(reader: Reader) {
  const session = await oxyWithSession(READER, reader === 'signed-out' ? {} : reader);
  setRuntimeOxyClient(session.oxy);
  const { app } = createRuntimeApp();
  const signedIn = (call: request.Test) =>
    reader === 'signed-out' ? call : call.set('Authorization', session.authorization);
  return {
    get: (path: string) => signedIn(request(app).get(path)),
    post: (path: string, body: object) => signedIn(request(app).post(path).send(body)),
    safetyActions: session.safetyActions,
    close: async () => {
      clearRuntimeOxyClient();
      await session.close();
    },
  };
}

/** What Watch answers a reader, on every surface that names a film. */
async function watchAs(reader: Reader) {
  const { get, safetyActions, close } = await appFor(reader);
  try {
    const browse = await get('/watch/films?langs=en');
    const search = await get(`/search/films?q=${WORD}&langs=en`);
    const pages = {} as Record<Title, number>;
    for (const title of EVERY) pages[title] = (await get(`/watch/films/${ids[title]}`)).status;
    const history = await get('/watch/history');
    return { browse, search, pages, history, safetyActions };
  } finally {
    await close();
  }
}

/** What the feed answers a reader, and what it asked its engine for. */
async function feedAs(reader: Reader) {
  const run = vi.spyOn(feedEngine, 'run');
  vi.mocked(recordPromotionImpressions).mockClear();
  const { get, post, safetyActions, close } = await appFor(reader);
  try {
    const home = await get('/feed/mtn?descriptor=for_you');
    const [definition, context] = run.mock.calls[0] ?? [];
    const explore = await get('/feed/mtn?descriptor=explore');
    const own = await get(`/feed/mtn?descriptor=${encodeURIComponent(`author|${READER}|posts`)}`);
    const items = {} as Record<Title, number>;
    for (const title of EVERY) items[title] = (await get(`/feed/item/${ids[title]}`)).status;
    const asked = safetyActions.length;
    await post('/feed/mtn/interactions', {
      interactions: [{ event: 'impression', postUri: ids.all, feedDescriptor: 'for_you' }],
    });
    return {
      home,
      homeFeed: definition?.id,
      promoted: context?.allowsPaidPromotion,
      explore,
      own,
      items,
      asked,
      paidImpressions: vi.mocked(recordPromotionImpressions).mock.calls.length,
    };
  } finally {
    run.mockRestore();
    await close();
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

describe('age limits of Watch’s films, in the production app', () => {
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

/** The films the reader's own posts quote, as the feed shows them. */
const quotedFilms = (body: { data: { items: { id: string; quotedPost?: { id: string } }[] } }) => {
  const { items } = body.data;
  expect(items.map((item) => item.id).sort()).toEqual(Object.values(quotes).sort());
  return EVERY.filter((title) => items.some((item) => item.quotedPost?.id === ids[title]));
};

describe('age limits of the feed, in the production app', () => {
  it.each([
    ['a teen', { ageBand: 'teen' }, FOR_TEENS],
    // A supervised account is refused by the limiter's ordinary check and signed in by the next.
    ['a supervised child', { ageBand: 'under13', supervised: true }, ['all']],
    // No film, and a minor's feed: an age Oxy cannot say is never taken for an adult's.
    ['a teen while Oxy is down', { ageBand: 'teen', safetyDown: true }, []],
  ] as [string, Reader, Title[]][])(
    'gives %s the protected feed, their films and nothing paid',
    async (_who, reader, shown) => {
      const feed = await feedAs(reader);
      expect(feed.home.status).toBe(200);
      expect(feed.homeFeed).toBe('following');
      expect(feed.promoted).toBe(false);
      expect(feed.explore.status).toBe(403);
      expect(feed.explore.body.code).toBe('FEED_WITHHELD_FOR_PROFILE');
      expect(quotedFilms(feed.own.body)).toEqual(shown);
      expect(EVERY.filter((title) => feed.items[title] === 200)).toEqual(shown);
      expect(EVERY.filter((title) => feed.items[title] === 404)).toEqual(
        EVERY.filter((title) => !shown.includes(title)),
      );
      expect(feed.paidImpressions).toBe(0);
    },
  );

  it.each([
    ['an adult', { ageBand: 'adult' }, true],
    ['a person with no date of birth', {}, false],
    ['a signed-out reader', 'signed-out', false],
  ] as [string, Reader, boolean][])(
    'gives %s the standard feed and every film',
    async (_who, reader, paid) => {
      const feed = await feedAs(reader);
      expect(feed.home.status).toBe(200);
      expect(feed.homeFeed).toBe('for_you');
      expect(feed.promoted).toBe(paid);
      expect(feed.explore.status).toBe(200);
      expect(quotedFilms(feed.own.body)).toEqual(EVERY);
      expect(Object.values(feed.items)).toEqual([200, 200, 200, 200]);
      expect(feed.paidImpressions).toBe(paid ? 1 : 0);
      // One question a request, whatever it reads; none for a signed-out reader.
      expect(feed.asked).toBe(reader === 'signed-out' ? 0 : 3 + EVERY.length);
    },
  );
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
