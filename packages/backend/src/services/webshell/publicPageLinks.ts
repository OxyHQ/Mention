/**
 * The links every public page of the web shell carries back to Mention's own pages, in the first
 * frame and the `<noscript>` a crawler reads: the homepage (in the language the address asks for),
 * Explore, and a short breadcrumb. Pure: the route hands each template the language.
 *
 * The words are Mention's three server languages, the ones the homepage is served in
 * (`HOME_PAGE_VARIANTS`); any other interface language reads the English, as the homepage's copy does.
 * The app draws none of this (Bloom's edge Worker hides the served HTML from browsers that run scripts).
 */
import { homePageVariant } from '@mention/shared-types/seo';
import { config } from '../../config';
import { escapeHtml } from './webShellRenderer';

/** A language the server's own page copy exists in. */
export type PageLanguage = 'en' | 'es' | 'ca';

/** The page language an interface language (`requestedInterfaceLanguage`) reads: its own if we have words for it, else English. */
export function pageLanguageOf(interfaceLanguage: unknown): PageLanguage {
  const { lang } = homePageVariant(interfaceLanguage);
  return lang === 'es' || lang === 'ca' ? lang : 'en';
}

/** The words of the links and breadcrumbs, and of Explore, in one language. */
interface PageLinkCopy {
  /** The breadcrumb's and the footer's `aria-label`. */
  breadcrumbLabel: string;
  footerLabel: string;
  explore: string;
  /** The last step of a post's breadcrumb. */
  post: string;
  /** The names of Watch's tabs, as its breadcrumb steps say them. */
  watchTabs: Record<'films' | 'documentaries' | 'series' | 'videos' | 'clips', string>;
}

const COPY: Record<PageLanguage, PageLinkCopy> = {
  en: {
    breadcrumbLabel: 'Breadcrumb',
    footerLabel: 'Site links',
    explore: 'Explore',
    post: 'Post',
    watchTabs: {
      films: 'Films',
      documentaries: 'Documentaries',
      series: 'Series',
      videos: 'Videos',
      clips: 'Clips',
    },
  },
  es: {
    breadcrumbLabel: 'Ruta de navegación',
    footerLabel: 'Enlaces del sitio',
    explore: 'Explorar',
    post: 'Publicación',
    watchTabs: {
      films: 'Películas',
      documentaries: 'Documentales',
      series: 'Series',
      videos: 'Vídeos',
      clips: 'Clips',
    },
  },
  ca: {
    breadcrumbLabel: 'Ruta de navegació',
    footerLabel: 'Enllaços del lloc',
    explore: 'Explora',
    post: 'Publicació',
    watchTabs: {
      films: 'Pel·lícules',
      documentaries: 'Documentals',
      series: 'Sèries',
      videos: 'Vídeos',
      clips: 'Clips',
    },
  },
};

export function pageLinkCopy(language: PageLanguage): PageLinkCopy {
  return COPY[language];
}

/** The site's name as its links say it. */
const brand = (): string => config.deployment?.branding.name ?? 'Mention';

/** The homepage in `language`, absolute: `/` for English, `/?hl=<lang>` for the others (`HOME_PAGE_VARIANTS`). */
export function homeUrl(language: PageLanguage): string {
  return `${config.web.origin}${homePageVariant(language).path}`;
}

/** A path of the site in `language`: the address keeps the `?hl=` it was asked with, so the reader stays in their language. */
export function pathInLanguage(path: string, language: PageLanguage): string {
  return language === 'en' ? path : `${path}?hl=${language}`;
}

/** ` lang="…"` for a block written in `language`, which the page's own `lang` (its content's, English by default) does not name. */
export function langAttribute(language: PageLanguage): string {
  return language === 'en' ? '' : ` lang="${language}"`;
}

/** The anchor to the homepage, in `language`. */
export function homeAnchor(language: PageLanguage): string {
  return `<a href="${escapeHtml(homeUrl(language))}">${escapeHtml(brand())}</a>`;
}

/**
 * The footer every public page ends with: the link to the homepage, and — on a page that leads to it — to Explore.
 */
export function renderSiteFooter(
  language: PageLanguage,
  options: { explore?: boolean } = {},
): string {
  const copy = pageLinkCopy(language);
  const items = [
    `<li>${homeAnchor(language)}</li>`,
    ...(options.explore
      ? [
          `<li><a href="${escapeHtml(pathInLanguage('/explore', language))}">${escapeHtml(copy.explore)}</a></li>`,
        ]
      : []),
  ];
  return `<footer class="mp-footer"${langAttribute(language)}><nav aria-label="${escapeHtml(copy.footerLabel)}"><ul class="mp-links">${items.join('')}</ul></nav></footer>`;
}

/** One step of a breadcrumb: a link, or (no `href`) the page itself. */
export interface CrumbStep {
  label: string;
  href?: string;
}

/** The Watch section's step of a breadcrumb: its front page. */
export function watchStep(): CrumbStep {
  return { label: `${brand()} Watch`, href: '/watch' };
}

/**
 * The page's short breadcrumb: Mention, the step between (a post's author, Watch) and the page itself.
 * The first step is the homepage in `language`.
 */
export function renderCrumbs(steps: readonly CrumbStep[], language: PageLanguage): string {
  const items = [{ label: brand(), href: homeUrl(language) }, ...steps]
    .map((step, index, all) =>
      step.href && index < all.length - 1
        ? `<li><a href="${escapeHtml(step.href)}">${escapeHtml(step.label)}</a></li>`
        : `<li><span aria-current="page">${escapeHtml(step.label)}</span></li>`,
    )
    .join('');
  return `<nav class="mp-crumbs"${langAttribute(language)} aria-label="${escapeHtml(pageLinkCopy(language).breadcrumbLabel)}"><ol>${items}</ol></nav>`;
}

/** What Explore says of itself in one language: its title, what it shows, and the headings its links sit under. */
interface ExploreCopy {
  /** `site` is the site's name. */
  title: (site: string) => string;
  description: (site: string) => string;
  /** The breadcrumb structured data's name for the page. */
  name: string;
  hashtagsHeading: string;
  peopleHeading: string;
  postsHeading: string;
}

const EXPLORE_COPY: Record<PageLanguage, ExploreCopy> = {
  en: {
    title: (site) => `Explore Fediverse and Bluesky conversations on ${site}`,
    description: (site) =>
      `Explore shows the newest public posts on ${site}, including conversations from the Fediverse and Bluesky, the hashtags in use and the people behind the posts.`,
    name: 'Explore',
    hashtagsHeading: 'Hashtags',
    peopleHeading: 'People',
    postsHeading: 'Posts',
  },
  es: {
    title: (site) => `Explora conversaciones del Fediverso y Bluesky en ${site}`,
    description: (site) =>
      `Explorar muestra las publicaciones públicas más recientes de ${site}, incluidas conversaciones del Fediverso y Bluesky, las etiquetas en uso y las personas que las publican.`,
    name: 'Explorar',
    hashtagsHeading: 'Etiquetas',
    peopleHeading: 'Personas',
    postsHeading: 'Publicaciones',
  },
  ca: {
    title: (site) => `Explora converses del Fedivers i Bluesky a ${site}`,
    description: (site) =>
      `Explora mostra les publicacions públiques més recents de ${site}, incloses converses del Fedivers i Bluesky, les etiquetes en ús i les persones que les publiquen.`,
    name: 'Explora',
    hashtagsHeading: 'Etiquetes',
    peopleHeading: 'Persones',
    postsHeading: 'Publicacions',
  },
};

/** Explore's words in `language`, for the site named `site`. */
export function exploreCopy(language: PageLanguage): ExploreCopy {
  return EXPLORE_COPY[language];
}
