/**
 * A catalog film's page as the web shows it outside the app (`/watch/<slug>`, docs/film-catalog.md).
 *
 * PURE, like `videoPage.ts`: the route reads the film and the reader's country; this maps them.
 *
 * The film has ONE official page, `/watch/<slug>`, its canonical. Where its rights allow it to
 * be shown (the reader's country, `filmAllowedIn`) the page is indexed, with the film as a
 * `Movie` and its feature as a `VideoObject` (JSON-LD); where they do not, the page is
 * `noindex` and names no canonical and no file, as every page that may not be indexed.
 */

import type { CatalogFilmDetail } from '@mention/shared-types';
import { config } from '../../config';
import { isoDuration } from './videoPage';
import { cutAtWord, type OgData } from './webShellRenderer';

const DESCRIPTION_LENGTH = 200;

const brand = (): string => config.deployment?.branding.name ?? 'Mention';

/** The page's title: the film, its year, and where it is watched. */
function pageTitle(film: Pick<CatalogFilmDetail, 'title' | 'year'>): string {
  return `${film.title} (${film.year}) — Watch on ${brand()}`;
}

/**
 * The head of a film's page.
 *
 * `allowed`: whether the reader's country may show the film. Not allowed, the page is
 * `noindex,follow` and states only the film's title.
 */
export function mapFilmPageOg(
  film: CatalogFilmDetail,
  options: { allowed: boolean; uploadDate?: string },
): OgData {
  if (!options.allowed) {
    return {
      title: pageTitle(film),
      description: `${film.title} is not available in your country.`,
      url: film.url,
      type: 'website',
      robots: 'noindex,follow',
      omitCanonical: true,
    };
  }
  const description = cutAtWord(film.synopsis, DESCRIPTION_LENGTH);
  const durationSec = film.video.durationSec ?? film.runtimeMinutes * 60;
  const duration = isoDuration(durationSec);
  const image = film.backdrop?.url ?? film.poster?.url ?? film.video.posterUrl;
  const thumbnails = [film.backdrop?.url, film.poster?.url, film.video.posterUrl].filter(
    (url): url is string => Boolean(url),
  );
  const director = { '@type': 'Person', name: film.director };
  const video = {
    '@type': 'VideoObject',
    '@id': `${film.url}#video`,
    name: film.title,
    description: film.synopsis,
    ...(thumbnails.length ? { thumbnailUrl: thumbnails } : {}),
    uploadDate: options.uploadDate ?? `${film.year}-01-01`,
    duration,
    contentUrl: film.video.url,
    url: film.url,
    license: film.license.url,
    creditText: film.attribution,
  };
  return {
    title: pageTitle(film),
    description,
    ...(image ? { image } : {}),
    url: film.url,
    type: 'video.movie',
    robots: 'index,follow',
    video: {
      url: film.video.url,
      ...(film.video.mime ? { type: film.video.mime } : {}),
      ...(film.video.width && film.video.height
        ? { width: film.video.width, height: film.video.height }
        : {}),
    },
    jsonLd: {
      '@context': 'https://schema.org',
      '@graph': [
        {
          '@type': 'Movie',
          '@id': `${film.url}#movie`,
          name: film.title,
          description: film.synopsis,
          url: film.url,
          dateCreated: String(film.year),
          datePublished: String(film.year),
          duration,
          director,
          ...(film.genres.length ? { genre: film.genres } : {}),
          ...(film.poster?.url ? { image: film.poster.url } : image ? { image } : {}),
          license: film.license.url,
          creditText: film.attribution,
          video: { '@id': `${film.url}#video` },
        },
        video,
      ],
    },
  };
}
