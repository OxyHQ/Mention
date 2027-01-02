import { API_ORIGIN, APP_ORIGIN } from '../environment';
import { expect, contractTest as test } from '../fixtures';
import { scrollableFeedRows } from '../fixtures/scrollableFeed';

const river = {
  id: '019e23ee-2d68-7000-8001-000000000211',
  username: 'rivergardenfixture',
  name: { displayName: 'River Valley Garden' },
  bio: 'A garden and a #sunflower',
  _count: { following: 13, followers: 42 },
};
const lake = {
  id: '019e23ee-2d68-7000-8001-000000000212',
  username: 'lakefixture',
  name: { displayName: 'Lake Brook' },
  bio: 'A day on the water',
};

test('one profile preview slides between post anchors, changes author and dismisses on Escape', async ({
  page,
  candidate,
}) => {
  const items = scrollableFeedRows(river);
  items[0] = { ...items[0], user: lake };
  const reads: string[] = [];
  const activity: string[] = [];
  page.on('request', (request) => {
    const path = new URL(request.url()).pathname;
    if (/^\/statistics\/user\/[^/]+\/activity\/?$/.test(path)) activity.push(path);
  });
  await page.route(
    (url) => url.origin !== APP_ORIGIN && url.origin !== API_ORIGIN,
    (route) => {
      const url = new URL(route.request().url());
      if (url.hostname === 'api.oxy.so') {
        const author = [lake, river].find(
          (a) => url.pathname === '/profiles/username/' + a.username,
        );
        if (author) {
          reads.push(author.username);
          return route.fulfill({ json: author });
        }
        if (url.pathname.startsWith('/auth/oauth/client/')) {
          return route.fulfill({
            json: {
              application: {
                id: 'synthetic-client',
                name: 'Synthetic Mention',
                type: 'first_party',
                isOfficial: true,
                isInternal: true,
                scopes: [],
              },
            },
          });
        }
        return route.fulfill({ status: 401, json: { error: 'anonymous fixture' } });
      }
      return route.fulfill({ status: 404, json: { error: 'synthetic fixture' } });
    },
  );
  await page.context().routeWebSocket(
    (url) => url.host !== new URL(API_ORIGIN).host,
    (socket) => socket.close(),
  );
  await page.route('**/feed/mtn?**', (route) => route.fulfill({ json: { items, hasMore: false } }));
  await page.goto('/');

  const anchors = (row: number) =>
    page.locator(`[data-post-uri="${items[row].id}"] [aria-haspopup="dialog"]`);
  const targets = anchors(1);
  await expect(targets).toHaveCount(3);
  await expect(targets.nth(1)).toContainText(river.name.displayName);
  await expect(targets.nth(2)).toContainText('@' + river.username);
  const panel = page.getByRole('dialog', { name: river.username, exact: true });
  const card = panel.getByTestId('profile-hover');
  await targets.first().hover();
  await expect(card).toContainText('A garden');
  await expect(card.locator('a[href="/hashtag/sunflower"]')).toBeVisible();
  await expect(card.getByRole('button', { name: '13 Following' })).toBeVisible();
  await expect(card.getByRole('button', { name: '42 Followers' })).toBeVisible();
  await expect(card.getByText('Activity', { exact: true })).toHaveCount(0);
  const first = await card.evaluateHandle((node) => node);
  const panelId = await panel.getAttribute('id');
  if (!panelId) throw new Error('The active profile panel needs an accessible id');
  const left = () => card.evaluate((node) => node.getBoundingClientRect().left);
  const origin = await left();
  for (const index of [1, 2, 0]) {
    const target = targets.nth(index);
    await target.hover();
    await expect(target).toHaveAttribute('aria-describedby', panelId);
    await expect(targets.and(page.locator('[aria-expanded="true"]'))).toHaveCount(1);
    if (index === 2) await expect.poll(left).toBeGreaterThan(origin + 25);
    if (index === 0) await expect.poll(left).toBeLessThan(origin + 10);
    expect(await card.evaluate((node, initial) => node === initial, first)).toBe(true);
  }
  await first.dispose();

  await anchors(0).nth(1).hover();
  const other = page.getByRole('dialog', { name: lake.username, exact: true });
  await expect(other).toContainText(lake.bio);
  await expect(card).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('profile-hover')).toHaveCount(0);
  await expect(anchors(0).nth(1)).toHaveAttribute('aria-expanded', 'false');
  expect(reads).toEqual([river.username, lake.username]);
  expect(activity).toEqual([]);
  expect(candidate.scriptErrors).toEqual([]);
});
