/**
 * Mention Watch's pages as the web shows them outside the app: `/watch` (All) and one page per tab,
 * `/watch/films`, `/watch/documentaries`, `/watch/series`, `/watch/videos` and `/watch/clips`
 * (`WATCH_TAB_SLUGS`; the Spanish aliases `/watch/peliculas` and `/watch/documentales` redirect to
 * them, `WATCH_TAB_ALIASES`).
 *
 * PURE, like `filmPage.ts`: the route reads what each page lists; this maps it. Every page is
 * indexed, its own canonical, with a `CollectionPage` whose main entity is an `ItemList` of what it
 * lists. One URL serves every language (the app's words follow the reader), so no page has
 * `hreflang` alternates: the English here is replaced by the app's own once it loads, as on every
 * page of the shell.
 */

import type { WatchTab } from '@mention/shared-types/film';
import { WATCH_TAB_SLUGS } from '@mention/shared-types/film';
import { config } from '../../config';
import { renderLinkList } from './prerender';
import {
  type PageLanguage,
  renderCrumbs,
  renderSiteFooter,
  watchStep,
  pageLinkCopy,
} from './publicPageLinks';
import { breadcrumbList, escapeHtml, homeCrumb, type OgData } from './webShellRenderer';

/** One title or video a Watch page lists. */
export interface WatchListEntry {
  /** Its page (`/watch/<id>`, `/clips/<id>`), absolute. */
  url: string;
  name: string;
  image?: string;
}

/**
 * Mention Watch's own share image (`frontend/public/watch-og.png`, 1200×630; its 1920 master beside it):
 * the card every Watch page (`/watch` and its tabs) unfurls with, whatever it lists. A film's page
 * keeps its own (`filmPage.ts`).
 */
export const WATCH_OG_IMAGE = {
  path: '/watch-og.png',
  width: 1200,
  height: 630,
  type: 'image/png',
} as const;

/** What the share image shows, for a reader who cannot see it, in the page's language (else English). */
const WATCH_OG_IMAGE_ALT: Readonly<Record<string, string>> = {
  en: 'Two people laughing on a sofa with popcorn, watching a glowing screen with the Mention logo',
  es: 'Dos personas riendo en un sofá con palomitas, mirando una pantalla luminosa con el logo de Mention',
  ca: 'Dues persones rient en un sofà amb crispetes, mirant una pantalla lluminosa amb el logotip de Mention',
  fr: 'Deux personnes qui rient sur un canapé avec du pop-corn, devant un écran lumineux affichant le logo de Mention',
  pt: 'Duas pessoas a rir num sofá com pipocas, a ver um ecrã luminoso com o logótipo do Mention',
  de: 'Zwei Menschen lachen mit Popcorn auf einem Sofa und schauen auf einen leuchtenden Bildschirm mit dem Mention-Logo',
  it: 'Due persone che ridono su un divano con i popcorn, davanti a uno schermo luminoso con il logo di Mention',
  ru: 'Два человека смеются на диване с попкорном, глядя на светящийся экран с логотипом Mention',
  tr: 'Patlamış mısırla kanepede gülen iki kişi, Mention logolu parlayan bir ekrana bakıyor',
  ja: 'ポップコーンを手にソファで笑う二人が、Mention のロゴが光る画面を見ている',
  zh: '两个人拿着爆米花坐在沙发上开怀大笑，看着显示 Mention 标志的发光屏幕',
  ar: 'شخصان يضحكان على أريكة مع الفشار، يشاهدان شاشة مضيئة عليها شعار Mention',
  hi: 'पॉपकॉर्न के साथ सोफ़े पर हँसते दो लोग, Mention लोगो वाली चमकती स्क्रीन देखते हुए',
  bn: 'পপকর্ন হাতে সোফায় হাসছে দুজন, Mention লোগো সহ একটি উজ্জ্বল পর্দা দেখছে',
  id: 'Dua orang tertawa di sofa sambil makan popcorn, menonton layar bercahaya berlogo Mention',
};

/** The language a Watch page is said in: the reader's first accepted one we have words for, else English. */
export function watchPageLanguage(accepted: readonly string[]): string {
  for (const tag of accepted) {
    const base = tag.toLowerCase().split(/[-_]/)[0] ?? '';
    if (WATCH_OG_IMAGE_ALT[base]) return base;
  }
  return 'en';
}

/** How many entries a page's `ItemList` and first frame name at most. */
export const WATCH_PAGE_LIST_LIMIT = 30;

const brand = (): string => config.deployment?.branding.name ?? 'Mention';

/** A tab's page, absolute: `/watch` for All, `/watch/<tab>` for the others. */
export function watchTabUrl(tab: WatchTab): string {
  return `${config.web.origin}/watch${tab === 'all' ? '' : `/${WATCH_TAB_SLUGS[tab]}`}`;
}

/** A tab's name, its page's title and its intro, in English (the app's `watch.tabs.*` and `seo.watch.*`). */
export function watchTabWords(tab: WatchTab): { name: string; title: string; intro: string } {
  const site = brand();
  switch (tab) {
    case 'films':
      return {
        name: 'Films',
        title: `Films - ${site} Watch`,
        intro: `Free films to watch on ${site}: features and shorts licensed for the catalog, streamed from ${site}'s own servers.`,
      };
    case 'documentaries':
      return {
        name: 'Documentaries',
        title: `Documentaries - ${site} Watch`,
        intro: `Free documentaries to watch on ${site}, licensed for the catalog and streamed from ${site}'s own servers.`,
      };
    case 'series':
      return {
        name: 'Series',
        title: `Series - ${site} Watch`,
        intro: `Series to watch on ${site}, episode by episode, licensed for the catalog and streamed from ${site}'s own servers.`,
      };
    case 'videos':
      return {
        name: 'Videos',
        title: `Videos - ${site} Watch`,
        intro: `The latest videos people post on ${site}: watch them, follow the channels you like and join the conversation.`,
      };
    case 'clips':
      return {
        name: 'Clips',
        title: `Clips - ${site} Watch`,
        intro: `Short vertical clips posted on ${site}, one after another: swipe to the next.`,
      };
    default:
      return {
        name: 'Watch',
        title: `${site} Watch: films, series, videos and clips`,
        intro: `Watch free films, documentaries and series licensed for ${site}, and the videos and clips people post, all streamed from ${site}'s own servers.`,
      };
  }
}

/** The head of a Watch page: indexed, its own canonical, its list as JSON-LD. */
export function mapWatchTabOg(
  tab: WatchTab,
  entries: readonly WatchListEntry[],
  language = 'en',
): OgData {
  const url = watchTabUrl(tab);
  const words = watchTabWords(tab);
  const listed = entries.slice(0, WATCH_PAGE_LIST_LIMIT);
  const crumbs =
    tab === 'all'
      ? [homeCrumb(), { name: `${brand()} Watch`, url }]
      : [
          homeCrumb(),
          { name: `${brand()} Watch`, url: watchTabUrl('all') },
          { name: words.name, url },
        ];
  return {
    title: words.title,
    description: words.intro,
    // Watch's own card on every Watch page, one source for all of them.
    image: `${config.web.origin}${WATCH_OG_IMAGE.path}`,
    imageWidth: WATCH_OG_IMAGE.width,
    imageHeight: WATCH_OG_IMAGE.height,
    imageType: WATCH_OG_IMAGE.type,
    imageAlt: WATCH_OG_IMAGE_ALT[language] ?? WATCH_OG_IMAGE_ALT.en,
    lang: language,
    url,
    type: 'website',
    robots: 'index,follow',
    jsonLd: {
      '@context': 'https://schema.org',
      '@graph': [
        {
          '@type': 'CollectionPage',
          '@id': `${url}#page`,
          name: words.title,
          description: words.intro,
          url,
          breadcrumb: breadcrumbList(crumbs),
          isPartOf: { '@id': `${config.web.origin}/#website` },
          mainEntity: { '@id': `${url}#list` },
        },
        {
          '@type': 'ItemList',
          '@id': `${url}#list`,
          name: words.name,
          numberOfItems: listed.length,
          itemListElement: listed.map((entry, index) => ({
            '@type': 'ListItem',
            position: index + 1,
            url: entry.url,
            name: entry.name,
            ...(entry.image ? { image: entry.image } : {}),
          })),
        },
      ],
    },
  };
}

/**
 * A Watch page's first frame and `<noscript>`: its breadcrumb (Mention, Watch, the tab), its title, its intro, the
 * other tabs and what it lists, and the links back to the homepage and Explore in `language`.
 */
export function watchTabContent(
  tab: WatchTab,
  entries: readonly WatchListEntry[],
  language: PageLanguage = 'en',
): string {
  const words = watchTabWords(tab);
  const tabs = (['all', 'films', 'documentaries', 'series', 'videos', 'clips'] as const)
    .filter((other) => other !== tab)
    .map((other) => ({
      href: new URL(watchTabUrl(other)).pathname,
      label: other === 'all' ? `${brand()} Watch` : watchTabWords(other).name,
    }));
  const listed = entries.slice(0, WATCH_PAGE_LIST_LIMIT).map((entry) => ({
    href: new URL(entry.url).pathname,
    label: entry.name,
  }));
  const crumbs =
    tab === 'all'
      ? [{ label: watchStep().label }]
      : [watchStep(), { label: pageLinkCopy(language).watchTabs[tab] }];
  return (
    renderCrumbs(crumbs, language) +
    `<h1 class="mp-title">${escapeHtml(words.title)}</h1>` +
    `<p class="mp-lead">${escapeHtml(words.intro)}</p>` +
    renderLinkList(listed, words.name) +
    renderLinkList(tabs, 'More to watch') +
    renderSiteFooter(language, { explore: true })
  );
}
