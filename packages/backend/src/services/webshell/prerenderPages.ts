/**
 * The content of the plain first frames: home, explore, a hashtag, an account
 * (a channel, or a profile whose design the server does not reproduce) and a
 * catalog film. Pure: the route hands each what it read.
 */
import type { PostEngagementSummary } from '@mention/shared-types';
import type { HomePageCopy } from '@mention/shared-types/seo';
import {
  countLabel,
  type PrerenderListPost,
  hashtagLinks,
  originLink,
  renderLinkList,
  renderPostList,
  richText,
} from './prerender';
import { escapeHtml } from './webShellRenderer';

/**
 * The homepage, as its first frame and its `<noscript>` both say it. `copy` is
 * Mention's own section and footer (`HOME_PAGE_COPY`, shared-types `seo`); another deployment has
 * none and links Explore instead.
 */
export function homeContent(page: {
  heading: string;
  description: string;
  hashtags: readonly string[];
  copy?: HomePageCopy;
}): string {
  const { copy } = page;
  const hashtags = renderLinkList(
    hashtagLinks(page.hashtags),
    copy?.hashtagsHeading ?? 'Popular hashtags',
  );
  return (
    `<h1 class="mp-title">${escapeHtml(page.heading)}</h1>` +
    `<p class="mp-lead">${escapeHtml(page.description)}</p>` +
    (copy
      ? homeAbout(copy) + hashtags + homeFooter(copy)
      : renderLinkList([{ href: '/explore', label: 'Explore posts and people' }], 'Start here') +
        hashtags)
  );
}

function homeAbout(copy: HomePageCopy): string {
  return (
    `<section><h2 class="mp-heading">${escapeHtml(copy.aboutHeading)}</h2>` +
    `<p>${escapeHtml(copy.about)}</p>` +
    `<p><strong>${escapeHtml(copy.connectsHeading)}</strong> · ${copy.connects.map(escapeHtml).join(' · ')}</p>` +
    '</section>' +
    `<section><h2 class="mp-heading">${escapeHtml(copy.factsHeading)}</h2>` +
    `<ul>${copy.facts.map((fact) => `<li>${escapeHtml(fact)}</li>`).join('')}</ul></section>`
  );
}

function homeFooter(copy: HomePageCopy): string {
  const links = copy.footer
    .map((link) => `<li><a href="${escapeHtml(link.href)}">${escapeHtml(link.label)}</a></li>`)
    .join('');
  return `<footer class="mp-footer"><nav aria-label="${escapeHtml(copy.footerLabel)}"><ul class="mp-links">${links}</ul></nav></footer>`;
}

/** Explore: the newest posts and the hashtags in use, as its frame and `<noscript>` say them. */
export function exploreContent(page: {
  title: string;
  description: string;
  posts: readonly PrerenderListPost[];
  hashtags: readonly string[];
}): string {
  return (
    `<h1 class="mp-title">${escapeHtml(page.title)}</h1>` +
    `<p class="mp-lead">${escapeHtml(page.description)}</p>` +
    renderPostList(page.posts, 'Recent posts') +
    renderLinkList(hashtagLinks(page.hashtags), 'Trending hashtags')
  );
}

export function hashtagContent(page: {
  tag: string;
  posts: readonly PrerenderListPost[];
  related: readonly string[];
}): string {
  return (
    `<h1 class="mp-title">#${escapeHtml(page.tag)}</h1>` +
    renderPostList(page.posts, 'Latest posts') +
    renderLinkList(hashtagLinks(page.related), 'Related hashtags')
  );
}

export function accountContent(page: {
  name: string;
  handle: string;
  bio: string;
  avatar?: string;
  /** A remote account's page on its own server. */
  originUrl?: string;
  posts: readonly PrerenderListPost[];
}): string {
  const avatar = page.avatar
    ? `<img class="mp-avatar" src="${escapeHtml(page.avatar)}" width="82" height="82" alt="${escapeHtml(page.name)}">`
    : '';
  return (
    avatar +
    `<h1 class="mp-title">${escapeHtml(page.name)}</h1>` +
    `<div class="mp-handle">@${escapeHtml(page.handle)}${originLink(page.originUrl)}</div>` +
    (page.bio ? `<p class="mp-lead">${richText(page.bio)}</p>` : '') +
    renderPostList(page.posts, 'Latest posts')
  );
}

/**
 * A catalog film's page as its first frame and `<noscript>` say it, as the page draws it: its title,
 * the one credit line its license asks for (who holds its rights, and the license linked), its facts
 * (year, length and genres, its age rating), its synopsis and its director, its post's counts in the
 * post page's words (a count its owner hides, or one that could not be read, is left out); and the
 * rest in a collapsed "About": the full credit, the license, the subtitle languages with each
 * source's credit, and the original file.
 */
/** The film's own art behind its logo in the heading: decorative (`alt=""`), so the heading's name is the logo's. */
function titleArt(art: { url: string } | undefined): string {
  return art ? `<img class="mp-title-art" src="${escapeHtml(art.url)}" alt="">` : '';
}

export function filmContent(film: {
  title: string;
  /** Its title logo in the page's language, drawn inside the page's one heading (its alt the localized title). */
  titleLogo?: { url: string };
  titleLogoAlt?: string;
  /** Its landscape art (a text-free frame, else its backdrop), the band its logo sits on. */
  cardLandscape?: { url: string };
  backdrop?: { url: string };
  year: number;
  runtimeMinutes: number;
  synopsis: string;
  rightsHolder: string;
  attribution: string;
  license: { name: string; url: string };
  sourceUrl: string;
  ageRating?: string;
  director: string;
  genres: readonly string[];
  subtitles: readonly { label: string; credit: string; creditUrl: string }[];
  engagement?: PostEngagementSummary;
}): string {
  const shown = (value: number | null | undefined) =>
    typeof value === 'number' && value >= 0 ? value : undefined;
  const counts = [
    countLabel(shown(film.engagement?.likes), 'like', 'likes'),
    countLabel(shown(film.engagement?.replies), 'reply', 'replies'),
    countLabel(shown(film.engagement?.reposts), 'repost', 'reposts'),
    countLabel(shown(film.engagement?.quotes), 'quote', 'quotes'),
    countLabel(shown(film.engagement?.saves), 'save', 'saves'),
  ].join('');
  const link = (href: string, label: string, rel?: string) =>
    `<a href="${escapeHtml(href)}"${rel ? ` rel="${rel}"` : ''}>${escapeHtml(label)}</a>`;
  const hours = Math.floor(film.runtimeMinutes / 60);
  const minutes = film.runtimeMinutes % 60;
  const length = hours ? `${hours} h ${minutes} min` : `${minutes} min`;
  // A genre slug in words, as the app names it in English (`science-fiction` is "Science fiction").
  const genre = (slug: string) => {
    const words = slug.replace(/-/g, ' ');
    return words.charAt(0).toUpperCase() + words.slice(1);
  };
  const facts = [String(film.year), length, ...film.genres.map(genre)].join(' · ');
  const subtitles = film.subtitles.length
    ? `<dt>Subtitles</dt><dd><ul>${film.subtitles
        .map(
          (track) => `<li>${escapeHtml(track.label)}: ${link(track.creditUrl, track.credit)}</li>`,
        )
        .join('')}</ul></dd>`
    : '';
  return (
    // The page's one heading: the title logo, its alt the title in the page's language, else the title.
    (film.titleLogo
      ? `<h1 class="mp-title mp-title-band">${titleArt(film.cardLandscape ?? film.backdrop)}<img class="mp-title-logo" src="${escapeHtml(film.titleLogo.url)}" alt="${escapeHtml(film.titleLogoAlt ?? film.title)}"></h1>`
      : `<h1 class="mp-title">${escapeHtml(film.title)}</h1>`) +
    `<p class="mp-lead">${escapeHtml(film.rightsHolder)} · ${link(film.license.url, film.license.name, 'license')}</p>` +
    `<p class="mp-meta">${escapeHtml(facts)}</p>` +
    (film.ageRating ? `<p class="mp-meta">Age rating: ${escapeHtml(film.ageRating)}+</p>` : '') +
    `<p>${escapeHtml(film.synopsis)}</p>` +
    `<p class="mp-meta">Directed by ${escapeHtml(film.director)}</p>` +
    (counts ? `<p class="mp-counts">${counts}</p>` : '') +
    '<details><summary>About</summary><dl>' +
    `<dt>Credit</dt><dd>${escapeHtml(film.attribution)}</dd>` +
    `<dt>License</dt><dd>${link(film.license.url, film.license.name, 'license')}</dd>` +
    subtitles +
    `<dt>Original file</dt><dd>${link(film.sourceUrl, film.sourceUrl)}</dd>` +
    '</dl></details>'
  );
}
