import { expect, contractTest as test } from '../fixtures';

test('profile stats show the join year and link it to About', async ({ page, candidate }) => {
  const handle = 'profile-stats-fixture';
  await page.route(`https://api.oxy.so/profiles/username/${handle}**`, (route) =>
    route.fulfill({
      json: {
        id: 'cadb5667-0199-4aea-9d2a-0dc76f40610d',
        username: handle,
        name: { displayName: 'Profile Stats Fixture' },
        kind: 'personal',
        trustScore: 42,
        createdAt: '2023-01-01T00:00:00.000Z',
      },
    }),
  );
  await page.route('**/profile/design/**', (route) =>
    route.fulfill({
      json: {
        privacy: { profileVisibility: 'public' },
        postsCount: 21000,
        boostsCount: 3,
        repliesCount: 8,
        reputationTotal: 12,
      },
    }),
  );
  await page.route('**/feed/mtn?**', (route) =>
    route.fulfill({ json: { items: [], hasMore: false } }),
  );
  await page.goto(`/@${handle}`);

  const stats = page.getByTestId('profile-stats');
  const joined = stats.getByRole('link', { name: /Joined.*2023/i });
  const label = joined.getByText('Joined', { exact: true });
  const year = joined.getByText('2023', { exact: true });
  await expect(year).toBeVisible();
  await expect(stats.getByText('21K', { exact: true })).toBeVisible();
  await expect(stats.getByRole('button', { name: /Reposts/ })).toBeVisible();
  await expect(stats.getByRole('button', { name: /Replies/ })).toBeVisible();
  await expect(stats.getByText('Reputation', { exact: true })).toBeVisible();
  const badge = page.getByRole('button', { name: 'This account has earned 42% trust.' });
  await expect(badge).toBeVisible();
  expect(
    await badge.evaluate((element) => [...element.children].map((child) => child.localName)),
  ).toEqual(['svg']);
  const poke = page.getByRole('menuitem', { name: 'Poke', exact: true });
  const more = page.getByRole('button', { name: `More options for @${handle}`, exact: true });
  await expect(page.getByRole('button', { name: 'Poke', exact: true })).toHaveCount(0);
  await more.click();
  await expect(poke).toBeVisible();
  await expect(page.getByRole('menuitem', { name: 'Share…', exact: true })).toBeVisible();
  await expect(page.getByRole('menuitem', { name: 'Copy link', exact: true })).toBeVisible();
  await more.press('Escape');
  await expect(poke).not.toBeVisible();
  const promo = page.getByTestId('sign-in-banner').filter({ visible: true });
  await expect(promo.getByRole('button', { name: 'Create account' })).toBeVisible();
  await expect(promo.getByRole('button', { name: 'Sign in' })).toBeVisible();
  const sameRow = () =>
    stats.evaluate((element) => {
      const tops = Array.from(element.children, (stat) => stat.getBoundingClientRect().top);
      return tops.length === 7 && tops.slice(0, 4).every((top) => top === tops[0]);
    });
  await expect.poll(sameRow).toBe(true);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect.poll(sameRow).toBe(true);
  const labelTop = await label.evaluate((element) => element.getBoundingClientRect().top);
  const yearTop = await year.evaluate((element) => element.getBoundingClientRect().top);
  expect(labelTop).toBeLessThan(yearTop);
  await page.setViewportSize({ width: 1280, height: 900 });
  await expect(year).toHaveCSS('text-decoration-line', 'none');
  await joined.hover();
  await expect(year).toHaveCSS('text-decoration-line', 'underline');
  await expect(label).toHaveCSS('text-decoration-line', 'none');
  await joined.click();
  await expect(page).toHaveURL(new RegExp(`/@${handle}/about$`));
  await expect(page.getByText('Date joined', { exact: true })).toBeVisible();
  expect(candidate.scriptErrors).toEqual([]);
});

test('a signed-out Bluesky profile offers public actions without Poke', async ({
  page,
  candidate,
}) => {
  const handle = 'profile-menu-fixture@bsky.social';
  await page.route('**/profile/by-handle?**', (route) =>
    route.fulfill({
      json: {
        profile: {
          id: 'cadb5667-0199-4aea-9d2a-0dc76f40610d',
          username: handle,
          name: { displayName: 'Profile Menu Fixture' },
          kind: 'personal',
          type: 'federated',
          isFederated: true,
          instance: 'bsky.social',
          actorUri: 'did:plc:profile-menu-fixture',
        },
      },
    }),
  );
  await page.route('**/profile/design/**', (route) =>
    route.fulfill({ json: { privacy: { profileVisibility: 'public' } } }),
  );
  await page.route('**/feed/mtn?**', (route) =>
    route.fulfill({ json: { items: [], hasMore: false } }),
  );
  await page.goto(`/@${handle}`);

  await page.getByRole('button', { name: `More options for @${handle}`, exact: true }).click();
  const menu = page.getByRole('menu');
  await expect(menu.getByRole('menuitem')).toHaveText([
    'Share…',
    'Copy link',
    'About',
    'View on bsky.app',
    `Mute @${handle}`,
    `Block @${handle}`,
    'Report',
  ]);
  await menu.getByRole('menuitem', { name: 'About', exact: true }).click();
  await expect(page).toHaveURL((url) => url.pathname === `/@${handle}/about`);
  expect(candidate.scriptErrors).toEqual([]);
});
