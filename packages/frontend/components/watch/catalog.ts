import type {
  CatalogFilm,
  FilmCatalogResponse,
  FilmImage,
  WatchCatalogCategory,
} from '@mention/shared-types/film';
import type { TFunction } from 'i18next';
import { MEDIA_VARIANT_BANNER, MEDIA_VARIANT_FULL } from '@mention/shared-types/post';
import type { BrowseTab } from './watchRoutes';
import { filmLogo, keepOriginal, type FilmSurface } from './filmCover';

export function watchVideoColumns(width: number) {
  return width >= 1240 ? 4 : width >= 888 ? 3 : width >= 620 ? 2 : 1;
}

/** Only use the Oxy rendition contract when the catalogue supplied its public
 * thumbnail too. Signed links and artwork from another origin stay intact. */
export function spotlightImage(image: FilmImage, width: number, density: number) {
  if (
    !/^https:\/\/cloud\.oxy\.so\/[a-zA-Z0-9_-]+$/.test(image.url) ||
    image.thumbUrl !== `${image.url}?variant=w640` ||
    !image.width
  )
    return image.url;
  const small = width * density <= 1280;
  if (image.width <= (small ? 1280 : 2048)) return image.url;
  return `${image.url}?variant=${small ? MEDIA_VARIANT_BANNER : MEDIA_VARIANT_FULL}`;
}

export function sectionFilms(
  catalog: FilmCatalogResponse | undefined,
  category: WatchCatalogCategory,
) {
  return catalog?.sections?.find((section) => section.category === category)?.films ?? [];
}

export function shelfFilms(films: CatalogFilm[], featured?: string) {
  return films.length > 1 && films[0].id === featured ? [...films.slice(1), films[0]] : films;
}

export function relatedFilms(catalog: FilmCatalogResponse | undefined, film: CatalogFilm) {
  const seen = new Set([film.id]);
  const candidates = catalog?.rows.flatMap((row) => row.films) ?? [];
  return candidates
    .flatMap((other) => {
      if (seen.has(other.id)) return [];
      seen.add(other.id);
      const matches = other.genres.filter((genre) => film.genres.includes(genre)).length;
      return matches ? [{ film: other, matches }] : [];
    })
    .sort((a, b) => b.matches - a.matches)
    .map((item) => item.film);
}

/** The server selects titles for this reader. Never enlarge a thumbnail into hero art or alter protected covers. */
export function filmArtwork(
  film: CatalogFilm,
  surface: FilmSurface,
  seed = '',
): FilmImage | undefined {
  if (film.sensitiveContent) return;
  if (keepOriginal(film)) return surface === 'hero' ? undefined : (film.backdrop ?? film.poster);
  if (surface === 'portrait')
    return film.cardPortrait ?? film.poster ?? film.cardLandscape ?? film.backdrop;
  const minWidth = surface === 'hero' ? 1280 : 600;
  const variants = film.backdrops?.filter(
    ({ image }) => image.url && (image.width ?? 0) >= minWidth,
  );
  if (variants?.length) {
    let hash = 0;
    const key = `${seed}:${film.id}`;
    for (let i = 0; i < key.length; i++) hash = (hash * 31 + key.charCodeAt(i)) % 2147483647;
    return variants[hash % variants.length].image;
  }
  if (surface === 'hero')
    return [film.cardLandscape, film.backdrop].find(
      (image) => image?.url && (image.width ?? 0) >= minWidth,
    );
  return film.cardLandscape ?? film.backdrop ?? film.poster;
}

/** The featured film comes first, then one from each general shelf, then the remaining catalog. */
export function watchSpotlights(catalog: FilmCatalogResponse | undefined, tab: BrowseTab) {
  if (!catalog || tab === 'videos') return [];
  const candidates =
    tab === 'all'
      ? [
          catalog.featured,
          ...(catalog.sections ?? [])
            .filter((section) => section.category !== 'kids')
            .map((section) =>
              section.films.find(
                (film) => film.id !== catalog.featured?.id && filmArtwork(film, 'hero'),
              ),
            ),
          ...catalog.rows.flatMap((row) => row.films),
        ]
      : sectionFilms(catalog, tab);
  const titles: CatalogFilm[] = [];
  for (const film of candidates) {
    if (
      film &&
      filmLogo(film) &&
      filmArtwork(film, 'hero') &&
      !titles.some((title) => title.id === film.id)
    )
      titles.push(film);
    if (titles.length === 5) break;
  }
  return titles;
}

export function filmLength(minutes: number, t: TFunction) {
  const hours = Math.floor(minutes / 60);
  return [
    hours && t('watch.films.hours', { count: hours }),
    (!hours || minutes % 60) && t('watch.films.minutes', { count: minutes % 60 }),
  ]
    .filter(Boolean)
    .join(' ');
}

export function filmDetailsLine(film: CatalogFilm, t: TFunction) {
  const genres = film.genres.map((genre) => {
    const name = genre === 'science-fiction' ? 'scienceFiction' : genre;
    return t(`watch.films.genres.${name}`, { defaultValue: genre });
  });
  return [
    film.year,
    filmLength(film.runtimeMinutes, t),
    film.ageRating && film.ageRating !== '0' && `${film.ageRating}+`,
    genres.join(', '),
  ]
    .filter(Boolean)
    .join(' · ');
}
