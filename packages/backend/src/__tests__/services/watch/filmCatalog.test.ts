import { describe, expect, it } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  PostType,
  PostVisibility,
  isFilmId,
  isFilmSlug,
  type StoredPostContent,
} from '@mention/shared-types';
import type { PostRecord } from '../../../db/posts/postRecord';
import { filterFederatablePosts } from '../../../services/federation/publicationPolicy';
import { isCatalogPost } from '../../../services/watch/catalogPost';
import {
  buildCatalog,
  type CatalogEntry,
  filmAudioShownTo,
  filmIntro,
  filmSearchWords,
  filmShownTo,
  filmPageUrl,
  filmStreamReady,
  type PostFilmRow,
  artworkEventOf,
  searchCatalog,
  synopsisIn,
  toCatalogFilm,
  toCatalogFilmDetail,
} from '../../../services/watch/filmCatalog';
import { filmAllowedIn, isCountryLimited } from '../../../services/watch/filmAvailability';
import { mapFilmPageOg } from '../../../services/webshell/filmPage';
import { filmContent } from '../../../services/webshell/prerenderPages';
import {
  buildAttachments,
  buildContent,
  buildInlineVariants,
} from '../../../services/posts/postHydration/dto';
import { resolveVariant } from '../../../services/posts/postVariants';
import { canViewerReadPost } from '../../../services/posts/postHydration/readability';
import type { ViewerContext } from '../../../services/posts/postHydration/types';
import { CATALOG_FILMS } from '../../../services/watch/catalogFilms';
import {
  canMonetize,
  FILM_LICENSES,
  filmArtworkMayBeAltered,
  licenseForbidsDerivatives,
  mayPublishFilm,
} from '../../../services/watch/filmLicense';
import { framesMayBeCut } from '../../../scripts/seedCatalogFilms';
import { filmShareImage } from '../../../services/webshell/shareImage';
import { noDerivativeFilmMedia } from '../../../services/posts/postHydration/dto';
import { decodeSubtitleFile, srtToVtt, subtitleToVtt } from '../../../services/watch/filmSubtitles';
import { attachHistoryPosts } from '../../../services/watch/watchHistory';
import { PRODUCER_TRACKS, TRANSLATED_TRACKS } from '../../../scripts/seedCatalogFilms';

function entry(slug: string, film: Partial<PostFilmRow> = {}): CatalogEntry {
  return {
    film: {
      postId: `post-${slug}`,
      slug,
      kind: 'movie',
      title: slug,
      synopsis: [
        { language: 'en', text: `${slug} in English` },
        { language: 'es', text: `${slug} en español` },
      ],
      year: 2023,
      runtimeMinutes: 98,
      director: 'Someone',
      genres: ['drama'],
      videoFileId: 'video',
      posterFileId: null,
      backdropFileId: null,
      trailerFileId: null,
      titleLogoFileId: null,
      licenseName: 'CC BY 3.0',
      licenseUrl: 'https://creativecommons.org/licenses/by/3.0/',
      attribution: 'Credit',
      rightsSourceUrl: 'https://example.org/film',
      rightsLicensor: 'Licensor',
      rightsLicense: 'CC BY 3.0',
      rightsNotes: null,
      licenseId: 'CC-BY-3.0',
      sourceUrl: 'https://example.org/film',
      attributionText: 'Credit',
      rightsHolder: 'Licensor',
      allowsCommercial: true,
      allowsDerivatives: true,
      shareAlike: false,
      requiresAttribution: true,
      allowsAds: true,
      allowsPaywall: true,
      allowsPromotion: true,
      ageRating: null,
      sensitiveContent: false,
      seriesId: null,
      seasonNumber: null,
      episodeNumber: null,
      permissionDocUrl: null,
      permissionScope: [],
      nonMonetizedLock: false,
      allowedCountries: null,
      federate: false,
      catalogStatus: 'published',
      featuredRank: null,
      createdAt: new Date(),
      updatedAt: new Date(),
      spokenAudioLanguages: [],
      audioTracks: null,
      ...film,
    },
    post: { id: `post-${slug}`, content: {} } as PostRecord,
  };
}

describe('the film catalog', () => {
  it('shows a film where its rights allow, and only worldwide films to an unknown country', () => {
    expect(filmAllowedIn(null, null)).toBe(true);
    expect(filmAllowedIn(['ES', 'PT'], 'es')).toBe(true);
    expect(filmAllowedIn(['ES', 'PT'], 'US')).toBe(false);
    expect(filmAllowedIn(['ES'], null)).toBe(false);
  });

  it('builds the hero and the rows for the reader’s country, in their language', () => {
    const catalog = buildCatalog(
      [
        entry('pendatang', { featuredRank: 1 }),
        entry('singularity', { kind: 'short', genres: ['animation'], year: 2026 }),
        entry('spain-only', { allowedCountries: ['ES'] }),
      ],
      { country: 'US' },
      'es-ES',
    );
    expect(catalog.featured?.slug).toBe('pendatang');
    expect(catalog.featured?.synopsis).toBe('pendatang en español');
    expect(catalog.rows.map((row) => row.id)).toEqual([
      'kind:movie',
      'kind:short',
      'genre:animation',
      'genre:drama',
    ]);
    const slugs = catalog.rows.flatMap((row) => row.films.map((film) => film.slug));
    expect(slugs).not.toContain('spain-only');
    expect(synopsisIn([{ language: 'en', text: 'x' }], 'fr')).toBe('x');
  });

  it('sorts titles into sections, a series once, and shows a minor only what is rated for them', () => {
    const entries = [
      entry('feature', { ageRating: '13' }),
      entry('docu', { genres: ['documentary'], ageRating: '0' }),
      entry('adults', { ageRating: '18' }),
      entry('unrated'),
      ...[2, 1].map((episode) => ({
        ...entry(`show-${episode}`, {
          kind: 'episode' as const,
          seriesId: 'show',
          seasonNumber: 1,
          episodeNumber: episode,
          ageRating: '8',
        }),
        series: { id: 'show', title: 'The Show' },
      })),
    ];
    const sections = (band?: string) =>
      Object.fromEntries(
        buildCatalog(entries, { country: null, ageBand: band }).sections.map((section) => [
          section.category,
          section.films.map((film) => film.slug),
        ]),
      );
    expect(sections()).toEqual({
      films: ['adults', 'feature', 'unrated'],
      documentaries: ['docu'],
      series: ['show-1'],
      kids: ['docu', 'show-1'],
    });
    expect(sections('teen')).toEqual({
      films: ['feature'],
      documentaries: ['docu'],
      series: ['show-1'],
      kids: ['docu', 'show-1'],
    });
    expect(sections('under13')).toEqual({
      documentaries: ['docu'],
      series: ['show-1'],
      kids: ['docu', 'show-1'],
    });
    const show = buildCatalog(entries, { country: null }).sections[2]?.films[0];
    expect(show?.series).toEqual({ id: 'show', title: 'The Show', season: 1, episode: 1 });
  });

  it('never federates a catalog film', async () => {
    const film = {
      id: 'f',
      type: PostType.FILM,
      visibility: PostVisibility.CATALOG,
      status: 'published',
    } as unknown as PostRecord;
    expect(isCatalogPost(film)).toBe(true);
    // A film marked public by mistake is still not federated.
    expect(
      await filterFederatablePosts([{ ...film, visibility: PostVisibility.PUBLIC } as PostRecord]),
    ).toEqual([]);
  });

  it('is read and acted on as any post once published, and stays its owner’s as a draft', () => {
    const reader = (viewerId: string, readable: string[] = []): ViewerContext => ({
      viewerId,
      languageCandidates: [],
      blockedIds: new Set(),
      restrictedIds: new Set(),
      follows: new Set(),
      followedBy: new Set(),
      likedPosts: new Set(),
      savedPosts: new Set(),
      boostedPosts: new Set(),
      privateProfileIds: new Set(),
      operatedAccountIds: new Set(),
      readableCatalogPostIds: new Map(readable.map((id) => [id, `slug-${id}`])),
    });
    const film = { id: 'film', visibility: PostVisibility.CATALOG, status: 'published' };
    const read = (post: typeof film, viewer: ViewerContext) =>
      canViewerReadPost(post, 'mention', [], viewer);
    // Published, its block published and allowed for this reader (`readableCatalogFilmIds`).
    expect(read(film, reader('someone', ['film']))).toBe(true);
    expect(read(film, reader('', ['film']))).toBe(true);
    // A draft block, or a film this reader's country or age does not allow: never in the set.
    expect(read(film, reader('someone'))).toBe(false);
    // A draft post, whatever the set says; its owner reads it.
    const draft = { ...film, status: 'draft' };
    expect(read(draft, reader('someone', ['film']))).toBe(false);
    expect(read(draft, reader('mention'))).toBe(true);
  });

  it('tells a film’s slug from a post id', () => {
    expect(isFilmSlug('pendatang')).toBe(true);
    expect(isFilmSlug('the-big-film-2')).toBe(true);
    expect(isFilmSlug('64b7f0c2a1d3e4f5a6b7c8d9')).toBe(false);
    expect(isFilmSlug('0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b')).toBe(false);
    expect(isFilmSlug('2023')).toBe(false);
    expect(isFilmSlug('Bad Slug')).toBe(false);
    // Watch's own pages are never a title's slug.
    expect(isFilmSlug('films')).toBe(false);
    expect(isFilmSlug('peliculas')).toBe(false);
  });

  it('tells a film’s id (its post’s UUID) from its slug, so one address names one film', () => {
    expect(isFilmId('01a26ed0-7a94-7156-87de-bf5746534894')).toBe(true);
    expect(isFilmId('01A26ED0-7A94-7156-87DE-BF5746534894')).toBe(true);
    expect(isFilmId('pendatang')).toBe(false);
    expect(isFilmId('64b7f0c2a1d3e4f5a6b7c8d9')).toBe(false);
    expect(isFilmId('01a26ed0-7a94-7156-87de-bf574653489')).toBe(false);
    expect(isFilmId('01a26ed0-7a94-7156-87de-bf574653489g')).toBe(false);
    expect(isFilmId('')).toBe(false);
    // Neither is ever the other: the router and the app tell them apart by this alone.
    for (const value of ['pendatang', 'the-big-film-2', '01a26ed0-7a94-7156-87de-bf5746534894']) {
      expect(isFilmId(value) && isFilmSlug(value), value).toBe(false);
    }
  });
});

describe('a film’s audio languages', () => {
  const dub = (language: string): NonNullable<PostFilmRow['audioTracks']>[number] => ({
    language,
    label: language,
    kind: 'dub',
    original: false,
    credit: '',
    creditUrl: '',
    licenseName: '',
    licenseUrl: '',
  });
  const english = entry('english', { spokenAudioLanguages: ['en'] });
  const spanish = entry('spanish', { spokenAudioLanguages: ['es-ES'] });
  const frenchDubbed = entry('french-dubbed', {
    spokenAudioLanguages: ['en'],
    audioTracks: [dub('fr-CA')],
  });
  const films = [
    english,
    spanish,
    frenchDubbed,
    entry('brazilian', { spokenAudioLanguages: ['pt-BR'] }),
    entry('chinese', { spokenAudioLanguages: ['zh'] }),
    entry('silent', { kind: 'short', spokenAudioLanguages: ['zxx'] }),
  ];
  const listed = (audioLanguages: string[]) =>
    films.filter(({ film }) => filmAudioShownTo(film, audioLanguages)).map(({ film }) => film.slug);

  it('lists a title heard in one of the reader’s languages, by base tag, and every title with no dialogue', () => {
    expect(listed(['es', 'en', 'fr'])).toEqual(['english', 'spanish', 'french-dubbed', 'silent']);
    expect(listed(['es'])).toEqual(['spanish', 'silent']);
    expect(listed(['fr'])).toEqual(['french-dubbed', 'silent']);
    expect(listed(['ru'])).toEqual(['silent']);
    expect(listed(['es-ES', 'pt-BR', 'zh-CN'])).toEqual([
      'spanish',
      'brazilian',
      'chinese',
      'silent',
    ]);
    expect(listed([])).toHaveLength(films.length);
    expect(toCatalogFilm(frenchDubbed).spokenAudioLanguages).toEqual(['en', 'fr']);
  });

  it('filters browse and search, falls back to every allowed title, and never closes a title', () => {
    const slugs = (catalog: ReturnType<typeof buildCatalog>) =>
      [...new Set(catalog.rows.flatMap((row) => row.films.map((film) => film.slug)))].sort();
    expect(slugs(buildCatalog(films, { country: null, audioLanguages: ['es'] }))).toEqual([
      'silent',
      'spanish',
    ]);
    const unheard = [english, spanish];
    expect(slugs(buildCatalog(unheard, { country: null, audioLanguages: ['ru'] }))).toEqual([
      'english',
      'spanish',
    ]);
    const search = (query: string, audioLanguages: string[]) =>
      searchCatalog(films, query, { country: null, audioLanguages }).films.map((f) => f.slug);
    expect(search('brazilian', ['es'])).toEqual([]);
    expect(search('brazilian', ['pt'])).toEqual(['brazilian']);
    // The page, the post and the history ask only country and age.
    expect(filmShownTo(english.film, { country: null, audioLanguages: ['ru'] })).toBe(true);
  });
});

describe('a Watch title in post details, quotes and reposts', () => {
  const content: StoredPostContent = {
    media: [{ id: 'catalog-feature', type: 'video', hlsReadyAt: '2026-12-01T12:00:00.000Z' }],
    attachments: [{ type: 'media', id: 'catalog-feature', mediaType: 'video' }],
    variants: [
      { tag: 'en', source: 'author', text: 'The title', alt: { 'catalog-feature': 'Film' } },
      {
        tag: 'es',
        source: 'author',
        text: 'El título',
        media: [{ id: 'catalog-preview', type: 'video' }],
      },
    ],
  };

  it('keeps the descriptions without sharing any file, even with a single catalog marker', async () => {
    const resolved = resolveVariant(content, 'en');
    const inline = await buildInlineVariants(content, resolved.tag, [], new Map(), true);
    for (const marker of [{ type: 'film' }, { visibility: 'catalog' }]) {
      const post = { ...marker, content };
      const body = buildContent(post, new Map(), undefined, resolved, inline);
      const attachments = buildAttachments(post, new Map(), resolved);

      expect(body).toMatchObject({
        text: 'The title',
        textLang: 'en',
        variants: [{ text: 'The title' }, { text: 'El título' }],
      });
      expect(JSON.stringify({ body, attachments })).not.toContain('catalog-');
    }

    // The same input on a regular video still has its media, inline renditions and attachments.
    const video = { content, type: 'video', visibility: 'public' };
    const body = buildContent(video, new Map(), undefined, resolved, inline);
    expect(body).toMatchObject({
      media: [{ url: expect.stringContaining('catalog-feature') }],
      variants: [{ media: [{ id: 'catalog-feature' }] }, { media: [{ id: 'catalog-preview' }] }],
      attachments: content.attachments,
    });
    expect(buildAttachments(video, new Map(), resolved).media?.[0].id).toBe('catalog-feature');
  });
});

describe('a film’s artwork', () => {
  const image = (id: string, width: number) => ({ id, type: 'image' as const, width, height: 100 });
  const dreceres = (allowsDerivatives: boolean) => ({
    ...entry('dreceres', {
      titleLogoFileId: 'logo-ca',
      allowsDerivatives,
      titleLogos: [
        {
          language: 'ca',
          fileId: 'logo-ca',
          title: 'Dreceres',
          alt: 'Dreceres',
          source: 'official',
        },
        { language: 'es', fileId: 'logo-es', title: 'Atajos', alt: 'Atajos', source: 'official' },
        {
          language: 'en',
          fileId: 'logo-en',
          title: 'Shortcuts',
          alt: 'Shortcuts',
          source: 'adapted',
        },
      ],
      backdropPool: [
        { key: 'frame', fileId: 'frame' },
        { key: 'bridge', fileId: 'bridge' },
        { key: 'gone', fileId: 'not-a-media' },
      ],
    }),
    post: {
      id: 'post-dreceres',
      content: {
        media: [
          image('logo-ca', 1544),
          image('logo-es', 537),
          image('logo-en', 746),
          image('frame', 1024),
          image('bridge', 640),
        ],
      },
    } as unknown as PostRecord,
  });

  it("shows the reader's language's title logo, else the original's; an adapted one only when derivatives are allowed", () => {
    const es = toCatalogFilm(dreceres(true), 'es-ES');
    expect(es.titleLogo?.url).toContain('logo-es');
    expect(es.titleLogoAlt).toBe('Atajos');
    expect(es.titleLogos?.map((logo) => logo.language)).toEqual(['ca', 'es', 'en']);
    expect(toCatalogFilm(dreceres(true), 'fr').titleLogo?.url).toContain('logo-ca');
    const noDerivatives = toCatalogFilm(dreceres(false), 'en');
    expect(noDerivatives.titleLogo?.url).toContain('logo-ca');
    expect(noDerivatives.titleLogos?.map((logo) => logo.language)).toEqual(['ca', 'es']);
  });

  it('shows a NoDerivatives film’s original artwork as its poster, with no card art, and says so', () => {
    const film = dreceres(true);
    film.film = {
      ...film.film,
      backdropFileId: 'frame',
      posterFileId: 'bridge',
      cardLandscapeFileId: 'frame',
    };
    const altered = toCatalogFilm(film);
    expect(altered.poster?.url).toContain('bridge');
    expect(altered.noDerivatives).toBeUndefined();
    const nd = toCatalogFilm({
      ...film,
      film: {
        ...film.film,
        licenseId: 'CC-BY-NC-ND-3.0',
        licenseUrl: 'https://creativecommons.org/licenses/by-nc-nd/3.0/',
        allowsDerivatives: false,
      },
    });
    expect(nd.noDerivatives).toBe(true);
    expect(nd.poster?.url).toContain('frame');
    expect(nd.backdrop?.url).toContain('frame');
    expect(nd.cardLandscape).toBeUndefined();
  });

  it('states what its license allows on its card and its page, with no ads, paywall or promotion for a NonCommercial one', () => {
    const open = entry('open-film');
    expect(toCatalogFilm(open).permissions).toEqual({
      allowsAds: true,
      allowsPaywall: true,
      allowsPromotion: true,
      allowsDerivatives: true,
      requiresShareAlike: false,
      requiresAttribution: true,
    });
    const nonCommercial = entry('nc-film', {
      licenseId: 'CC-BY-NC-SA-3.0',
      licenseName: 'CC BY-NC-SA 3.0',
      licenseUrl: 'https://creativecommons.org/licenses/by-nc-sa/3.0/',
      allowsCommercial: false,
      shareAlike: true,
      nonMonetizedLock: true,
      allowsAds: false,
      allowsPaywall: false,
      allowsPromotion: false,
    });
    expect(toCatalogFilm(nonCommercial).permissions).toEqual({
      allowsAds: false,
      allowsPaywall: false,
      allowsPromotion: false,
      allowsDerivatives: true,
      requiresShareAlike: true,
      requiresAttribution: true,
    });
    const playable = {
      ...nonCommercial,
      post: {
        id: 'post-nc-film',
        content: {
          media: [{ id: 'video', type: 'video', hlsReadyAt: '2026-12-01T12:00:00.000Z' }],
        },
      } as unknown as PostRecord,
    };
    expect(toCatalogFilmDetail(playable)?.permissions).toMatchObject({ allowsAds: false });
  });

  it('offers the backdrop pool whose files are the post’s, with their sizes', () => {
    const film = toCatalogFilm(dreceres(true));
    expect(film.backdrops?.map((variant) => [variant.key, variant.image.width])).toEqual([
      ['frame', 1024],
      ['bridge', 640],
    ]);
  });

  it('takes an artwork event only as one of its events, surfaces and keys', () => {
    expect(artworkEventOf({ event: 'click', surface: 'landscape', artwork: 'bridge' })).toEqual({
      event: 'click',
      surface: 'landscape',
      artwork: 'bridge',
    });
    expect(artworkEventOf({ event: 'view', surface: 'landscape', artwork: 'bridge' })).toBeNull();
    expect(artworkEventOf({ event: 'play', surface: 'page', artwork: 'Bridge!' })).toBeNull();
  });
});

describe('a film’s intro', () => {
  const playable = (film: Partial<PostFilmRow>, ready = true) => ({
    ...entry('pendatang', film),
    post: {
      id: 'post-pendatang',
      content: {
        media: [
          {
            id: 'video',
            type: 'video',
            hlsReadyAt: ready ? '2026-12-01T12:00:00.000Z' : undefined,
          },
        ],
      },
    } as unknown as PostRecord,
  });

  it('uses a finished stream for the feature and trailer and never offers the original', () => {
    const title = { trailerFileId: 'video' };
    const detail = toCatalogFilmDetail(playable(title));
    expect(detail?.video.hlsUrl).toBeTruthy();
    expect(detail?.video.url).toBe(detail?.video.hlsUrl);
    expect(detail?.video.mime).toBe('application/vnd.apple.mpegurl');
    expect(detail?.trailer?.url).toBe(detail?.video.hlsUrl);
    expect(toCatalogFilmDetail(playable(title, false))).toBeNull();
    // Until its stream is ready a film is neither listed nor served: the catalog reads only ready ones.
    expect(filmStreamReady(playable(title))).toBe(true);
    expect(filmStreamReady(playable(title, false))).toBe(false);
    expect(toCatalogFilm(playable(title, false)).trailer).toBeUndefined();
  });

  it('never offers the feature as artwork if a catalog entry names the wrong file', () => {
    const detail = toCatalogFilmDetail(
      playable({ posterFileId: 'video', titleLogoFileId: 'video' }),
    );
    expect(detail?.video.hlsUrl).toBeTruthy();
    expect(detail?.poster).toBeUndefined();
    expect(detail?.titleLogo).toBeUndefined();
  });

  it('states its audio tracks only when it has two or more, the film’s own first', () => {
    const track = (language: string, label: string, kind: 'original' | 'dub', def: boolean) => ({
      language,
      label,
      kind,
      original: def,
      credit: `Credit ${label}`,
      creditUrl: `https://example.org/${language}`,
      licenseName: 'CC BY 4.0',
      licenseUrl: 'https://creativecommons.org/licenses/by/4.0/',
    });
    const two = [track('en', 'English', 'original', true), track('es', 'Español', 'dub', false)];
    expect(toCatalogFilmDetail(playable({ audioTracks: two }))?.audioTracks).toEqual([
      {
        language: 'en',
        label: 'English',
        kind: 'original',
        original: true,
        credit: 'Credit English',
        creditUrl: 'https://example.org/en',
        license: { name: 'CC BY 4.0', url: 'https://creativecommons.org/licenses/by/4.0/' },
      },
      expect.objectContaining({ language: 'es', kind: 'dub', original: false }),
    ]);
    expect(toCatalogFilmDetail(playable({}))).not.toHaveProperty('audioTracks');
    expect(toCatalogFilmDetail(playable({ audioTracks: null }))).not.toHaveProperty('audioTracks');
    expect(toCatalogFilmDetail(playable({ audioTracks: two.slice(0, 1) }))).not.toHaveProperty(
      'audioTracks',
    );
    expect(toCatalogFilm(playable({ audioTracks: two }))).not.toHaveProperty('audioTracks');
  });

  it('is offered on the page only when both ends are known and it ends after it starts', () => {
    expect(toCatalogFilmDetail(playable({ introStart: 12.5, introEnd: 95 }))?.intro).toEqual({
      startSec: 12.5,
      endSec: 95,
    });
    expect(toCatalogFilmDetail(playable({ introStart: 0, introEnd: 40 }))?.intro).toEqual({
      startSec: 0,
      endSec: 40,
    });
    expect(toCatalogFilmDetail(playable({}))).not.toHaveProperty('intro');
    expect(filmIntro({ introStart: 30, introEnd: null })).toEqual({});
    expect(filmIntro({ introStart: 60, introEnd: 30 })).toEqual({});
    expect(filmIntro({ introStart: -1, introEnd: 30 })).toEqual({});
    expect(toCatalogFilm(playable({ introStart: 0, introEnd: 40 }))).not.toHaveProperty('intro');
  });

  it('is defined only where known, inside the film', () => {
    for (const film of CATALOG_FILMS) {
      if (!film.intro) continue;
      expect(film.intro.startSec).toBeGreaterThanOrEqual(0);
      expect(film.intro.endSec).toBeGreaterThan(film.intro.startSec);
      expect(film.intro.endSec).toBeLessThan(film.runtimeMinutes * 60);
    }
  });
});

describe('a film in the watch history', () => {
  it('is its film card, never its post, though its post is readable', () => {
    const at = { mediaIndex: 0, position: 600, duration: 4700, updatedAt: '2026-12-13T00:00:00Z' };
    const page = attachHistoryPosts(
      {
        items: [
          { postId: 'post-film', ...at },
          { postId: 'post-video', ...at },
        ],
        hasMore: false,
      },
      new Map([
        ['post-film', { id: 'post-film' } as never],
        ['post-video', { id: 'post-video' } as never],
      ]),
      new Map([['post-film', { slug: 'dreceres' } as never]]),
    );
    expect(page.items[0]).toMatchObject({ film: { slug: 'dreceres' } });
    expect(page.items[0]).not.toHaveProperty('post');
    expect(page.items[1]).toMatchObject({ post: { id: 'post-video' } });
  });
});

describe('a film’s license', () => {
  const rights = {
    allowsCommercial: false,
    permissionDocUrl: null,
    permissionScope: [] as string[],
    nonMonetizedLock: false,
  };

  it('publishes and monetizes only what the license or a written permission allows', () => {
    expect(mayPublishFilm(rights)).toBe(false);
    expect(mayPublishFilm({ ...rights, nonMonetizedLock: true })).toBe(true);
    const permitted = { ...rights, permissionDocUrl: 'doc', permissionScope: ['ads'] };
    expect(canMonetize(permitted, 'ads')).toBe(true);
    expect(canMonetize(permitted, 'paid')).toBe(false);
    expect(canMonetize({ ...permitted, nonMonetizedLock: true }, 'ads')).toBe(false);
    expect(canMonetize({ ...rights, allowsCommercial: true }, 'paid')).toBe(true);
  });

  it('tells a NoDerivatives license by its code, name or Creative Commons address, and no other', () => {
    for (const license of [
      { id: 'CC-BY-ND-2.0' },
      { id: 'CC-BY-NC-ND-3.0' },
      { id: 'cc_by_nc_nd_4.0' },
      { name: 'CC BY-ND 4.0' },
      { name: 'CC BY-NC-ND 3.0' },
      { name: 'CC BY-ND-NC 1.0' },
      { url: 'https://creativecommons.org/licenses/by-nd/2.0/' },
      { url: 'http://creativecommons.org/licenses/by-nc-nd/3.0/deed.es' },
      { url: 'https://creativecommons.org/licenses/by-nd-nc/1.0' },
      // One of them is enough.
      { id: 'CC-BY-3.0', url: 'https://creativecommons.org/licenses/by-nd/2.0/' },
    ]) {
      expect(licenseForbidsDerivatives(license), JSON.stringify(license)).toBe(true);
    }
    for (const license of [
      { id: 'CC-BY-4.0', url: 'https://creativecommons.org/licenses/by/4.0/' },
      { id: 'CC-BY-SA-4.0', name: 'CC BY-SA 4.0' },
      { id: 'CC-BY-NC-SA-4.0', url: 'https://creativecommons.org/licenses/by-nc-sa/4.0/' },
      { id: 'CC0-1.0', url: 'https://creativecommons.org/publicdomain/zero/1.0/' },
      { id: 'PDM' },
      { id: 'custom', url: '' },
      { name: 'ND Films license' },
      { url: 'https://example.org/licenses/by-nd/2.0/' },
      {},
    ]) {
      expect(licenseForbidsDerivatives(license), JSON.stringify(license)).toBe(false);
    }
  });

  it('alters a film’s imagery only where its license allows derivatives and is no ND one', () => {
    const film = {
      licenseId: 'CC-BY-3.0',
      licenseUrl: 'https://creativecommons.org/licenses/by/3.0/',
      allowsDerivatives: true,
    };
    expect(filmArtworkMayBeAltered(film)).toBe(true);
    expect(filmArtworkMayBeAltered({ ...film, allowsDerivatives: false })).toBe(false);
    // A flag the seed got wrong is overruled by the license itself.
    expect(
      filmArtworkMayBeAltered({
        ...film,
        licenseUrl: 'https://creativecommons.org/licenses/by-nc-nd/3.0/',
      }),
    ).toBe(false);
    for (const slug of ['dreceres', 'agent-327']) {
      const definition = CATALOG_FILMS.find((item) => item.slug === slug);
      expect(definition && framesMayBeCut(definition), slug).toBe(false);
    }
    for (const definition of CATALOG_FILMS) {
      const license = FILM_LICENSES[definition.licenseId];
      // Every license the catalog names agrees with its own flag.
      expect(licenseForbidsDerivatives({ id: definition.licenseId, url: license.url })).toBe(
        definition.licenseId !== 'custom' && !license.allowsDerivatives,
      );
      if (!framesMayBeCut(definition)) {
        // Its frames are whole: no crop is named for them, no preview is cut.
        expect(definition.poster.centerX, definition.slug).toBeUndefined();
        expect(definition.backdrop.centerX, definition.slug).toBeUndefined();
        expect(definition.trailer, definition.slug).toBeUndefined();
      }
    }
  });

  it('shows a NoDerivatives film’s post (a repost’s card, a feed) over its original artwork only', () => {
    const media = [
      { id: 'video', type: 'video', url: 'v.m3u8', posterUrl: 'frame?variant=w1280' },
      { id: 'poster', type: 'image', url: 'poster-crop' },
      { id: 'still', type: 'image', url: 'still', thumbUrl: 'still?variant=w640' },
      { id: 'logo', type: 'image', url: 'logo' },
    ];
    expect(noDerivativeFilmMedia(media, 'still')).toEqual([
      {
        id: 'video',
        type: 'video',
        url: 'v.m3u8',
        posterUrl: 'still',
        thumbUrl: 'still?variant=w640',
      },
      { id: 'still', type: 'image', url: 'still', thumbUrl: 'still?variant=w640' },
    ]);
    // No such file among its media: its videos alone, as they are.
    expect(noDerivativeFilmMedia(media, 'gone')).toEqual([media[0]]);
  });

  it('shares the original artwork of a film that may not be altered, and draws every other', () => {
    const art = {
      cardLandscape: { url: 'https://cdn.example/card.jpg' },
      backdrop: { url: 'https://cdn.example/frame.png', width: 1920, height: 804 },
      poster: { url: 'https://cdn.example/poster.jpg' },
      titleLogo: { url: 'https://cdn.example/logo.png' },
    };
    expect(filmShareImage(art, false)).toEqual({ kind: 'original', artwork: art.backdrop });
    expect(filmShareImage({ poster: art.poster }, false)).toEqual({
      kind: 'original',
      artwork: art.poster,
    });
    expect(filmShareImage({}, false)).toBeNull();
    expect(filmShareImage(art, true)).toEqual({
      kind: 'drawn',
      source: {
        artworkUrl: 'https://cdn.example/card.jpg',
        logoUrl: 'https://cdn.example/logo.png',
      },
    });
  });

  it("names each title logo of the catalog's by a transparent PNG it ships, adapted only where its license allows", () => {
    for (const film of CATALOG_FILMS) {
      for (const logo of film.titleLogos ?? []) {
        if (!('asset' in logo)) continue;
        const png = readFileSync(join(__dirname, '../../../../assets/film-logos', logo.asset));
        // The PNG signature, then IHDR's colour type: 6 is RGBA (an alpha channel).
        expect(png.subarray(1, 4).toString('latin1'), logo.asset).toBe('PNG');
        expect(png[25], logo.asset).toBe(6);
        expect(logo.alt, film.slug).toBe(film.title);
        if (logo.source === 'adapted')
          expect(FILM_LICENSES[film.licenseId].allowsDerivatives, film.slug).toBe(true);
      }
    }
  });

  it('publishes every film of the catalog, and cuts nothing from a NoDerivatives one', () => {
    for (const film of CATALOG_FILMS) {
      const license = FILM_LICENSES[film.licenseId];
      const rights = {
        allowsCommercial: license.allowsCommercial,
        permissionDocUrl: null,
        permissionScope: [],
        nonMonetizedLock: film.nonMonetizedLock ?? false,
      };
      expect(mayPublishFilm(rights)).toBe(true);
      if (rights.nonMonetizedLock) {
        expect(canMonetize(rights, 'ads') || canMonetize(rights, 'paid')).toBe(false);
      }
      if (!license.allowsDerivatives) {
        expect(film.trailer).toBeUndefined();
        expect(film.subtitles?.some((track) => track.source === 'translation') ?? false).toBe(
          false,
        );
      }
    }
  });
});

describe('a film’s addresses', () => {
  const playableEntry = (film: Partial<PostFilmRow>) => ({
    ...entry('pendatang', film),
    post: {
      id: 'post-pendatang',
      content: {
        media: [{ id: 'video', type: 'video', hlsReadyAt: '2026-12-01T12:00:00.000Z' }],
      },
    } as unknown as PostRecord,
  });

  it('names its page and its subtitle tracks by its id, never its slug, and keeps its own credit page current', () => {
    const base = playableEntry({
      subtitles: [
        {
          language: 'es',
          label: 'Español',
          vtt: 'WEBVTT\n',
          credit: 'Mention',
          creditUrl: filmPageUrl('pendatang'),
          licenseName: 'CC BY 3.0',
          licenseUrl: 'https://creativecommons.org/licenses/by/3.0/',
          translated: true,
        },
      ],
    });
    const detail = toCatalogFilmDetail(base);
    const page = filmPageUrl('post-pendatang');
    expect(page).toMatch(/\/watch\/post-pendatang$/);
    expect(toCatalogFilm(base).url).toBe(page);
    expect(detail?.url).toBe(page);
    expect(detail?.subtitles[0]?.url).toBe(`${page}/subtitles/es.vtt`);
    // The translation credits the film's page, stored under the address it had before ids.
    expect(detail?.subtitles[0]?.creditUrl).toBe(page);
  });
});

describe('a film’s page', () => {
  const detail = {
    id: '01a26ed0-7a94-7156-87de-bf5746534894',
    slug: 'pendatang',
    kind: 'movie' as const,
    title: 'Pendatang',
    synopsis: 'A family.',
    synopses: [{ language: 'en', text: 'A family.' }],
    year: 2023,
    runtimeMinutes: 98,
    director: 'Ken Kin',
    genres: ['drama'],
    poster: { url: 'https://cdn.example/poster.jpg' },
    url: 'https://mention.org/watch/01a26ed0-7a94-7156-87de-bf5746534894',
    video: { url: 'https://cdn.example/film.webm', durationSec: 5902 },
    license: { name: 'CC BY 3.0', url: 'https://creativecommons.org/licenses/by/3.0/' },
    attribution: 'Kuman Pictures',
    sourceUrl: 'https://commons.wikimedia.org/wiki/File:PENDATANG_(2023)_full_movie.webm',
    rightsHolder: 'Kuman Pictures',
    subtitles: [],
  };

  it('is indexed with its Movie and VideoObject where it may be shown', () => {
    const og = mapFilmPageOg(detail, {
      allowed: true,
      uploadDate: '2026-12-13T00:00:00.000Z',
      artworkMayBeAltered: true,
    });
    expect(og.robots).toBe('index,follow');
    expect(og.omitCanonical).toBeUndefined();
    expect(og.url).toBe('https://mention.org/watch/01a26ed0-7a94-7156-87de-bf5746534894');
    expect(og.image).toBe(
      'https://mention.org/watch/01a26ed0-7a94-7156-87de-bf5746534894/share.jpg',
    );
    // A title with graphic content unfurls with the brand image, never its artwork.
    expect(
      mapFilmPageOg(
        { ...detail, ageRating: '18', sensitiveContent: true },
        { allowed: true, artworkMayBeAltered: true },
      ).image,
    ).toBeUndefined();
    const graph = (og.jsonLd?.['@graph'] ?? []) as Record<string, unknown>[];
    const movie = graph.find((node) => node['@type'] === 'Movie');
    const video = graph.find((node) => node['@type'] === 'VideoObject');
    expect(movie?.director).toEqual({ '@type': 'Person', name: 'Ken Kin' });
    expect(movie?.duration).toBe('PT1H38M22S');
    expect(video?.contentUrl).toBe('https://cdn.example/film.webm');
    expect(video?.license).toBe('https://creativecommons.org/licenses/by/3.0/');
    const localized = mapFilmPageOg(
      {
        ...detail,
        titleLogos: [
          {
            language: 'ms',
            title: 'Pendatang',
            alt: 'Pendatang',
            source: 'official',
            image: { url: 'a' },
          },
          {
            language: 'en',
            title: 'Outsiders',
            alt: 'Outsiders',
            source: 'official',
            image: { url: 'b' },
          },
        ],
      },
      { allowed: true, artworkMayBeAltered: true },
    );
    const named = ((localized.jsonLd?.['@graph'] ?? []) as Record<string, unknown>[])[0];
    expect(named?.alternateName).toEqual(['Outsiders']);
  });

  it('states its post’s counts in the Movie and in its first frame, never a hidden one', () => {
    const engagement = { likes: 12, reposts: 1, replies: null, quotes: 2 };
    const og = mapFilmPageOg(detail, { allowed: true, engagement, artworkMayBeAltered: true });
    const graph = (og.jsonLd?.['@graph'] ?? []) as Record<string, unknown>[];
    const movie = graph.find((node) => node['@type'] === 'Movie');
    expect(movie?.interactionStatistic).toEqual([
      {
        '@type': 'InteractionCounter',
        interactionType: 'https://schema.org/LikeAction',
        userInteractionCount: 12,
      },
      {
        '@type': 'InteractionCounter',
        interactionType: 'https://schema.org/ShareAction',
        userInteractionCount: 1,
      },
    ]);
    const frame = filmContent({ ...detail, engagement });
    expect(frame).toContain('<h1 class="mp-title">Pendatang</h1>');
    expect(frame).toContain('A family.');
    expect(frame).toContain('<b>12</b> likes');
    expect(frame).toContain('<b>1</b> repost<');
    expect(frame).toContain('<b>2</b> quotes');
    expect(frame).not.toContain('repl');
  });

  it('states the languages it can be heard in only when it has several audio tracks', () => {
    const graph = (og: ReturnType<typeof mapFilmPageOg>) =>
      (og.jsonLd?.['@graph'] ?? []) as Record<string, unknown>[];
    const plain = graph(mapFilmPageOg(detail, { allowed: true, artworkMayBeAltered: true }));
    expect(plain.some((node) => 'inLanguage' in node)).toBe(false);
    const audioTracks = ['ms', 'es', 'en'].map((language, index) => ({
      language,
      label: language,
      kind: index === 0 ? ('original' as const) : ('dub' as const),
      original: index === 0,
      credit: 'c',
      creditUrl: 'https://example.org',
      license: { name: 'CC BY 3.0', url: 'https://creativecommons.org/licenses/by/3.0/' },
    }));
    const several = graph(
      mapFilmPageOg({ ...detail, audioTracks }, { allowed: true, artworkMayBeAltered: true }),
    );
    expect(several.find((node) => node['@type'] === 'Movie')?.inLanguage).toEqual([
      'ms',
      'es',
      'en',
    ]);
    expect(several.find((node) => node['@type'] === 'VideoObject')?.inLanguage).toEqual([
      'ms',
      'es',
      'en',
    ]);
  });

  it('names its original artwork, unaltered and at its own size, when its license allows no derivatives', () => {
    const nd = {
      ...detail,
      backdrop: { url: 'https://cdn.example/still.png', width: 1672, height: 941 },
      poster: { url: 'https://cdn.example/poster-crop.jpg', width: 384, height: 576 },
      video: { ...detail.video, posterUrl: 'https://cdn.example/poster?variant=w1280' },
      license: {
        name: 'CC BY-NC-ND 3.0',
        url: 'https://creativecommons.org/licenses/by-nc-nd/3.0/',
      },
    };
    const og = mapFilmPageOg(nd, {
      allowed: true,
      artworkMayBeAltered: false,
      originalArtworkType: 'image/png',
    });
    expect(og).toMatchObject({
      title: 'Pendatang (2023) — Watch on Mention',
      image: 'https://cdn.example/still.png',
      imageWidth: 1672,
      imageHeight: 941,
      imageType: 'image/png',
    });
    const graph = (og.jsonLd?.['@graph'] ?? []) as Record<string, unknown>[];
    expect(graph.find((node) => node['@type'] === 'Movie')?.image).toBe(
      'https://cdn.example/still.png',
    );
    expect(graph.find((node) => node['@type'] === 'VideoObject')?.thumbnailUrl).toEqual([
      'https://cdn.example/still.png',
    ]);
    // A type its host did not state is left unsaid, never guessed.
    expect(
      mapFilmPageOg(nd, { allowed: true, artworkMayBeAltered: false }).imageType,
    ).toBeUndefined();
    // The same film where its license allows derivatives: the drawn share image.
    expect(mapFilmPageOg(nd, { allowed: true, artworkMayBeAltered: true })).toMatchObject({
      image: 'https://mention.org/watch/01a26ed0-7a94-7156-87de-bf5746534894/share.jpg',
      imageWidth: 1200,
      imageHeight: 630,
      imageType: 'image/jpeg',
    });
  });

  it('is noindex, with no canonical and no file, where it may not', () => {
    const og = mapFilmPageOg(detail, { allowed: false, artworkMayBeAltered: true });
    expect(og.robots).toBe('noindex,follow');
    expect(og.omitCanonical).toBe(true);
    expect(og.jsonLd).toBeUndefined();
    expect(og.video).toBeUndefined();
  });
});

describe("a film's subtitles", () => {
  it('are WebVTT from an SRT: the header, and a point for the comma of each time', () => {
    expect(srtToVtt('\uFEFF1\r\n00:00:01,166 --> 00:00:03,875\r\nHello\r\n')).toBe(
      'WEBVTT\n\n1\n00:00:01.166 --> 00:00:03.875\nHello\n',
    );
  });
});

describe('an SRT whose cues run together', () => {
  it('gets the blank line between them back, each cue keeping its own text and times', () => {
    expect(
      srtToVtt(
        '1\r\n00:00:01,506 --> 00:00:07,890\r\nFirst  \r\n2\r\n00:00:07,890 --> 00:00:13,980\r\nSecond\r\n\r\n3\r\n00:00:14,000 --> 00:00:15,000\r\nThird\r\n',
      ),
    ).toBe(
      'WEBVTT\n\n1\n00:00:01.506 --> 00:00:07.890\nFirst  \n\n2\n00:00:07.890 --> 00:00:13.980\nSecond\n\n3\n00:00:14.000 --> 00:00:15.000\nThird\n',
    );
  });
});

describe("a publisher's subtitle file", () => {
  it('is an SRT converted, or a WebVTT file kept without its byte order mark and carriage returns', () => {
    expect(subtitleToVtt('1\r\n00:00:01,166 --> 00:00:03,875\r\nHello\r\n')).toBe(
      'WEBVTT\n\n1\n00:00:01.166 --> 00:00:03.875\nHello\n',
    );
    expect(
      subtitleToVtt('\uFEFFWEBVTT\r\n\r\nCue-1\r\n00:00:05.000 --> 00:00:12.000\r\nHi\r\n'),
    ).toBe('WEBVTT\n\nCue-1\n00:00:05.000 --> 00:00:12.000\nHi\n');
  });
});

describe("a publisher's subtitle file's encoding", () => {
  it('is UTF-8 unless its definition names another, and a file that is not what its label says stops the run', () => {
    expect(decodeSubtitleFile(new TextEncoder().encode('Educación'))).toBe('Educación');
    // "ó" is one byte (0xF3) in Windows-1252 and Cyrillic "Р" is 0xD0 in Windows-1251.
    expect(decodeSubtitleFile(new Uint8Array([0x45, 0x64, 0xf3]), 'windows-1252')).toBe('Edó');
    expect(decodeSubtitleFile(new Uint8Array([0xd0, 0xe0]), 'windows-1251')).toBe('Ра');
    expect(() => decodeSubtitleFile(new Uint8Array([0x45, 0xf3]))).toThrow();
  });
});

describe('the 1931 films of the US public domain', () => {
  const slugs = [
    'dracula-1931',
    'frankenstein-1931',
    'city-lights-1931',
    'the-public-enemy-1931',
    'monkey-business-1931',
  ];
  const films = CATALOG_FILMS.filter((item) => slugs.includes(item.slug));

  it('are the five, each public domain, never monetized, shown in the United States only and never the hero', () => {
    expect(films.map((film) => film.slug).sort()).toEqual([...slugs].sort());
    for (const film of films) {
      expect(film.kind, film.slug).toBe('movie');
      expect(film.year, film.slug).toBe(1931);
      expect(film.licenseId, film.slug).toBe('PDM');
      expect(film.nonMonetizedLock, film.slug).toBe(true);
      expect(film.allowedCountries, film.slug).toEqual(['US']);
      expect(film.featuredRank, film.slug).toBeNull();
      // Legal cleared the title cards of City Lights and Monkey Business only (`adapted`, shown where the films are).
      if (film.slug === 'city-lights-1931' || film.slug === 'monkey-business-1931') {
        expect(
          film.titleLogos?.map((logo) => logo.source),
          film.slug,
        ).toEqual(['adapted']);
      } else {
        expect(film.titleLogos, film.slug).toBeUndefined();
      }
      expect(film.download.url, film.slug).toStartWith('https://archive.org/download/');
      expect(film.attribution, film.slug).toEndWith('Public domain in the United States.');
      expect(film.rights.licensor, film.slug).toBe('Public domain (United States)');
      // Shown to a reader in the United States, never to another country or to one whose country is unknown.
      expect(filmAllowedIn(film.allowedCountries, 'US'), film.slug).toBe(true);
      expect(filmAllowedIn(film.allowedCountries, 'ES'), film.slug).toBe(false);
      expect(filmAllowedIn(film.allowedCountries, null), film.slug).toBe(false);
      expect(isCountryLimited(film.allowedCountries), film.slug).toBe(true);
    }
  });

  it('speak English, but City Lights, which is silent with synchronized music', () => {
    for (const film of films) {
      expect(film.spokenAudioLanguages, film.slug).toEqual(
        film.slug === 'city-lights-1931' ? ['zxx'] : ['en'],
      );
    }
  });

  it('cut the modern logo off the head of Monkey Business only, and take its frames from the trimmed file', () => {
    for (const film of films) {
      expect(film.download.trimStartSec, film.slug).toBe(
        film.slug === 'monkey-business-1931' ? 33 : undefined,
      );
      expect(film.download.master, film.slug).toBeUndefined();
      // Every frame is a time of the stored feature, which is shorter than the file by the cut.
      const kept = film.runtimeMinutes * 60 + 30;
      expect(film.backdrop.at, film.slug).toBeLessThan(kept);
      expect(film.poster.at, film.slug).toBeLessThan(kept);
      if (film.trailer) {
        expect(film.trailer.seconds, film.slug).toBe(10);
        expect(film.trailer.at + film.trailer.seconds, film.slug).toBeLessThan(kept);
      }
    }
  });

  it('name no mark or studio in their words', () => {
    for (const film of films) {
      for (const { text, language } of film.synopsis) {
        expect(text, `${film.slug} ${language}`).not.toMatch(/universal|paramount|warner|metro/i);
      }
    }
  });
});

describe('La Educación Prohibida', () => {
  const film = CATALOG_FILMS.find((item) => item.slug === 'la-educacion-prohibida');

  it("is CC BY-NC-SA 3.0, never monetized, credited and linked as its licensor's legal page asks", () => {
    expect(film).toBeDefined();
    if (!film) return;
    expect(film.licenseId).toBe('CC-BY-NC-SA-3.0');
    expect(FILM_LICENSES[film.licenseId]).toEqual({
      name: 'CC BY-NC-SA 3.0',
      url: 'https://creativecommons.org/licenses/by-nc-sa/3.0/',
      allowsCommercial: false,
      allowsDerivatives: true,
      shareAlike: true,
      requiresAttribution: true,
    });
    expect(film.nonMonetizedLock).toBe(true);
    expect(film.attribution).toBe('La Educación Prohibida, German Doin, CC BY-NC-SA 3.0');
    expect(film.rights.sourceUrl).toBe('https://educacionprohibida.com/?p=legales');
    expect(film.allowedCountries).toBeNull();
    // The producers' own logo as published, under the same credit line.
    expect(film.titleLogos?.map((logo) => logo.source)).toEqual(['official']);
    expect(film.spokenAudioLanguages).toEqual(['es', 'pt']);
  });

  it('plays its own Spanish sound first and the producers’ official Portuguese dub, trimmed to the film', () => {
    const [own, dub, ...rest] = film?.audioTracks ?? [];
    expect(rest).toEqual([]);
    expect(own).toEqual({ language: 'es', label: 'Español', kind: 'original' });
    expect(dub).toMatchObject({
      language: 'pt-BR',
      kind: 'dub',
      official: true,
      url: 'https://www.youtube.com/watch?v=OTerSwwxR9Y',
      credit: 'La Educación Prohibida',
      creditUrl: 'https://www.youtube.com/watch?v=OTerSwwxR9Y',
      license: {
        name: 'CC BY-NC-SA 3.0',
        url: 'https://creativecommons.org/licenses/by-nc-sa/3.0/',
      },
    });
    // Its upload carries extra material before the film, which the seed trims (a negative offset).
    expect((dub as { offsetSec?: number }).offsetSec).toBeLessThan(0);
    expect(film?.download.url).toBe('https://www.youtube.com/watch?v=-1Y9OqSJKCc');
  });

  it('has the producers’ 13 official subtitle tracks, each under the film’s license, decoded as they were saved', () => {
    const tracks = film?.subtitles ?? [];
    expect(tracks.map((track) => track.language)).toEqual([
      'es',
      'en',
      'pt-BR',
      'ca',
      'fr',
      'it',
      'de',
      'hy',
      'sr-Latn',
      'hu',
      'ro',
      'he',
      'bg',
    ]);
    const encodings: Record<string, string> = {};
    for (const track of tracks) {
      if (track.source !== 'url') throw new Error(`${track.language} is not an official file`);
      expect(track.url).toStartWith(
        'https://educacionprohibida.com/datos/pelicula/completa/subtitulos/subtitulos.php?v=',
      );
      expect(track.license).toEqual({
        name: 'CC BY-NC-SA 3.0',
        url: 'https://creativecommons.org/licenses/by-nc-sa/3.0/',
      });
      expect(track.creditUrl).toBe('https://educacionprohibida.com/?p=descargas');
      if (track.encoding) encodings[track.language] = track.encoding;
    }
    expect(encodings).toEqual({
      es: 'windows-1252',
      'pt-BR': 'windows-1252',
      bg: 'windows-1251',
    });
  });
});

describe('the catalog definitions', () => {
  it('have one film per slug, a slug a film page can have, and English and Spanish text', () => {
    const slugs = CATALOG_FILMS.map((film) => film.slug);
    expect(new Set(slugs).size).toBe(slugs.length);
    for (const film of CATALOG_FILMS) {
      expect(isFilmSlug(film.slug), film.slug).toBe(true);
      expect(film.synopsis.map((text) => text.language).sort(), film.slug).toEqual(
        expect.arrayContaining(['en', 'es']),
      );
    }
  });

  it('state a synopsis in every language the app ships, which each reader language resolves to', () => {
    // The app's languages are its locale files (packages/frontend/locales/<language>.json).
    const locales = readdirSync(join(__dirname, '../../../../../frontend/locales'))
      .filter((file) => file.endsWith('.json'))
      .map((file) => file.slice(0, -'.json'.length))
      .sort();
    expect(locales).toEqual(expect.arrayContaining(['en', 'es', 'ca', 'zh', 'pt']));
    for (const film of CATALOG_FILMS) {
      const english = film.synopsis.find((text) => text.language === 'en')?.text;
      const languages = film.synopsis.map((text) => text.language);
      expect(new Set(languages).size, film.slug).toBe(languages.length);
      for (const locale of locales) {
        const text = film.synopsis.find((entry) => entry.language === locale)?.text;
        expect(text?.trim(), `${film.slug} ${locale}`).toBeTruthy();
        if (locale !== 'en') expect(text, `${film.slug} ${locale} is English`).not.toBe(english);
        // The reader's language as the app sends it, bare or with a region.
        for (const tag of [locale, locale.toUpperCase(), `${locale}-XX`, `${locale}_XX`]) {
          expect(synopsisIn(film.synopsis, tag), `${film.slug} ${tag}`).toBe(text as string);
        }
      }
      for (const { text, language } of film.synopsis)
        expect(text, `${film.slug} ${language}`).not.toMatch(
          /open[- ]source|ad-free|no ads|sin anuncios|sense anuncis/i,
        );
    }
  });

  it('give each subtitle track a BCP 47 tag the page serves, once per film, with Mention’s translations last', () => {
    for (const film of CATALOG_FILMS) {
      const tags = (film.subtitles ?? []).map((track) => track.language);
      expect(new Set(tags.map((tag) => tag.toLowerCase())).size, film.slug).toBe(tags.length);
      for (const tag of tags) {
        // The route that serves a track takes 2 to 16 letters, digits and dashes.
        expect(Intl.getCanonicalLocales(tag)[0], `${film.slug} ${tag}`).toBe(tag);
        expect(tag, `${film.slug} ${tag}`).toMatch(/^[A-Za-z0-9-]{2,16}$/);
      }
      const sources = (film.subtitles ?? []).map((track) => track.source === 'translation');
      expect(sources, film.slug).toEqual([...sources].sort((a, b) => Number(a) - Number(b)));
    }
  });

  it('cut their artwork and preview from frames inside the film', () => {
    for (const film of CATALOG_FILMS) {
      const length = film.runtimeMinutes * 60 + 30;
      expect(film.backdrop.at, film.slug).toBeLessThan(length);
      expect(film.poster.at, film.slug).toBeLessThan(length);
      if (film.trailer)
        expect(film.trailer.at + film.trailer.seconds, film.slug).toBeLessThan(length);
    }
  });
});

describe("a film's kept subtitle tracks", () => {
  it('exist as WebVTT for every producer track and translation a definition names', () => {
    for (const film of CATALOG_FILMS) {
      for (const track of film.subtitles ?? []) {
        if (track.source !== 'producer' && track.source !== 'translation') continue;
        const stored = track.source === 'translation' ? TRANSLATED_TRACKS : PRODUCER_TRACKS;
        expect(
          stored[film.slug]?.[track.language]?.startsWith('WEBVTT'),
          `${film.slug} ${track.language}`,
        ).toBe(true);
      }
    }
  });
});

describe('a film page in the server-rendered HTML', () => {
  it('uses one compact text heading on the player even when the catalog carries artwork', () => {
    const film = {
      title: 'Dreceres & Atajos',
      titleLogo: { url: 'https://cdn.example/atajos.png' },
      titleLogoAlt: 'Atajos',
      cardLandscape: { url: 'https://cdn.example/frame.jpg' },
      year: 2014,
      runtimeMinutes: 79,
      synopsis: 'Un documental.',
      director: 'Gloria Matamala & Irene C. Matamala',
      genres: ['documentary'],
      rightsHolder: 'Gloria Matamala & Irene C. Matamala',
      attribution: 'Dreceres',
      license: {
        name: 'CC BY-NC-ND 3.0',
        url: 'https://creativecommons.org/licenses/by-nc-nd/3.0/',
      },
      sourceUrl: 'https://archive.org/details/Dreceres',
      subtitles: [],
    };
    const html = filmContent(film);
    expect(html.match(/<h1\b/g)).toHaveLength(1);
    expect(html).toContain('<h1 class="mp-title">Dreceres &amp; Atajos</h1>');
    expect(html).not.toContain('mp-title-band');
    expect(html).not.toContain(film.titleLogo.url);
    expect(html).not.toContain(film.cardLandscape.url);
  });

  it('states its facts on the page, credits its rights with the license linked, and keeps the rest in About', () => {
    const html = filmContent({
      title: 'Pendatang',
      year: 2023,
      runtimeMinutes: 98,
      synopsis: 'A family.',
      director: 'Ken Kin',
      genres: ['drama', 'science-fiction'],
      ageRating: '13',
      rightsHolder: 'Kuman Pictures',
      attribution: 'Pendatang (2023) by Kuman Pictures.',
      license: { name: 'CC BY 3.0', url: 'https://creativecommons.org/licenses/by/3.0/' },
      sourceUrl: 'https://commons.wikimedia.org/wiki/File:PENDATANG_(2023)_full_movie.webm',
      subtitles: [
        {
          label: 'English',
          credit: 'Wikimedia Commons contributors, CC BY-SA',
          creditUrl: 'https://commons.wikimedia.org/wiki/TimedText:x.en.srt',
        },
      ],
    });
    expect(html).toContain(
      'Kuman Pictures · <a href="https://creativecommons.org/licenses/by/3.0/" rel="license">CC BY 3.0</a>',
    );
    expect(html.match(/<h1\b/g)).toHaveLength(1);
    const [page, about] = html.split('<details><summary>About</summary>');
    expect(page).toContain('2023 · 1 h 38 min · Drama · Science fiction');
    expect(page).toContain('Age rating: 13+');
    expect(page).toContain('Directed by Ken Kin');
    expect(page).toContain('A family.');
    expect(about).toContain('TimedText:x.en.srt');
    expect(about).not.toContain('Directed by');
    expect(about).not.toContain('<dt>Audio</dt>');
  });

  it('credits the dubs and descriptions of its audio tracks in About, never the film’s own sound twice', () => {
    const html = filmContent({
      title: 'Pendatang',
      year: 2023,
      runtimeMinutes: 98,
      synopsis: 'A family.',
      director: 'Ken Kin',
      genres: ['drama'],
      rightsHolder: 'Kuman Pictures',
      attribution: 'Pendatang (2023) by Kuman Pictures.',
      license: { name: 'CC BY 3.0', url: 'https://creativecommons.org/licenses/by/3.0/' },
      sourceUrl: 'https://example.org/film',
      subtitles: [],
      audioTracks: [
        {
          label: 'Bahasa Melayu',
          original: true,
          credit: 'Kuman Pictures',
          creditUrl: 'https://example.org/ms',
        },
        {
          label: 'Español <doblaje>',
          original: false,
          credit: 'Doblaje & voces',
          creditUrl: 'https://example.org/es',
        },
      ],
    });
    const about = html.split('<details><summary>About</summary>')[1] ?? '';
    expect(about).toContain('<dt>Audio</dt>');
    expect(about).toContain(
      'Español &lt;doblaje&gt;: <a href="https://example.org/es">Doblaje &amp; voces</a>',
    );
    expect(about).not.toContain('Bahasa Melayu');
  });
});

describe('the film search', () => {
  const films = [
    entry('pendatang', {
      title: 'Pendatang',
      director: 'Ken Kin',
      genres: ['drama', 'science-fiction'],
      featuredRank: 1,
    }),
    entry('dominion', {
      title: 'Dominion',
      genres: ['documentary'],
      allowedCountries: ['AU'],
      synopsis: [{ language: 'en', text: 'Animal agriculture, filmed in Australia.' }],
    }),
    entry('calafou', {
      title: 'Calafou',
      kind: 'short',
      genres: ['documentary'],
      synopsis: [
        { language: 'en', text: 'A cooperative in an old textile colony.' },
        { language: 'es', text: 'Una cooperativa en una antigua colonia textil.' },
      ],
    }),
    entry('wing-it', { title: 'Wing It!', kind: 'short', genres: ['animation', 'comedy'] }),
  ];

  it('compares words without case, accents or punctuation', () => {
    expect(filmSearchWords('  Wing It! — Ciència-ficció ')).toEqual([
      'wing',
      'it',
      'ciencia',
      'ficcio',
    ]);
  });

  it('finds a film by the start of its title’s words, its director, its genre or its synopsis in any language', () => {
    const slugs = (query: string) =>
      searchCatalog(films, query, { country: null }).films.map((film) => film.slug);
    expect(slugs('pend')).toEqual(['pendatang']);
    expect(slugs('WING')).toEqual(['wing-it']);
    expect(slugs('ken kin')).toEqual(['pendatang']);
    expect(slugs('science fic')).toEqual(['pendatang']);
    expect(slugs('documentary')).toEqual(['calafou']);
    expect(slugs('colonia textil')).toEqual(['calafou']);
    expect(slugs('ing')).toEqual([]);
    expect(slugs('   ')).toEqual([]);
  });

  it('shows only what the reader’s country may watch, in their language', () => {
    expect(searchCatalog(films, 'dominion', { country: null }).films).toEqual([]);
    expect(searchCatalog(films, 'dominion', { country: 'US' }).films).toEqual([]);
    const found = searchCatalog(films, 'dominion', { country: 'AU' }, 'es').films;
    expect(found.map((film) => film.slug)).toEqual(['dominion']);
    expect(searchCatalog(films, 'calafou', { country: null }, 'es').films[0]?.synopsis).toBe(
      'Una cooperativa en una antigua colonia textil.',
    );
  });

  it('puts the films whose title matches first, each group in the catalog’s order, up to the limit', () => {
    const more = [
      ...films,
      entry('drama-short', { title: 'A short drama', kind: 'short', year: 2024 }),
    ];
    expect(searchCatalog(more, 'drama', { country: null }).films.map((film) => film.slug)).toEqual([
      'drama-short',
      'pendatang',
    ]);
    expect(searchCatalog(more, 'drama', { country: null }, undefined, 1).films).toHaveLength(1);
  });
});
