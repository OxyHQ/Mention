import type { Page } from '@playwright/test';
import { API_ORIGIN, APP_ORIGIN } from '../environment';
import { installReplySession } from './replySession';

function author(id: string, username: string, displayName: string) {
  return {
    id,
    username,
    name: { displayName },
    avatar: 'https://media.mention.earth/playback-regression/avatar.svg',
    kind: 'personal',
    privacy: { isPrivate: false },
    counts: { followers: 0, following: 0, posts: 0 },
  };
}
export const firstAuthor = author('story-person-one', 'story-lina', 'Lina Rose');
export const secondAuthor = author('story-person-two', 'story-nico', 'Nico Lane');
export const firstHighlight = { id: 'islands', title: 'Islands', coverBackground: '#70396a' };
export const secondHighlight = { id: 'forests', title: 'Forests', coverBackground: '#215944' };

/** The signed-in shell is shared with replies. The two story authors and all
 * their data are synthetic, including the seen endpoint. No service is live. */
export async function installStories(page: Page, beforeDetail?: (id: string) => Promise<void>) {
  await installReplySession(page.context());
  const now = Date.now();
  const createdAt = new Date(now - 60_000).toISOString();
  const expiresAt = new Date(now + 3_600_000).toISOString();
  const highlights = [firstHighlight, secondHighlight].map((highlight) => ({
    ...highlight,
    itemCount: 1,
    createdAt,
    updatedAt: createdAt,
  }));
  function item(id: string, text: string, background: string) {
    return {
      id,
      kind: 'text',
      text,
      background,
      audience: 'everyone',
      fit: 'cover',
      overlays: [],
      duration: 30,
      createdAt,
      expiresAt,
      seen: false,
      liked: false,
    };
  }
  const users = [firstAuthor, secondAuthor].map((user, index) => ({
    user,
    isOwn: false,
    allSeen: false,
    closeFriends: false,
    items: [
      item(`story-${user.id}`, `${user.name.displayName} frame`, index ? '#51256c' : '#164679'),
    ],
  }));
  const seen: string[] = [];
  await page.route(
    (url) =>
      url.origin === 'https://api.oxy.so' &&
      (url.pathname === `/profiles/username/${firstAuthor.username}` ||
        url.pathname === `/users/${firstAuthor.id}`),
    (route) => route.fulfill({ json: firstAuthor }),
  );
  await page.route(
    (url) => url.origin === API_ORIGIN && url.pathname === `/profile/design/${firstAuthor.id}`,
    (route) =>
      route.fulfill({
        json: {
          privacy: { profileVisibility: 'public' },
          appearance: {},
          profileMedia: null,
          highlightsCount: 2,
          hasStories: true,
        },
      }),
  );
  await page.route(
    (url) => url.origin === API_ORIGIN && url.pathname.startsWith('/stories/'),
    async (route) => {
      const request = route.request();
      const path = new URL(request.url()).pathname;
      const headers = {
        'access-control-allow-origin': APP_ORIGIN,
        'access-control-allow-credentials': 'true',
        'access-control-allow-methods': 'GET,POST,OPTIONS',
        'access-control-allow-headers':
          request.headers()['access-control-request-headers'] ?? 'authorization,content-type',
      };
      const json = (body: unknown) => route.fulfill({ headers, json: body });
      if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
      if (request.method() === 'POST' && path === '/stories/seen') {
        const { ids } = request.postDataJSON() as { ids: string[] };
        seen.push(...ids);
        return json({ marked: ids.length });
      }
      if (request.method() === 'GET') {
        if (path === '/stories/tray') return json({ users });
        if (path === `/stories/users/${firstAuthor.id}`) return json({ stories: users[0] });
        if (path === `/stories/highlights/users/${firstAuthor.id}`) return json({ highlights });
        const highlight = highlights.find((entry) => path === `/stories/highlights/${entry.id}`);
        if (highlight) {
          await beforeDetail?.(highlight.id);
          return json({
            highlight,
            user: firstAuthor,
            isOwn: false,
            items: [
              item(
                `chapter-${highlight.id}`,
                `${highlight.title} frame`,
                highlight.coverBackground,
              ),
            ],
          });
        }
      }
      await route.abort('blockedbyclient');
      throw new Error(`Unexpected synthetic story request: ${request.method()} ${path}`);
    },
  );
  return seen;
}
