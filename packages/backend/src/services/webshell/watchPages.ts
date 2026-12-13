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
import { breadcrumbList, escapeHtml, homeCrumb, type OgData } from './webShellRenderer';

/** One title or video a Watch page lists. */
export interface WatchListEntry {
  /** Its page (`/watch/<slug>`, `/watch/<id>`, `/clips/<id>`), absolute. */
  url: string;
  name: string;
  image?: string;
}

/** How many entries a page's `ItemList` and first frame name at most. */
export const WATCH_PAGE_LIST_LIMIT = 30;

const brand = (): string => config.deployment?.branding.name ?? 'Mention';

/** A tab's page, absolute: `/watch` for All, `/watch/<slug>` for the others. */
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
export function mapWatchTabOg(tab: WatchTab, entries: readonly WatchListEntry[]): OgData {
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
  const image = listed.find((entry) => entry.image)?.image;
  return {
    title: words.title,
    description: words.intro,
    ...(image ? { image } : {}),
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

/** A Watch page's first frame and `<noscript>`: its title, its intro, the other tabs and what it lists. */
export function watchTabContent(tab: WatchTab, entries: readonly WatchListEntry[]): string {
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
  return (
    `<h1 class="mp-title">${escapeHtml(words.title)}</h1>` +
    `<p class="mp-lead">${escapeHtml(words.intro)}</p>` +
    renderLinkList(listed, words.name) +
    renderLinkList(tabs, 'More to watch')
  );
}
