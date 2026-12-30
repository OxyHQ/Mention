/**
 * A catalog film's page as the web shows it outside the app (`/watch/<id>`, docs/film-catalog.md).
 *
 * PURE, like `videoPage.ts`: the route reads the film and the reader's country; this maps them.
 *
 * The film has ONE official page, `/watch/<id>` (its id never changes; the address under its slug is a
 * permanent redirect to it), its canonical. Where its rights allow it to
 * be shown (the reader's country, `filmAllowedIn`) the page is indexed, with the film as a
 * `Movie` and its feature as a `VideoObject` (JSON-LD); where they do not, the page is
 * `noindex` and names no canonical and no file, as every page that may not be indexed.
 */

import type { CatalogFilmDetail, PostEngagementSummary } from '@mention/shared-types';
import { config } from '../../config';
import {
  filmOriginalArtwork,
  filmShareArtwork,
  originalArtworkOg,
  shareImageOg,
} from './shareImage';
import { isoDuration } from './videoPage';
import { cutAtWord, interactionCounter, type OgData } from './webShellRenderer';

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
 * `noindex,follow` and states only the film's title. `engagement`: its post's counts, stated as
 * the `Movie`'s `interactionStatistic`. `artworkMayBeAltered` (`filmArtworkMayBeAltered`): false
 * for a film whose license allows no derivatives, whose page then names its original artwork
 * as published (`filmOriginalArtwork`: the file at its own size, `originalArtworkType` its type
 * when known) wherever it names an image, never a drawn share image, a crop or a rendition.
 */
export function mapFilmPageOg(
  film: CatalogFilmDetail,
  options: {
    allowed: boolean;
    uploadDate?: string;
    engagement?: PostEngagementSummary;
    artworkMayBeAltered: boolean;
    originalArtworkType?: string;
  },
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
  const original = options.artworkMayBeAltered ? undefined : filmOriginalArtwork(film);
  // A film that may not be altered names only its original artwork: not its poster (a crop of a
  // frame) nor its video's poster (a rendition).
  const image = options.artworkMayBeAltered
    ? (film.backdrop?.url ?? film.poster?.url ?? film.video.posterUrl)
    : original?.url;
  const thumbnails = (
    options.artworkMayBeAltered
      ? [film.backdrop?.url, film.poster?.url, film.video.posterUrl]
      : [original?.url]
  ).filter((url): url is string => Boolean(url));
  const movieImage = options.artworkMayBeAltered ? (film.poster?.url ?? image) : image;
  const director = { '@type': 'Person', name: film.director };
  // The film's post's counts, as a post page states them; a count its owner hides stays unsaid.
  const interactionStatistic = [
    ...interactionCounter('LikeAction', options.engagement?.likes),
    ...interactionCounter('ShareAction', options.engagement?.reposts),
    ...interactionCounter('CommentAction', options.engagement?.replies),
  ];
  // The titles it is released under in other languages, as its localized logos read them.
  const alternateNames = [
    ...new Set((film.titleLogos ?? []).map((logo) => logo.title).filter((t) => t !== film.title)),
  ];
  // The languages it can be heard in, the film's own first: stated only for a film that has chosen between
  // several (a film with one audio track states no language, none is recorded for it).
  const inLanguage = film.audioTracks?.length
    ? film.audioTracks.map((track) => track.language)
    : undefined;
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
    ...(inLanguage ? { inLanguage } : {}),
    license: film.license.url,
    creditText: film.attribution,
  };
  return {
    title: pageTitle(film),
    description,
    // The drawn share image (`/watch/<id>/share.jpg`), or the original artwork of a film whose
    // license allows no derivatives. A title with graphic content never has its artwork in its card
    // (it unfurls with the brand image), as its page shows none before its cover.
    ...(film.sensitiveContent
      ? {}
      : original
        ? originalArtworkOg(original, options.originalArtworkType)
        : options.artworkMayBeAltered && filmShareArtwork(film)
          ? shareImageOg(film.url)
          : image
            ? { image }
            : {}),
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
          ...(alternateNames.length ? { alternateName: alternateNames } : {}),
          description: film.synopsis,
          url: film.url,
          dateCreated: String(film.year),
          datePublished: String(film.year),
          duration,
          director,
          ...(film.genres.length ? { genre: film.genres } : {}),
          ...(inLanguage ? { inLanguage } : {}),
          ...(movieImage ? { image: movieImage } : {}),
          license: film.license.url,
          creditText: film.attribution,
          video: { '@id': `${film.url}#video` },
          ...(interactionStatistic.length ? { interactionStatistic } : {}),
        },
        video,
      ],
    },
  };
}
