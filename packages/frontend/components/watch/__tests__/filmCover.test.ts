import type { FilmTitleLogo } from '@mention/shared-types/film';
import { title } from '../__fixtures__/title';
import { watchSpotlights } from '../catalog';
import { filmCoverLayout, filmLogo, filmLogoAspect, filmLogoWidth } from '../filmCover';

const wide = { url: 'wide.png', width: 860, height: 146 };
const stacked = { url: 'stacked.png', width: 546, height: 445 };
const logos: FilmTitleLogo[] = [
  { language: 'ca', source: 'official', title: 'DRECERES', alt: 'Dreceres', image: wide },
  { language: 'es', source: 'adapted', title: 'ATAJOS', alt: 'Atajos', image: stacked },
];

it('honors the catalog selection and recovers an eligible localized logo when only the list arrived', () => {
  const film = title('dreceres', { titleLogos: logos, titleLogoAlt: 'Shortcuts' });
  expect(filmLogo(film, 'es')).toEqual({ image: film.titleLogo, alt: 'Shortcuts' });
  const listOnly = { ...film, titleLogo: undefined };
  expect(filmLogo(listOnly, 'es-MX')).toEqual({ image: stacked, alt: 'Atajos' });
  expect(filmLogo(listOnly, 'fr')).toEqual({ image: wide, alt: 'Dreceres' });
  expect(watchSpotlights({ featured: listOnly, rows: [] }, 'all')).toEqual([listOnly]);
  expect(filmLogo(title('invalid', { titleLogo: { url: '' } }))).toBeUndefined();
  expect(filmLogo({ ...listOnly, sensitiveContent: true }, 'es')).toBeUndefined();
  expect(filmLogo({ ...listOnly, noDerivatives: true }, 'es')).toBeUndefined();
});

it('composes a poster and a landscape still independently and only zooms the photograph', () => {
  const film = title('singularity');
  expect(filmCoverLayout(film, false, wide)).toEqual({
    alignment: 'bottom',
    scale: 1.14,
    zoom: 1.16,
  });
  expect(filmCoverLayout(film, true, wide)).toEqual({ alignment: 'top', scale: 1.12, zoom: 1 });
  expect(filmCoverLayout(title('paywall'), false, stacked).alignment).toBe('trailing');
  expect(filmCoverLayout(title('unknown'), false, wide).alignment).toBe('bottom');
  expect(filmCoverLayout(title('unknown'), false, stacked).alignment).toBe('bottomLeading');
});

it('lets each catalog override win independently and bounds invalid scales', () => {
  const film = title('wing-it');
  expect(filmCoverLayout({ ...film, logoScale: 5 }, false, wide)).toEqual({
    alignment: 'leading',
    scale: 1.5,
    zoom: 1.06,
  });
  expect(filmCoverLayout({ ...film, logoPosition: 'center' }, false, wide)).toEqual({
    alignment: 'bottom',
    scale: 0.65,
    zoom: 1.06,
  });
  expect(filmCoverLayout({ ...film, logoPosition: 'left', logoScale: -2 }, true, wide)).toEqual({
    alignment: 'bottomLeading',
    scale: 0.5,
    zoom: 1,
  });
});

it('keeps wide and stacked marks within each surface’s width and height budget', () => {
  expect(filmLogoAspect({ ...wide, height: 0 })).toBe(4);
  expect(filmLogoAspect({ ...wide, width: -5 })).toBe(4);
  expect(filmLogoWidth(filmLogoAspect(wide), 1.32, 'landscape')).toBe('72%');
  expect(filmLogoWidth(filmLogoAspect(wide), 1.18, 'portrait')).toBe('86%');
  expect(filmLogoWidth(filmLogoAspect(stacked), 1.5, 'landscape')).toBe('28%');
  expect(filmLogoWidth(filmLogoAspect(stacked), 1.5, 'portrait')).toBe('45%');
  expect(filmLogoWidth(filmLogoAspect(wide), 1.2, 'hero')).toBe('40%');
});
