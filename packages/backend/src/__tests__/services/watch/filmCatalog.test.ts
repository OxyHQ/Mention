import { describe, expect, it } from 'bun:test';
import { PostType, PostVisibility, isFilmSlug } from '@mention/shared-types';
import type { PostRecord } from '../../../db/posts/postRecord';
import { filterFederatablePosts } from '../../../services/federation/publicationPolicy';
import { isCatalogPost } from '../../../services/watch/catalogPost';
import {
  buildCatalog,
  type CatalogEntry,
  filmAllowedIn,
  type PostFilmRow,
  synopsisIn,
} from '../../../services/watch/filmCatalog';
import { mapFilmPageOg } from '../../../services/webshell/filmPage';
import { filmContent } from '../../../services/webshell/prerenderPages';
import { CATALOG_FILMS } from '../../../services/watch/catalogFilms';
import { canMonetize, FILM_LICENSES, mayPublishFilm } from '../../../services/watch/filmLicense';
import { srtToVtt } from '../../../services/watch/filmSubtitles';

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
      ageRating: null,
      sensitiveContent: false,
      permissionDocUrl: null,
      permissionScope: [],
      nonMonetizedLock: false,
      allowedCountries: null,
      federate: false,
      catalogStatus: 'published',
      featuredRank: null,
      createdAt: new Date(),
      updatedAt: new Date(),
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
      'US',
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

  it('tells a film’s slug from a post id', () => {
    expect(isFilmSlug('pendatang')).toBe(true);
    expect(isFilmSlug('the-big-film-2')).toBe(true);
    expect(isFilmSlug('64b7f0c2a1d3e4f5a6b7c8d9')).toBe(false);
    expect(isFilmSlug('0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b')).toBe(false);
    expect(isFilmSlug('2023')).toBe(false);
    expect(isFilmSlug('Bad Slug')).toBe(false);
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

describe('a film’s page', () => {
  const detail = {
    id: 'post-pendatang',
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
    url: 'https://mention.org/watch/pendatang',
    video: { url: 'https://cdn.example/film.webm', durationSec: 5902 },
    license: { name: 'CC BY 3.0', url: 'https://creativecommons.org/licenses/by/3.0/' },
    attribution: 'Kuman Pictures',
    sourceUrl: 'https://commons.wikimedia.org/wiki/File:PENDATANG_(2023)_full_movie.webm',
    subtitles: [],
  };

  it('is indexed with its Movie and VideoObject where it may be shown', () => {
    const og = mapFilmPageOg(detail, { allowed: true, uploadDate: '2026-12-13T00:00:00.000Z' });
    expect(og.robots).toBe('index,follow');
    expect(og.omitCanonical).toBeUndefined();
    expect(og.url).toBe('https://mention.org/watch/pendatang');
    const graph = (og.jsonLd?.['@graph'] ?? []) as Record<string, unknown>[];
    const movie = graph.find((node) => node['@type'] === 'Movie');
    const video = graph.find((node) => node['@type'] === 'VideoObject');
    expect(movie?.director).toEqual({ '@type': 'Person', name: 'Ken Kin' });
    expect(movie?.duration).toBe('PT1H38M22S');
    expect(video?.contentUrl).toBe('https://cdn.example/film.webm');
    expect(video?.license).toBe('https://creativecommons.org/licenses/by/3.0/');
  });

  it('is noindex, with no canonical and no file, where it may not', () => {
    const og = mapFilmPageOg(detail, { allowed: false });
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

describe('a film page in the server-rendered HTML', () => {
  it('names who holds its rights and links its license, with the rest in a collapsed About', () => {
    const html = filmContent({
      title: 'Pendatang',
      year: 2023,
      runtimeMinutes: 98,
      synopsis: 'A family.',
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
    expect(html).toContain('<details><summary>About</summary>');
    expect(html).toContain('TimedText:x.en.srt');
  });
});
