import { describe, expect, it } from 'bun:test';
import { config } from '../../../config';
import {
  exploreContent,
  filmContent,
  hashtagContent,
  homeContent,
} from '../../../services/webshell/prerenderPages';
import type { PrerenderListPost } from '../../../services/webshell/prerender';
import {
  exploreCopy,
  homeUrl,
  type PageLanguage,
  pageLanguageOf,
  renderCrumbs,
  renderSiteFooter,
} from '../../../services/webshell/publicPageLinks';
import { watchTabContent } from '../../../services/webshell/watchPages';
import { mapExploreOg } from '../../../services/webshell/webShellRenderer';

const ORIGIN = config.web.origin;
const LANGUAGES: readonly PageLanguage[] = ['en', 'es', 'ca'];

const posts: PrerenderListPost[] = [
  {
    path: '/p/1',
    author: { name: 'Ada', handle: 'ada', profilePath: '/@ada' },
    text: 'one',
  },
  {
    path: '/p/2',
    author: { name: 'Ada', handle: 'ada', profilePath: '/@ada' },
    text: 'two',
  },
  {
    path: '/p/3',
    author: { name: 'Bo', handle: 'bo@remote.example', profilePath: '/@bo@remote.example' },
    text: 'three',
  },
];

describe('the language of the server’s own page words', () => {
  it('is Spanish or Catalan when asked, English for anything else', () => {
    expect(pageLanguageOf('es')).toBe('es');
    expect(pageLanguageOf('ca')).toBe('ca');
    for (const other of ['en', 'fr', 'ja', undefined, 'xx']) {
      expect(pageLanguageOf(other)).toBe('en');
    }
  });

  it('names the homepage in that language, as the homepage is served', () => {
    expect(homeUrl('en')).toBe(`${ORIGIN}/`);
    expect(homeUrl('es')).toBe(`${ORIGIN}/?hl=es`);
    expect(homeUrl('ca')).toBe(`${ORIGIN}/?hl=ca`);
  });
});

describe('the footer and breadcrumb', () => {
  it('links the homepage in each language, and Explore where asked, keeping ?hl=', () => {
    expect(renderSiteFooter('en')).toContain(`<a href="${ORIGIN}/">Mention</a>`);
    expect(renderSiteFooter('en')).not.toContain('/explore');
    expect(renderSiteFooter('es', { explore: true })).toContain(
      `<a href="${ORIGIN}/?hl=es">Mention</a>`,
    );
    expect(renderSiteFooter('es', { explore: true })).toContain('<a href="/explore?hl=es">');
    expect(renderSiteFooter('ca', { explore: true })).toContain(
      `<a href="${ORIGIN}/?hl=ca">Mention</a>`,
    );
    expect(renderSiteFooter('ca', { explore: true })).toContain('<a href="/explore?hl=ca">');
    // The page's `lang` is its content's: the footer names its own when it is not English.
    expect(renderSiteFooter('en')).not.toContain('lang=');
    expect(renderSiteFooter('ca')).toContain('<footer class="mp-footer" lang="ca">');
  });

  it('trails Mention, the middle step and the page itself, escaping what it names', () => {
    const trail = renderCrumbs([{ label: 'A <b> & co', href: '/@ada' }, { label: 'Post' }], 'en');
    expect(trail).toContain(`<li><a href="${ORIGIN}/">Mention</a></li>`);
    expect(trail).toContain('<li><a href="/@ada">A &lt;b&gt; &amp; co</a></li>');
    expect(trail).toContain('<li><span aria-current="page">Post</span></li>');
    expect(trail).not.toContain('<b>');
  });
});

describe('Explore', () => {
  it('is titled, described and grouped under headings in English, Spanish and Catalan', () => {
    const expected = {
      en: {
        title: 'Explore Fediverse and Bluesky conversations on Mention',
        headings: ['Hashtags', 'People', 'Posts'],
      },
      es: {
        title: 'Explora conversaciones del Fediverso y Bluesky en Mention',
        headings: ['Etiquetas', 'Personas', 'Publicaciones'],
      },
      ca: {
        title: 'Explora converses del Fedivers i Bluesky a Mention',
        headings: ['Etiquetes', 'Persones', 'Publicacions'],
      },
    } as const;
    for (const language of LANGUAGES) {
      const og = mapExploreOg(language === 'en' ? undefined : language);
      expect(og.title).toBe(expected[language].title);
      expect(og.description).toBe(exploreCopy(language).description('Mention'));
      // One canonical page for every language.
      expect(og.url).toBe(`${ORIGIN}/explore`);
      expect(og.lang).toBeUndefined();
      expect(og.robots).toBe('index,follow');

      const html = exploreContent({
        title: og.title,
        description: og.description,
        posts,
        hashtags: ['fediverse', 'bluesky'],
        language,
      });
      const [hashtags, people, postsHeading] = expected[language].headings;
      const order = [hashtags, people, postsHeading].map((heading) =>
        html.indexOf(`<h2 class="mp-heading">${heading}</h2>`),
      );
      expect(order.every((at) => at >= 0)).toBe(true);
      expect([...order].sort((a, b) => a - b)).toEqual(order);
      expect(html).toContain(`<h1 class="mp-title">${og.title}</h1>`);
      expect(html).toContain(`<p class="mp-lead">${og.description}</p>`);
      expect(html).toContain('<a href="/hashtag/fediverse">#fediverse</a>');
      expect(html).toContain(`<a href="${homeUrl(language)}">Mention</a>`);
    }
  });

  it('lists each author once under its people heading, and keeps every post link', () => {
    const html = exploreContent({ title: 'T', description: 'D', posts, hashtags: [] });
    const people = html.slice(html.indexOf('>People<'), html.indexOf('>Posts<'));
    expect(people.match(/<a href="\/@ada">/g)).toHaveLength(1);
    expect(people).toContain('<a href="/@bo@remote.example">Bo @bo@remote.example</a>');
    for (const id of [1, 2, 3]) expect(html).toContain(`<a href="/p/${id}">`);
    // No hashtags, no empty heading.
    expect(html).not.toContain('>Hashtags<');
  });

  it('is named for the site it is on, and never with the words the copy rules forbid', () => {
    expect(exploreCopy('en').title('Example')).toBe(
      'Explore Fediverse and Bluesky conversations on Example',
    );
    for (const language of LANGUAGES) {
      const copy = exploreCopy(language);
      expect(JSON.stringify([copy.title('Mention'), copy.description('Mention')])).not.toMatch(
        /open.source|ad-free|no ads|sin anuncios|sense anuncis/i,
      );
    }
  });
});

describe('Watch pages', () => {
  const entries = [{ url: `${ORIGIN}/watch/pendatang`, name: 'Pendatang' }];

  it('link back to the homepage and to Explore, in the language asked for', () => {
    for (const language of LANGUAGES) {
      for (const tab of ['all', 'films', 'clips'] as const) {
        const html = watchTabContent(tab, entries, language);
        const footer = /<footer[\s\S]*<\/footer>/.exec(html)?.[0] ?? '';
        expect(footer).toContain(`<a href="${homeUrl(language)}">Mention</a>`);
        expect(footer).toContain(
          `<a href="/explore${language === 'en' ? '' : `?hl=${language}`}">`,
        );
      }
    }
  });

  it('carry a breadcrumb: Mention, Watch, then the tab (the front page has no tab)', () => {
    expect(watchTabContent('all', entries)).toContain(
      `<ol><li><a href="${ORIGIN}/">Mention</a></li><li><span aria-current="page">Mention Watch</span></li></ol>`,
    );
    const trail = (
      tab: 'films' | 'documentaries' | 'series' | 'videos' | 'clips',
      language: PageLanguage,
    ) => watchTabContent(tab, entries, language).match(/<ol>[\s\S]*?<\/ol>/)?.[0];
    expect(trail('films', 'en')).toBe(
      `<ol><li><a href="${ORIGIN}/">Mention</a></li><li><a href="/watch">Mention Watch</a></li><li><span aria-current="page">Films</span></li></ol>`,
    );
    expect(trail('documentaries', 'es')).toContain('>Documentales</span>');
    expect(trail('series', 'ca')).toContain('>Sèries</span>');
    expect(trail('videos', 'es')).toContain('>Vídeos</span>');
    expect(trail('clips', 'ca')).toContain('>Clips</span>');
    // Its list and its other tabs are still there.
    expect(watchTabContent('films', entries)).toContain('<a href="/watch/pendatang">');
    expect(watchTabContent('films', entries)).toContain('<a href="/watch/series">');
  });
});

describe('a catalog film’s page', () => {
  const film = {
    title: 'Pendatang',
    year: 2020,
    runtimeMinutes: 80,
    synopsis: 'A film.',
    rightsHolder: 'Holder',
    attribution: 'Credit',
    license: { name: 'CC BY 4.0', url: 'https://creativecommons.org/licenses/by/4.0/' },
    sourceUrl: 'https://example.org/film',
    director: 'Someone',
    genres: ['drama'],
    subtitles: [],
  };

  it('is under Watch in the breadcrumb, and links the homepage and Explore', () => {
    const html = filmContent({ ...film, language: 'ca' });
    expect(html).toContain(
      `<li><a href="${ORIGIN}/?hl=ca">Mention</a></li><li><a href="/watch">Mention Watch</a></li><li><span aria-current="page">Pendatang</span></li>`,
    );
    expect(html).toContain('<a href="/explore?hl=ca">');
    expect(filmContent(film)).toContain(`<a href="${ORIGIN}/">Mention</a>`);
    expect(filmContent(film)).toContain('<h1 class="mp-title">Pendatang</h1>');
  });
});

describe('a hashtag page', () => {
  it('links the homepage in the language asked for', () => {
    expect(hashtagContent({ tag: 'x', posts, related: [], language: 'es' })).toContain(
      `<a href="${ORIGIN}/?hl=es">Mention</a>`,
    );
  });
});

describe('the homepage’s hidden first frame', () => {
  const page = { heading: 'H', description: 'D', hashtags: [] };

  it('links Mention’s own account from its footer when it has copy, and no home link to itself', () => {
    const copy = {
      lang: 'en',
      aboutHeading: 'About',
      about: 'A',
      connectsHeading: 'C',
      connects: [],
      factsHeading: 'F',
      facts: [],
      hashtagsHeading: 'T',
      footerLabel: 'L',
      footer: [{ href: '/explore', label: 'Explore' }],
    };
    const html = homeContent({ ...page, copy, mentionProfileUrl: `${ORIGIN}/@mention` });
    expect(html).toContain(`<a href="${ORIGIN}/@mention">@mention</a>`);
    expect(html).not.toContain('>Mention</a>');
    // Another deployment has no copy, and no such account to point at.
    expect(homeContent(page)).not.toContain('@mention');
  });
});
