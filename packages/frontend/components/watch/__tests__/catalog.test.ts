import { title } from '../__fixtures__/title';
import type { FilmCatalogResponse } from '@mention/shared-types/film';
import { WATCH_TABS } from '@mention/shared-types/film';
import type { TFunction } from 'i18next';
import {
  filmArtwork,
  filmDetailsLine,
  relatedFilms,
  sectionFilms,
  shelfFilms,
  spotlightImage,
  watchSpotlights,
  watchVideoColumns,
} from '../catalog';
import {
  filmTarget,
  watchAddress,
  watchNumber,
  watchRoute,
  watchShell,
  watchTabPath,
  watchTarget,
} from '../watchRoutes';
import { rememberWatchFilms, watchPlayerHasRail } from '../watchFilmIds';

it('lets Watch fill the window without changing the Clips, Deck or feed geometry', () => {
  for (const path of ['/watch', '/watch/films', '/watch/videos', '/watch/a-film']) {
    expect(watchShell(watchRoute(path), false, false)).toEqual({
      contentMaxWidth: 'none',
      navigationAlign: 'edge',
    });
    expect(watchShell(watchRoute(path), false, true)).toBeUndefined();
  }
  expect(watchShell(watchRoute('/watch/abcdef/0'), true, false)).toEqual({
    contentMaxWidth: 'none',
    navigationAlign: 'edge',
    navFrom: 'md',
    navExpandedFrom: 1238,
  });
  expect(watchShell(watchRoute('/watch/clips'), false, false)).toBeUndefined();
  expect(watchShell(watchRoute('/clips'), false, false)).toBeUndefined();
  expect(watchShell(watchRoute('/'), false, false)).toBeUndefined();
});

it('fits public Oxy hero art to display density without rewriting signed or third-party links', () => {
  const url = 'https://cloud.oxy.so/01a26f7f-cab7-78da-aa0a-b6f22fa13258';
  const art = { url, thumbUrl: `${url}?variant=w640`, width: 4096 };
  expect(spotlightImage(art, 390, 3)).toBe(`${url}?variant=w1280`);
  expect(spotlightImage(art, 1172, 1)).toBe(`${url}?variant=w1280`);
  expect(spotlightImage(art, 1172, 2)).toBe(`${url}?variant=w2048`);
  expect(spotlightImage({ ...art, width: 1280 }, 390, 3)).toBe(url);
  expect(spotlightImage({ ...art, thumbUrl: undefined }, 390, 3)).toBe(url);
  for (const original of [`${url}?key=session`, 'https://example.test/hero.jpg']) {
    expect(
      spotlightImage({ ...art, url: original, thumbUrl: `${original}?variant=w640` }, 390, 3),
    ).toBe(original);
  }
});

it('reserves the detail rail only for video posts and drops it for known film UUIDs', () => {
  const id = '01a26ed0-7a94-7156-87de-bf5746534894';
  expect(watchPlayerHasRail('/watch/64b7f0c2a1d3e4f5a6b7c8d9/1')).toBe(true);
  expect(watchPlayerHasRail(watchAddress(id))).toBe(true);
  for (const path of [
    '/watch',
    '/watch/videos',
    '/watch/clips',
    '/watch/legacy-slug',
    '/watchlist/1',
  ]) {
    expect(watchPlayerHasRail(path)).toBe(false);
  }
  rememberWatchFilms([id]);
  expect(watchPlayerHasRail(watchAddress(id))).toBe(false);
  expect(watchPlayerHasRail(watchAddress(id, 1))).toBe(false);
  expect(watchPlayerHasRail('/watch/01a275e5-72ba-7aa5-b1ef-73a2da146de7')).toBe(true);
});

const first = title('featured');
const movie = title('movie');
const documentary = title('doc', { genres: ['documentary'] });
const restricted = title('restricted', { sensitiveContent: true });
const original = title('whole', { noDerivatives: true, poster: { url: 'protected.jpg' } });
const catalog: FilmCatalogResponse = {
  featured: first,
  sections: [
    { category: 'films', films: [first, restricted, original, movie] },
    { category: 'documentaries', films: [documentary] },
    { category: 'kids', films: [movie] },
  ],
  rows: [
    {
      id: 'kind:movie',
      rowKind: 'kind',
      key: 'movie',
      films: [
        first,
        restricted,
        original,
        movie,
        documentary,
        title('extra'),
        title('final'),
        title('overflow'),
      ],
    },
  ],
};

it('matches the six addressable tabs, aliases, details and nondefault media paths', () => {
  expect(WATCH_TABS.map(watchTabPath)).toEqual([
    '/watch',
    '/watch/films',
    '/watch/documentaries',
    '/watch/series',
    '/watch/videos',
    '/watch/clips',
  ]);
  for (const path of ['/watch', '/watch/videos', '/watch/peliculas', '/watch/documentales/'])
    expect(watchRoute(path)).toBe('catalog');
  expect(watchRoute('/watch/clips')).toBe('clips');
  expect(watchRoute('/watch/film-name')).toBe('detail');
  expect(watchRoute('/watch/123/2')).toBe('detail');
  expect(watchRoute('/clips')).toBeUndefined();
  expect(watchAddress('post/id', 0)).toBe('/watch/post%2Fid/0');
  expect(watchAddress('post')).toBe('/watch/post');
  expect(watchTarget('post', 2, 90)).toEqual({
    pathname: '/watch/[id]/[mediaIndex]',
    params: { id: 'post', mediaIndex: '2', t: '90' },
  });
  expect(filmTarget('post', undefined, true).params).toEqual({ id: 'post', mode: 'details' });
  expect(filmTarget('post', 0, true).params).toEqual({ id: 'post', t: '0' });
  for (const value of [undefined, '', '-5', '2.5', 'e', '1e5', '9007199254740993'])
    expect(watchNumber(value)).toBeUndefined();
  expect(watchNumber('003')).toBe(3);
});

it('selects at most five distinct authorized titles and keeps section pages scoped', () => {
  expect(watchSpotlights(catalog, 'all').map((f) => f.id)).toEqual([
    'featured',
    'movie',
    'doc',
    'extra',
    'final',
  ]);
  expect(watchSpotlights(catalog, 'films')).toEqual([first, movie]);
  expect(watchSpotlights(catalog, 'documentaries')).toEqual([documentary]);
  expect(watchSpotlights(catalog, 'videos')).toEqual([]);
  expect(sectionFilms(catalog, 'series')).toEqual([]);
  expect(shelfFilms([first, movie], first.id)).toEqual([movie, first]);
  expect(shelfFilms([first], first.id)).toEqual([first]);
});

it('never shows restricted artwork or promotes small stills to the hero', () => {
  expect(filmArtwork(restricted, 'landscape')).toBeUndefined();
  expect(filmArtwork(original, 'landscape')).toBe(original.backdrop);
  expect(filmArtwork({ ...original, backdrop: undefined }, 'portrait')).toBe(original.poster);
  expect(filmArtwork({ ...movie, cardLandscape: original.poster }, 'portrait')).toBe(
    original.poster,
  );
  expect(filmArtwork(original, 'hero')).toBeUndefined();
  expect(
    filmArtwork(title('tiny', { backdrop: { url: 'small', width: 1279 } }), 'hero'),
  ).toBeUndefined();
  const variant = title('wide', {
    backdrops: [
      { key: 'sm', image: { url: 'sm', width: 1024 } },
      { key: 'lg', image: { url: 'lg', width: 1920 } },
    ],
  });
  expect(filmArtwork(variant, 'hero', 'reader')?.url).toBe('lg');
  expect(filmArtwork(variant, 'portrait', 'reader')).toEqual(variant.backdrop);
});

it('orders related titles by shared genres, without duplicate rows or the current film', () => {
  const both = title('both', { genres: ['animation', 'drama'] });
  const unrelated = title('other', { genres: ['comedy'] });
  const page = { rows: [{ ...catalog.rows[0], films: [movie, unrelated, first, both, movie] }] };
  expect(relatedFilms(page, { ...first, genres: ['animation', 'drama'] })).toEqual([both, movie]);
});

it('formats film facts and responds to panel width independently of viewport size', () => {
  const translate = ((key: string, args: { count?: number }) =>
    args.count ? `${args.count}${key.endsWith('hours') ? 'h' : 'm'}` : 'Animation') as TFunction;
  expect(filmDetailsLine({ ...first, ageRating: '0' }, translate)).toBe('2026 · 1h 2m · Animation');
  expect(filmDetailsLine({ ...first, ageRating: '13', runtimeMinutes: 60 }, translate)).toBe(
    '2026 · 1h · 13+ · Animation',
  );
  expect([390, 619, 620, 887, 888, 1239, 1240].map(watchVideoColumns)).toEqual([
    1, 1, 2, 2, 3, 3, 4,
  ]);
});
