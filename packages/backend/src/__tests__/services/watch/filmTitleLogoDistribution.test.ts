import { describe, expect, it } from 'bun:test';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PostType, PostVisibility } from '@mention/shared-types';
import type { PostRecord } from '../../../db/posts/postRecord';
import { filterFederatablePosts } from '../../../services/federation/publicationPolicy';
import { CATALOG_FILMS, type CatalogFilmDefinition } from '../../../services/watch/catalogFilms';
import { artFields } from '../../../scripts/lib/catalogFilmChanges';
import { filmFileIds } from '../../../scripts/lib/filmFileCountries';
import { isCountryLimited } from '../../../services/watch/filmAvailability';
import {
  buildCatalog,
  type CatalogEntry,
  type PostFilmRow,
  toCatalogFilmDetail,
} from '../../../services/watch/filmCatalog';
import {
  FILM_LICENSES,
  deriveFilmPermissions,
  filmMayBeUsed,
} from '../../../services/watch/filmLicense';
import { filmShareImage } from '../../../services/webshell/shareImage';
import { filmContent } from '../../../services/webshell/prerenderPages';
import { mapFilmPageOg } from '../../../services/webshell/filmPage';
import { filmSitemapUrls, sitemapVideosOf } from '../../../services/webshell/seoSitemap';

const LOGOS = join(__dirname, '../../../../assets/film-logos');
const film = (slug: string): CatalogFilmDefinition => {
  const found = CATALOG_FILMS.find((item) => item.slug === slug);
  if (!found) throw new Error(`no film ${slug} in the catalog`);
  return found;
};
const sha256 = (file: string) =>
  createHash('sha256')
    .update(readFileSync(join(LOGOS, file)))
    .digest('hex');

describe('the title logos of the three films cleared by Legal', () => {
  it('gives City Lights and Monkey Business an adapted logo, cut from their own title cards, shown where they are', () => {
    for (const [slug, asset, alt] of [
      ['city-lights-1931', 'city-lights-1931.png', 'City Lights'],
      ['monkey-business-1931', 'monkey-business-1931.png', 'Monkey Business'],
    ] as const) {
      const definition = film(slug);
      expect(definition.titleLogos, slug).toEqual([
        expect.objectContaining({ asset, alt, source: 'adapted', original: true, language: 'en' }),
      ]);
      // US only, so its file is limited to the US by the seed like the rest of the film's files.
      expect(definition.allowedCountries, slug).toEqual(['US']);
      expect(isCountryLimited(definition.allowedCountries), slug).toBe(true);
      // Public domain in the US: an adapted logo is allowed, and the film is never monetized.
      expect(definition.licenseId, slug).toBe('PDM');
      expect(FILM_LICENSES.PDM.allowsDerivatives).toBe(true);
      expect(definition.nonMonetizedLock, slug).toBe(true);
    }
    // The pale lettering does not read on the light page; the grey dots do.
    expect(film('monkey-business-1931').logoInk).toBe('light');
    expect(film('city-lights-1931').logoInk).toBeUndefined();
  });

  it("gives La Educación Prohibida the producers' own logo, unmodified, under the license and the credit line of its page", () => {
    const definition = film('la-educacion-prohibida');
    expect(definition.titleLogos).toEqual([
      expect.objectContaining({
        asset: 'la-educacion-prohibida.png',
        alt: 'La Educación Prohibida',
        source: 'official',
        original: true,
      }),
    ]);
    expect(definition.logoInk).toBe('light');
    expect(definition.licenseId).toBe('CC-BY-NC-SA-3.0');
    // The credit line Legal approved stays as it was: author and license, and the logo rides on it.
    expect(definition.attribution).toBe('La Educación Prohibida, German Doin, CC BY-NC-SA 3.0');
    expect(definition.rights.notes).toContain('title logo');
    expect(definition.rights.notes).not.toContain('no title logo');
    // No ad, no payment, no Boost: a noncommercial license, locked, and nothing in the logo changes it.
    expect(definition.nonMonetizedLock).toBe(true);
    const license = FILM_LICENSES['CC-BY-NC-SA-3.0'];
    const rights = {
      allowsCommercial: license.allowsCommercial,
      permissionDocUrl: null,
      permissionScope: [],
      nonMonetizedLock: true,
    };
    for (const use of ['ads', 'paywall', 'promotion'] as const) {
      expect(filmMayBeUsed(rights, use), use).toBe(false);
    }
    expect(
      deriveFilmPermissions({
        ...rights,
        licenseId: definition.licenseId,
        licenseUrl: license.url,
        allowsDerivatives: license.allowsDerivatives,
        shareAlike: license.shareAlike,
        requiresAttribution: license.requiresAttribution,
      }),
    ).toMatchObject({
      allowsAds: false,
      allowsPaywall: false,
      allowsPromotion: false,
      requiresShareAlike: true,
      requiresAttribution: true,
    });
  });

  it('ships each as a transparent PNG, and no two logos of the catalog share their bytes', () => {
    for (const asset of [
      'city-lights-1931.png',
      'monkey-business-1931.png',
      'la-educacion-prohibida.png',
    ]) {
      const png = readFileSync(join(LOGOS, asset));
      expect(png.subarray(1, 4).toString('latin1'), asset).toBe('PNG');
      expect(png[25], asset).toBe(6);
    }
    // Oxy stores objects by their bytes and a limit on one file limits every file with the same bytes (intersected):
    // a limited film's logo must never be the bytes of another film's, or the two would limit one another.
    const owners = new Map<string, string>();
    for (const item of CATALOG_FILMS) {
      for (const logo of item.titleLogos ?? []) {
        if (!('asset' in logo)) continue;
        const digest = sha256(logo.asset);
        expect(
          owners.get(digest),
          `${item.slug}: ${logo.asset} repeats ${owners.get(digest)}`,
        ).toBeUndefined();
        owners.set(digest, `${item.slug}: ${logo.asset}`);
      }
    }
  });

  it('counts the title logos among the files the seed limits to a film’s countries, even if its post lists none', () => {
    const block = {
      titleLogoFileId: 'logo',
      titleLogos: [
        {
          language: 'en',
          fileId: 'logo',
          title: 'City Lights',
          alt: 'City Lights',
          source: 'adapted' as const,
        },
        {
          language: 'es',
          fileId: 'logo-es',
          title: 'Luces',
          alt: 'Luces',
          source: 'adapted' as const,
        },
      ],
    };
    expect(filmFileIds(block, [])).toEqual(['logo', 'logo-es']);
  });
});

describe('a country-limited film’s title logo', () => {
  const LOGO = 'city-lights-logo-file';
  const BACKDROP = 'city-lights-backdrop-file';
  const WORLD_LOGO = 'worldwide-logo-file';
  const logoUrl = (detail: { titleLogo?: { url: string } }) => detail.titleLogo?.url ?? '';

  function entry(
    slug: string,
    allowedCountries: string[] | null,
    logo = LOGO,
    backdrop = BACKDROP,
  ): CatalogEntry {
    return {
      film: {
        postId: `post-${slug}`,
        slug,
        kind: 'movie',
        title: slug,
        synopsis: [{ language: 'en', text: `${slug} in English` }],
        year: 1931,
        runtimeMinutes: 83,
        director: 'Someone',
        genres: ['comedy'],
        videoFileId: 'video',
        posterFileId: null,
        backdropFileId: backdrop,
        trailerFileId: null,
        titleLogoFileId: logo,
        titleLogos: [{ language: 'en', fileId: logo, title: slug, alt: slug, source: 'adapted' }],
        licenseId: 'PDM',
        licenseName: 'Public Domain Mark 1.0',
        licenseUrl: 'https://creativecommons.org/publicdomain/mark/1.0/',
        attribution: 'Credit',
        rightsSourceUrl: 'https://example.org/film',
        rightsLicensor: 'Public domain (United States)',
        rightsLicense: 'Public Domain Mark 1.0',
        allowedCountries,
        featuredRank: null,
        catalogStatus: 'published',
        allowsDerivatives: true,
        updatedAt: new Date('2027-01-01T00:00:00.000Z'),
        subtitles: null,
        audioTracks: null,
        spokenAudioLanguages: ['zxx'],
      } as unknown as PostFilmRow,
      post: {
        id: `post-${slug}`,
        content: {
          media: [
            { id: 'video', type: 'video', hlsReadyAt: '2027-01-01T12:00:00.000Z', durationSec: 60 },
            { id: backdrop, type: 'image', width: 1920, height: 1080 },
            { id: logo, type: 'image', width: 389, height: 299 },
          ],
        },
        createdAt: new Date('2027-01-01T00:00:00.000Z'),
      } as unknown as PostRecord,
      series: null,
    };
  }

  const limited = entry('us-only', ['US']);
  const worldwide = entry('worldwide', null, WORLD_LOGO, 'worldwide-backdrop-file');
  const detail = toCatalogFilmDetail(limited, 'en');

  it('is named to a reader inside the countries, and to no other reader of the catalog', () => {
    expect(detail?.titleLogo?.url).toContain(LOGO);
    const catalog = (country: string | null) =>
      JSON.stringify(buildCatalog([limited, worldwide], { country }));
    expect(catalog('US')).toContain(LOGO);
    // Another country, Cloudflare's unknown (XX) and Tor (T1) are no country, and no header at all.
    for (const country of ['ES', 'RO', 'XX', 'T1', null]) {
      const text = catalog(country);
      expect(text, String(country)).not.toContain(LOGO);
      expect(text, String(country)).not.toContain(BACKDROP);
      expect(text, String(country)).not.toContain('us-only');
      expect(text, String(country)).toContain('worldwide');
    }
  });

  it('is left out of the page’s head for a reader outside, and never named by an indexed page, a sitemap or a share card’s address', () => {
    if (!detail) throw new Error('the film has no detail');
    const hidden = JSON.stringify(
      mapFilmPageOg(detail, { allowed: false, artworkMayBeAltered: true }),
    );
    expect(hidden).not.toContain(LOGO);
    expect(hidden).not.toContain(BACKDROP);
    expect(hidden).not.toContain('share.jpg');
    expect(hidden).toContain('noindex,follow');
    // Where the film is shown the logo feeds the drawn share image only (by Mention's own address), never a page field.
    const shown = JSON.stringify(
      mapFilmPageOg(detail, { allowed: true, artworkMayBeAltered: true }),
    );
    expect(shown).not.toContain(LOGO);
    // Neither sitemap names a logo, of a worldwide film either; a limited film is in neither.
    const worldwideDetail = toCatalogFilmDetail(worldwide, 'en');
    expect(logoUrl(worldwideDetail ?? {})).toContain(WORLD_LOGO);
    const sitemaps = JSON.stringify([
      filmSitemapUrls([limited, worldwide]),
      sitemapVideosOf([limited, worldwide]),
    ]);
    expect(sitemaps).not.toContain(LOGO);
    expect(sitemaps).not.toContain(WORLD_LOGO);
    expect(sitemaps).not.toContain('us-only');
    expect(sitemaps).toContain('post-worldwide');
  });

  it('is drawn into the share image only from what the route checks against the reader’s country first', () => {
    if (!detail) throw new Error('the film has no detail');
    expect(filmShareImage(detail, true)).toMatchObject({
      kind: 'drawn',
      source: { logoUrl: expect.stringContaining(LOGO) },
    });
    // A film that may not be altered shares its original artwork, never the logo.
    expect(JSON.stringify(filmShareImage(detail, false))).not.toContain(LOGO);
  });

  it('is never federated: a catalog post is not published to the fediverse, whatever its visibility', async () => {
    const post = {
      id: 'post-us-only',
      type: PostType.FILM,
      visibility: PostVisibility.CATALOG,
    } as PostRecord;
    expect(await filterFederatablePosts([post])).toEqual([]);
    expect(
      await filterFederatablePosts([{ ...post, visibility: PostVisibility.PUBLIC } as PostRecord]),
    ).toEqual([]);
  });
});

describe('the credit and license of every Creative Commons film', () => {
  const words = (value: string) => value.toLowerCase().replace(/\s+/g, ' ').trim();
  const creditable = CATALOG_FILMS.filter(
    (item) => FILM_LICENSES[item.licenseId].requiresAttribution,
  );

  it('names the film’s author or rights holder and its license in the credit each one is shown with', () => {
    expect(creditable.length).toBeGreaterThan(60);
    for (const item of creditable) {
      const license = FILM_LICENSES[item.licenseId];
      const credit = words(item.attribution);
      expect(credit, `${item.slug}: no credit`).not.toBe('');
      expect(credit, `${item.slug}: the credit does not name its license`).toContain(
        words(license.name),
      );
      // The author or the holder, by any one of the people or bodies named (`A & B`, `A / B`, `A, B`).
      const people = [item.rights.licensor, item.director].flatMap((names) =>
        names.split(/\s*(?:[/&,]|\band\b|\be\b|\by\b)\s*/i).map(words),
      );
      expect(
        people.some((name) => name.length > 2 && credit.includes(name)),
        `${item.slug}: the credit names neither its author nor its holder`,
      ).toBe(true);
      expect(license.url, item.slug).toMatch(/^https:\/\/creativecommons\.org\//);
    }
  });

  it('shows the holder, the full credit and the license link on the page a crawler or a reader without JavaScript gets', () => {
    for (const item of creditable) {
      const license = FILM_LICENSES[item.licenseId];
      const html = filmContent({
        title: item.title,
        year: item.year,
        runtimeMinutes: item.runtimeMinutes,
        synopsis: 'Synopsis.',
        rightsHolder: item.rights.licensor,
        attribution: item.attribution,
        license: { name: license.name, url: license.url },
        sourceUrl: item.rights.sourceUrl,
        director: item.director,
        genres: item.genres,
        subtitles: [],
      });
      // `&amp;` last: decoding it first would let `&amp;lt;` be decoded a second time, into `<`.
      const unescaped = html
        .replace(/&#39;|&#x27;/g, "'")
        .replace(/&quot;/g, '"')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&amp;/g, '&');
      expect(unescaped, `${item.slug}: holder`).toContain(item.rights.licensor);
      expect(unescaped, `${item.slug}: credit`).toContain(item.attribution);
      expect(html, `${item.slug}: license link`).toContain(
        `<a href="${license.url}" rel="license">${license.name}</a>`,
      );
    }
  });
});

describe("a title logo's own credit on the film's page", () => {
  const definition = film('la-educacion-prohibida');
  const credit = {
    credit: 'La Educación Prohibida, German Doin',
    license: {
      name: 'CC BY-NC-SA 3.0',
      url: 'https://creativecommons.org/licenses/by-nc-sa/3.0/',
    },
  };

  /** The film as the catalog stores it, its logo carrying what the seed wrote (`artFields`). */
  function entry(withCredit: boolean): CatalogEntry {
    const written = artFields({
      ...definition,
      titleLogos: definition.titleLogos?.map((logo) => ({
        ...logo,
        ...(withCredit ? {} : { credit: undefined }),
      })),
    });
    const logos = (written.titleLogos ?? []).map((logo) => ({ ...logo, fileId: 'logo-file' }));
    return {
      film: {
        postId: 'post-la-educacion-prohibida',
        slug: definition.slug,
        kind: 'movie',
        title: definition.title,
        synopsis: [{ language: 'en', text: 'A documentary.' }],
        year: definition.year,
        runtimeMinutes: definition.runtimeMinutes,
        director: definition.director,
        genres: definition.genres,
        videoFileId: 'video',
        posterFileId: null,
        backdropFileId: null,
        trailerFileId: null,
        titleLogoFileId: 'logo-file',
        titleLogos: logos,
        licenseId: definition.licenseId,
        licenseName: credit.license.name,
        licenseUrl: credit.license.url,
        attribution: definition.attribution,
        rightsSourceUrl: definition.rights.sourceUrl,
        rightsLicensor: definition.rights.licensor,
        rightsLicense: credit.license.name,
        allowedCountries: null,
        featuredRank: null,
        catalogStatus: 'published',
        allowsDerivatives: true,
        updatedAt: new Date('2027-01-01T00:00:00.000Z'),
        subtitles: null,
        audioTracks: null,
        spokenAudioLanguages: ['es'],
      } as unknown as PostFilmRow,
      post: {
        id: 'post-la-educacion-prohibida',
        content: {
          media: [
            { id: 'video', type: 'video', hlsReadyAt: '2027-01-01T12:00:00.000Z', durationSec: 60 },
            { id: 'logo-file', type: 'image', width: 362, height: 109 },
          ],
        },
        createdAt: new Date('2027-01-01T00:00:00.000Z'),
      } as unknown as PostRecord,
      series: null,
    };
  }

  it('is written with the logo by the seed’s art group, and nowhere else', () => {
    expect(artFields(definition).titleLogos).toEqual([
      expect.objectContaining({ source: 'official', credit }),
    ]);
    // A film whose logo names no credit writes none: a key of `undefined` is left out.
    expect(artFields(film('city-lights-1931')).titleLogos?.[0]).not.toHaveProperty('credit');
  });

  it('reaches the film’s page next to its credit line, which it leaves as Legal approved it', () => {
    const detail = toCatalogFilmDetail(entry(true), 'en');
    expect(detail?.titleLogoCredit).toEqual(credit);
    expect(detail?.attribution).toBe('La Educación Prohibida, German Doin, CC BY-NC-SA 3.0');
    expect(detail?.rightsHolder).toBe('La Educación Prohibida');
    expect(detail?.license).toEqual(credit.license);
    // A film whose logo carries no credit of its own states none.
    expect(toCatalogFilmDetail(entry(false), 'en')?.titleLogoCredit).toBeUndefined();
  });

  it('is on the server-rendered page as a visible line naming the author and linking the license', () => {
    const detail = toCatalogFilmDetail(entry(true), 'en');
    if (!detail) throw new Error('the film has no detail');
    const html = filmContent({ ...detail, subtitles: [] });
    const license =
      '<a href="https://creativecommons.org/licenses/by-nc-sa/3.0/" rel="license">CC BY-NC-SA 3.0</a>';
    // The film's own credit line, as it was.
    expect(html).toContain(`<p class="mp-lead">La Educación Prohibida · ${license}</p>`);
    expect(html).toContain(
      '<dt>Credit</dt><dd>La Educación Prohibida, German Doin, CC BY-NC-SA 3.0</dd>',
    );
    // And the logo's, visible (outside the collapsed About), right under it.
    const line = `<p class="mp-meta">Title logo: La Educación Prohibida, German Doin · ${license}</p>`;
    expect(html).toContain(line);
    expect(html.indexOf(line)).toBeLessThan(html.indexOf('<details>'));
    expect(html.indexOf(line)).toBeGreaterThan(html.indexOf('mp-lead'));
    // No credit of its own: no such line.
    const plain = toCatalogFilmDetail(entry(false), 'en');
    expect(filmContent({ ...(plain as NonNullable<typeof plain>), subtitles: [] })).not.toContain(
      'Title logo:',
    );
  });
});
