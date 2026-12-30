import { describe, expect, it } from 'bun:test';
import express, { type Request } from 'express';
import request from 'supertest';
import { oxyTrustProxy } from '@oxy.so/core/server';
import { bloomEdgeIdentity } from '../../../middleware/bloomEdgeIdentity';
import type { PostRecord } from '../../../db/posts/postRecord';
import { CATALOG_FILMS } from '../../../services/watch/catalogFilms';
import {
  definedCountries,
  filmAllowedIn,
  FilmAvailabilityError,
  isCountryLimited,
  FILES_ARE_COUNTRY_RESTRICTED,
  isFilmCountry,
  normalizeAllowedCountries,
  publishableCountries,
} from '../../../services/watch/filmAvailability';
import {
  buildCatalog,
  catalogReader,
  type CatalogEntry,
  filmShownTo,
  type PostFilmRow,
} from '../../../services/watch/filmCatalog';
import { definedFilmFields } from '../../../scripts/lib/catalogFilmChanges';
import { filmSitemapUrls, sitemapVideosOf } from '../../../services/webshell/seoSitemap';
import { readerCountry } from '../../../utils/readerCountry';

describe('the countries a film is shown in', () => {
  it('shows a film with no list, or an empty one, to every reader, a reader of unknown country included', () => {
    for (const countries of [null, undefined, []]) {
      for (const country of ['US', 'ES', 'KP', null, undefined, '']) {
        expect(filmAllowedIn(countries, country)).toBe(true);
      }
      expect(isCountryLimited(countries)).toBe(false);
    }
  });

  it('shows a film only where its list names the reader, whatever the set', () => {
    const everyone = ['US', 'ES', 'FR', 'DE', 'CA', 'JP', 'AU'];
    const sets: string[][] = [['US'], ['US', 'CA'], ['ES', 'FR', 'DE'], ['JP'], everyone];
    for (const set of sets) {
      expect(isCountryLimited(set)).toBe(true);
      for (const country of everyone) {
        expect(filmAllowedIn(set, country), `${set} in ${country}`).toBe(set.includes(country));
      }
    }
  });

  it('compares codes without case or surrounding space', () => {
    expect(filmAllowedIn(['US'], 'us')).toBe(true);
    expect(filmAllowedIn(['US'], ' Us ')).toBe(true);
    expect(filmAllowedIn(['us'], 'US')).toBe(true);
    expect(filmAllowedIn(['US'], 'USA')).toBe(false);
    expect(filmAllowedIn(['US'], 'U')).toBe(false);
  });

  it('refuses a limited film to a reader whose country is unknown (fails closed)', () => {
    for (const country of [null, undefined, '', '  ']) {
      expect(filmAllowedIn(['US'], country)).toBe(false);
      expect(filmAllowedIn(['US', 'CA', 'MX'], country)).toBe(false);
    }
  });

  it('counts Cloudflare’s unknown (XX) and Tor (T1) as no country at all', () => {
    for (const header of ['XX', 'xx', 'T1', undefined, '', 'USA', '1', ['XX'], [] as string[]]) {
      expect(readerCountry(header)).toBeNull();
      expect(filmAllowedIn(['US'], readerCountry(header))).toBe(false);
    }
    expect(readerCountry('us')).toBe('US');
    expect(filmAllowedIn(['US'], readerCountry('us'))).toBe(true);
  });
});

describe('a title’s country list as it is written', () => {
  it('is upper-cased, de-duplicated and sorted', () => {
    expect(normalizeAllowedCountries(['us'])).toEqual(['US']);
    expect(normalizeAllowedCountries([' us ', 'Ca', 'US'])).toEqual(['CA', 'US']);
    expect(normalizeAllowedCountries(['fr', 'ES', 'de'])).toEqual(['DE', 'ES', 'FR']);
  });

  it('is none for no list and for an empty one: worldwide', () => {
    expect(normalizeAllowedCountries(null)).toBeNull();
    expect(normalizeAllowedCountries(undefined)).toBeNull();
    expect(normalizeAllowedCountries([])).toBeNull();
  });

  it('refuses a code that is not a country, naming it', () => {
    for (const bad of ['UK', 'USA', 'U', '', ' ', 'U S', '12', 'XX', 'T1', 'EU']) {
      expect(() => normalizeAllowedCountries(['US', bad]), bad).toThrow(FilmAvailabilityError);
    }
    expect(() => normalizeAllowedCountries(['US', 'UK'])).toThrow('"UK"');
    expect(() => normalizeAllowedCountries('US' as unknown as string[])).toThrow(
      FilmAvailabilityError,
    );
    expect(() => normalizeAllowedCountries([1 as unknown as string])).toThrow(
      FilmAvailabilityError,
    );
  });

  it('takes every assigned country, and Kosovo as Cloudflare reports it', () => {
    for (const code of ['US', 'GB', 'ES', 'AX', 'ZW', 'XK']) expect(isFilmCountry(code)).toBe(true);
    for (const code of ['UK', 'xk', 'us', 'XX', 'T1', 'AA', 'ZZ']) {
      expect(isFilmCountry(code), code).toBe(false);
    }
  });

  it('names the film whose definition is wrong', () => {
    expect(() => definedCountries({ slug: 'a-film', allowedCountries: ['UK'] })).toThrow('a-film:');
    expect(definedCountries({ slug: 'a-film', allowedCountries: ['us', 'ca'] })).toEqual([
      'CA',
      'US',
    ]);
    expect(definedCountries({ slug: 'a-film' })).toBeNull();
  });

  it('is what a seed run writes for a definition', () => {
    const film = { ...CATALOG_FILMS[0]!, allowedCountries: ['us', 'CA'] };
    expect(definedFilmFields(film, { creating: false }).allowedCountries).toEqual(['CA', 'US']);
    expect(
      definedFilmFields({ ...film, allowedCountries: [] }, { creating: false }).allowedCountries,
    ).toBeNull();
    const { allowedCountries: _omitted, ...without } = film;
    expect(definedFilmFields(without, { creating: true }).allowedCountries).toBeNull();
    expect(() =>
      definedFilmFields({ ...film, allowedCountries: ['UK'] }, { creating: false }),
    ).toThrow(FilmAvailabilityError);
  });

  it('is read only by a run that writes the rights group', () => {
    const film = { ...CATALOG_FILMS[0]!, allowedCountries: ['UK'] };
    const intro = new Set(['intro' as const]);
    // An intro-only run neither validates nor writes the countries, so it cannot be stopped by them.
    expect(definedFilmFields(film, { creating: false, scope: intro })).not.toHaveProperty(
      'allowedCountries',
    );
    expect(() =>
      definedFilmFields(film, { creating: false, scope: new Set(['rights' as const]) }),
    ).toThrow(FilmAvailabilityError);
    expect(() => definedFilmFields(film, { creating: false, scope: null })).toThrow(
      FilmAvailabilityError,
    );
  });

  it('holds for every film of the catalog as it is defined', () => {
    for (const film of CATALOG_FILMS) {
      expect(() => definedCountries(film), film.slug).not.toThrow();
    }
  });
});

describe('a title limited to some countries', () => {
  it('is written, its files being limited at Oxy by the seed', () => {
    expect(FILES_ARE_COUNTRY_RESTRICTED).toBe(true);
    expect(publishableCountries({ slug: 'us-only', allowedCountries: ['us'] })).toEqual(['US']);
    expect(publishableCountries({ slug: 'trio', allowedCountries: ['ES', 'FR', 'DE'] })).toEqual([
      'DE',
      'ES',
      'FR',
    ]);
  });

  it('is refused while its files are not limited, and a worldwide one never is', () => {
    expect(() =>
      publishableCountries({ slug: 'us-only', allowedCountries: ['us'] }, false),
    ).toThrow(/us-only: limited to US, but its files would stay publicly playable/);
    expect(() => publishableCountries({ slug: 'trio', allowedCountries: ['ES'] }, false)).toThrow(
      FilmAvailabilityError,
    );
    for (const countries of [undefined, null, []]) {
      expect(
        publishableCountries({ slug: 'worldwide', allowedCountries: countries }, false),
      ).toBeNull();
    }
    // A code that is not a country is refused whatever the files.
    expect(() => publishableCountries({ slug: 'typo', allowedCountries: ['UK'] }, true)).toThrow(
      'typo:',
    );
  });

  it('holds for every film of the catalog as it is defined', () => {
    for (const film of CATALOG_FILMS) {
      expect(() => publishableCountries(film), film.slug).not.toThrow();
    }
  });
});

describe('a reader whose country header cannot be trusted', () => {
  const KEY = 'k'.repeat(40);
  const ORIGIN = 'o'.repeat(40);
  const LIMITED: Pick<PostFilmRow, 'allowedCountries' | 'ageRating'> = {
    allowedCountries: ['US'],
    ageRating: null,
  };

  /** `createApp`'s head: the edge identity, then what the catalog asks of the request. */
  function app() {
    const server = express();
    server.set('trust proxy', oxyTrustProxy);
    server.use(bloomEdgeIdentity(KEY, 'x-verified-bot', ORIGIN));
    server.get('/shown', (req: Request, res) => {
      res.json({ shown: filmShownTo(LIMITED, catalogReader(req)) });
    });
    return server;
  }

  async function shown(headers: Record<string, string>): Promise<boolean> {
    let call = request(app()).get('/shown');
    for (const [name, value] of Object.entries(headers)) call = call.set(name, value);
    return (await call.expect(200)).body.shown as boolean;
  }

  it('is refused a US-only film when a client names the country itself', async () => {
    expect(await shown({ 'CF-IPCountry': 'US' })).toBe(false);
    expect(await shown({ 'X-Bloom-Client-Country': 'US' })).toBe(false);
    expect(await shown({ 'CF-IPCountry': 'US', 'X-Bloom-Client-Country': 'US' })).toBe(false);
  });

  it('is refused when the proof or the edge key is wrong, or the keys are swapped', async () => {
    expect(await shown({ 'CF-IPCountry': 'US', 'X-Cloudflare-Origin-Key': 'x'.repeat(40) })).toBe(
      false,
    );
    expect(await shown({ 'CF-IPCountry': 'US', 'X-Cloudflare-Origin-Key': KEY })).toBe(false);
    expect(
      await shown({ 'X-Bloom-Client-Country': 'US', 'X-Bloom-Edge-Key': 'x'.repeat(40) }),
    ).toBe(false);
    expect(await shown({ 'X-Bloom-Client-Country': 'US', 'X-Bloom-Edge-Key': ORIGIN })).toBe(false);
  });

  it('is shown a US-only film only through our own edge, in the country the edge states', async () => {
    expect(await shown({ 'CF-IPCountry': 'US', 'X-Cloudflare-Origin-Key': ORIGIN })).toBe(true);
    expect(await shown({ 'CF-IPCountry': 'ES', 'X-Cloudflare-Origin-Key': ORIGIN })).toBe(false);
    expect(await shown({ 'X-Bloom-Edge-Key': KEY, 'X-Bloom-Client-Country': 'US' })).toBe(true);
    expect(await shown({ 'X-Bloom-Edge-Key': KEY, 'X-Bloom-Client-Country': 'ES' })).toBe(false);
    // The Worker's own country is never the reader's.
    expect(await shown({ 'X-Bloom-Edge-Key': KEY, 'CF-IPCountry': 'US' })).toBe(false);
    // The zone's unknown and Tor are no country, proof or not.
    for (const country of ['XX', 'T1']) {
      expect(await shown({ 'CF-IPCountry': country, 'X-Cloudflare-Origin-Key': ORIGIN })).toBe(
        false,
      );
    }
  });
});

describe('what a country-limited film leaves out', () => {
  function entry(slug: string, allowedCountries: string[] | null): CatalogEntry {
    return {
      film: {
        postId: `post-${slug}`,
        slug,
        kind: 'movie',
        title: slug,
        synopsis: [{ language: 'en', text: `${slug} in English` }],
        year: 2023,
        runtimeMinutes: 98,
        director: 'Someone',
        genres: ['drama'],
        videoFileId: 'video',
        posterFileId: null,
        backdropFileId: 'backdrop',
        trailerFileId: null,
        titleLogoFileId: null,
        licenseName: 'CC BY 3.0',
        licenseUrl: 'https://creativecommons.org/licenses/by/3.0/',
        attribution: 'Credit',
        rightsSourceUrl: 'https://example.org/film',
        rightsLicensor: 'Licensor',
        rightsLicense: 'CC BY 3.0',
        allowedCountries,
        featuredRank: null,
        catalogStatus: 'published',
        allowsDerivatives: true,
        updatedAt: new Date('2026-12-01T00:00:00.000Z'),
        subtitles: null,
        audioTracks: null,
        spokenAudioLanguages: ['en'],
      } as unknown as PostFilmRow,
      post: {
        id: `post-${slug}`,
        content: {
          media: [
            { id: 'video', type: 'video', hlsReadyAt: '2026-12-01T12:00:00.000Z', durationSec: 60 },
            { id: 'backdrop', type: 'image', width: 1920, height: 1080 },
          ],
        },
        createdAt: new Date('2026-12-01T00:00:00.000Z'),
      } as unknown as PostRecord,
      series: null,
    };
  }

  const entries = [
    entry('worldwide', null),
    entry('empty-list', []),
    entry('us-only', ['US']),
    entry('north-america', ['US', 'CA']),
  ];

  it('lists in no sitemap a film shown in some countries only, and the others as before', () => {
    const urls = filmSitemapUrls(entries).map(({ loc }) => loc);
    expect(urls).toHaveLength(2);
    expect(urls.join(' ')).toContain('post-worldwide');
    expect(urls.join(' ')).toContain('post-empty-list');
    expect(urls.join(' ')).not.toContain('us-only');
    expect(urls.join(' ')).not.toContain('north-america');

    const videos = sitemapVideosOf(entries);
    expect(videos.map(({ loc }) => loc).join(' ')).toContain('post-worldwide');
    expect(videos.map(({ loc }) => loc).join(' ')).toContain('post-empty-list');
    // Neither its page, its words, its picture nor its stream is named to everyone.
    const text = JSON.stringify(videos);
    expect(text).not.toContain('us-only');
    expect(text).not.toContain('north-america');
    expect(videos).toHaveLength(2);
  });

  it('is in no row, hero or section of a reader outside its countries, nor of one with no known country', () => {
    const names = (country: string | null) => {
      const catalog = buildCatalog(entries, { country });
      return [
        ...(catalog.featured ? [catalog.featured] : []),
        ...catalog.rows.flatMap((row) => row.films),
        ...(catalog.sections ?? []).flatMap((section) => section.films),
      ].map((film) => film.slug);
    };
    for (const country of ['ES', 'XX', null]) {
      const seen = names(country);
      expect(seen, String(country)).toContain('worldwide');
      expect(seen, String(country)).toContain('empty-list');
      expect(seen, String(country)).not.toContain('us-only');
      expect(seen, String(country)).not.toContain('north-america');
    }
    expect(names('US')).toContain('us-only');
    expect(names('CA')).toContain('north-america');
    expect(names('CA')).not.toContain('us-only');
  });
});
