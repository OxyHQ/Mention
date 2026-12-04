/**
 * The content of the plain first frames: home, explore, a hashtag, and an account
 * (a channel, or a profile whose design the server does not reproduce). Pure: the
 * route hands each what it read.
 */
import {
  type PrerenderListPost,
  hashtagLinks,
  originLink,
  renderLinkList,
  renderPostList,
  richText,
} from './prerender';
import { escapeHtml } from './webShellRenderer';

/** Where the app is downloaded. iOS has no public listing to link yet. */
const APP_DOWNLOADS = [
  { href: 'https://github.com/OxyHQ/Mention/releases', label: 'Download Mention for Android' },
] as const;

/** The homepage, as its first frame and its `<noscript>` both say it. */
export function homeContent(page: {
  title: string;
  description: string;
  hashtags: readonly string[];
}): string {
  return (
    `<h1 class="mp-title">${escapeHtml(page.title)}</h1>` +
    `<p class="mp-lead">${escapeHtml(page.description)}</p>` +
    renderLinkList([{ href: '/explore', label: 'Explore posts and people' }], 'Start here') +
    renderLinkList(hashtagLinks(page.hashtags), 'Popular hashtags') +
    renderLinkList(APP_DOWNLOADS, 'Get the app')
  );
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
