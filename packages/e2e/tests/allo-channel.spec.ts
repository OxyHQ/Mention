import { APP_ORIGIN } from '../environment';
import { contractTest as test, expect } from '../fixtures';

test('a shared Allo post outside the first page opens in Mention and returns to chat', async ({
  page,
  candidate,
}) => {
  const channel = {
    id: 'example-channel',
    handle: 'lago',
    name: 'Lago',
    kind: 'standard',
    state: 'live',
    createdAt: '2026-10-12T11:00:00Z',
    lastPostAt: '2026-10-12T12:00:00Z',
    url: 'https://allo.you/ch/lago',
    description: 'News from the lake',
    followerCount: 18,
    avatarUrl: null,
    ownerAccountId: 'public-owner',
  };
  const post = {
    id: 'older-post',
    channelId: channel.id,
    text: 'Meet at the lake',
    publishedAt: '2026-10-12T11:30:00Z',
    editedAt: null,
    state: 'live',
    url: `${channel.url}/older-post`,
    myReaction: null,
    reactions: [],
    media: [],
  };
  const unexpected: string[] = [];
  await page.route('https://api.allo.you/**', (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    const headers = {
      'access-control-allow-origin': APP_ORIGIN,
      'access-control-allow-methods': 'GET,OPTIONS',
      'access-control-allow-headers': 'content-type',
    };
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    if (request.method() === 'GET') {
      if (path === '/public/channels/lago') return route.fulfill({ headers, json: { channel } });
      if (path === '/public/channels/lago/posts') {
        return route.fulfill({ headers, json: { items: [], nextCursor: null } });
      }
      if (path === '/public/channels/lago/posts/older-post') {
        return route.fulfill({ headers, json: { channel, post } });
      }
    }
    unexpected.push(`${request.method()} ${path}`);
    return route.abort();
  });

  await page.goto('/chat/ch/lago?postId=older-post');
  const message = page.getByText(post.text, { exact: true });
  await expect(message).toBeInViewport();
  await page.setViewportSize({ width: 375, height: 740 });
  await expect(message).toBeInViewport();
  await page.getByRole('button', { name: 'Back', exact: true }).click();
  await expect(page).toHaveURL(new URL('/chat', page.url()).href);
  await expect(page.getByText('Chats only you can read', { exact: true })).toBeVisible();
  expect(unexpected).toEqual([]);
  expect(candidate.scriptErrors).toEqual([]);
});
