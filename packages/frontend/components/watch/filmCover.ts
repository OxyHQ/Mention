import type { CatalogFilm, FilmImage, FilmLogoCredit } from '@mention/shared-types/film';

export type FilmSurface = 'hero' | 'landscape' | 'portrait';
export type FilmLogoSource = { image: FilmImage; alt: string; credit?: FilmLogoCredit };

export function keepOriginal(film: CatalogFilm) {
  return film.noDerivatives || film.permissions?.allowsDerivatives === false;
}

/** The catalog already selected a title for ?lang. Older or partial responses
 * can supply only the logo list, with the original language first. */
export function filmLogo(film: CatalogFilm, language?: string): FilmLogoSource | undefined {
  if (film.sensitiveContent || keepOriginal(film)) return;
  if (film.titleLogo?.url) {
    return { image: film.titleLogo, alt: film.titleLogoAlt || film.title };
  }
  const logos = film.titleLogos;
  if (!logos?.length) return;
  const base = language?.split('-')[0].toLowerCase();
  const logo =
    logos.find((item) => item.language === base && item.image?.url) ??
    logos.find((item) => item.image?.url);
  if (logo)
    return { image: logo.image, alt: logo.alt || logo.title || film.title, credit: logo.credit };
}

export function filmLogoAspect(image: FilmImage) {
  const { width, height } = image;
  return width && width > 0 && height && height > 0 && Number.isFinite(width / height)
    ? width / height
    : 4;
}

type Alignment = 'bottom' | 'bottomLeading' | 'bottomTrailing' | 'top' | 'leading' | 'trailing';
type Layout = { alignment: Alignment; scale: number; zoom: number };

function layout(scale: number, alignment: Alignment = 'bottom', zoom = 1): Layout {
  return { scale, alignment, zoom };
}

/** Keep the lettering clear of faces. Only the photograph is zoomed. */
function coverDirection(slug: string, portrait: boolean, aspect: number) {
  if (portrait) {
    switch (slug) {
      case 'singularity':
        return layout(1.12, 'top');
      case 'sol-levante':
        return layout(0.82, 'top');
      case 'paywall':
        return layout(0.98, 'top');
      case 'pendatang':
      case 'dominion':
        return layout(1.18);
      case 'coffee-run':
      case 'wing-it':
      case 'sprite-fright':
        return layout(0.81);
      default:
        return layout(aspect >= 4 ? 1.1 : 1);
    }
  }
  switch (slug) {
    case 'pendatang':
      return layout(1.32);
    case 'singularity':
      return layout(1.14, 'bottom', 1.16);
    case 'charge':
      return layout(1.08);
    case 'cosmos-laundromat':
      return layout(0.98);
    case 'dominion':
      return layout(1.5);
    case 'wing-it':
      return layout(0.65, 'leading', 1.06);
    case 'coffee-run':
      return layout(0.6, 'leading', 1.12);
    case 'caminandes-llamigos':
      return layout(0.74, 'leading');
    case 'paywall':
      return layout(0.75, 'trailing');
    case 'the-color-of-space':
      return layout(0.52, 'bottomTrailing');
    case 'sol-levante':
    case 'sprite-fright':
      return layout(0.61, 'bottomLeading');
    case 'spring':
      return layout(0.76, 'bottomLeading');
    case 'lucent':
    case 'calafou':
      return layout(0.83, 'bottomLeading');
    default:
      return aspect >= 3.5 ? layout(1.2) : layout(0.86, 'bottomLeading');
  }
}

export function filmCoverLayout(film: CatalogFilm, portrait: boolean, image: FilmImage) {
  const result = coverDirection(film.slug, portrait, filmLogoAspect(image));
  if (film.logoPosition === 'left') result.alignment = 'bottomLeading';
  if (film.logoPosition === 'center') result.alignment = 'bottom';
  if (film.logoScale !== undefined && Number.isFinite(film.logoScale)) {
    result.scale = Math.min(1.5, Math.max(0.5, film.logoScale));
  }
  return result;
}

const heroWidths = [25, 100 / 3, 40, 50, 60, 200 / 3, 75, 80];
const cardWidths = [25, 28, 32, 36, 40, 45, 50, 54, 58, 62, 68, 72, 75, 80, 86];

/** Round down to the same widths on each row. Respect the height limit too,
 * so a stacked title does not obscure more of the frame than a wide one. */
export function filmLogoWidth(aspect: number, scale: number, surface: FilmSurface): `${number}%` {
  const portrait = surface === 'portrait';
  const hero = surface === 'hero';
  const base = hero ? 35 : portrait ? 75 : 55;
  const height = hero ? 30 : portrait ? 25 : 42;
  const share = Math.min(base * scale, (height * aspect) / (portrait ? 2 / 3 : 16 / 9));
  const widths = hero ? heroWidths : cardWidths;
  let result = widths[0];
  for (const width of widths) {
    if (width > share + 0.1 || (!portrait && width > 80)) break;
    result = width;
  }
  return `${result}%`;
}
