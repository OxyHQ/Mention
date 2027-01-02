import type { Locator } from '@playwright/test';
import { expect, contractTest as test } from '../fixtures';
import { API_ORIGIN } from '../environment';

const people = Array.from({ length: 40 }, (_, index) => ({
  id: `019e23ee-2d68-7000-8000-${String(index + 500).padStart(12, '0')}`,
  username: `searchsticky${index}`,
  name: { displayName: `Search sticky person ${index}` },
}));

test.beforeEach(async ({ page }) => {
  await page.route('https://api.oxy.so/profiles/search**', (route) =>
    route.fulfill({ json: { data: people, pagination: { offset: 0, limit: 40, hasMore: false } } }),
  );
  await page.route('**/search/overview?**', (route) =>
    route.fulfill({
      json: {
        lanes: Object.fromEntries(
          ['feeds', 'hashtags', 'lists', 'starterPacks'].map((lane) => [
            lane,
            { status: 'ok', items: [] },
          ]),
        ),
      },
    }),
  );
  await page.route(`${API_ORIGIN}/feeds?**`, (route) =>
    route.fulfill({ json: { items: [], feeds: [], pagination: { hasMore: false } } }),
  );
  await page.route(`${API_ORIGIN}/hashtags/search?**`, (route) =>
    route.fulfill({ json: { hashtags: [], items: [], pagination: { hasMore: false } } }),
  );
  await page.route(`${API_ORIGIN}/starter-packs?**`, (route) =>
    route.fulfill({ json: { items: [], starterPacks: [], hasMore: false } }),
  );
  await page.route('**/feed/mtn?**', (route) =>
    route.fulfill({ json: { items: [], hasMore: false } }),
  );
});

// Screen pins the header in the document or outside a panel's own scrollport.
// PageHeader paints a layer behind its rows, so checking only ancestors misses it.
async function measureHeader(background: Locator, search: Locator, tabs: Locator) {
  await expect(search).toBeVisible();
  await expect(tabs).toBeVisible();
  await expect(background).toHaveCSS('opacity', '1');
  const color = await background.evaluate((node) => getComputedStyle(node).backgroundColor);
  expect(color).not.toBe('transparent');
  expect(color).not.toMatch(/^rgba\(.*?, (?:0|0\.\d+)\)$/);
  const [bar, field, strip] = await Promise.all([
    background.boundingBox(),
    search.boundingBox(),
    tabs.boundingBox(),
  ]);
  if (!bar || !field || !strip) throw new Error('Missing search header geometry');
  expect(Math.abs(strip.x - bar.x)).toBeLessThanOrEqual(1);
  expect(Math.abs(strip.width - bar.width)).toBeLessThanOrEqual(1);
  expect(field.x).toBeGreaterThan(bar.x);
  expect(bar.y).toBeGreaterThanOrEqual(0);
  expect(bar.y).toBeLessThan(100);
  expect(field.y).toBeGreaterThanOrEqual(bar.y);
  expect(field.y + field.height).toBeLessThanOrEqual(strip.y);
  expect(strip.y + strip.height).toBeLessThanOrEqual(bar.y + bar.height + 1);
  expect(strip.y + strip.height).toBeLessThan(220);
  for (const row of [field, strip]) {
    expect(row.x).toBeGreaterThanOrEqual(bar.x - 1);
    expect(row.x + row.width).toBeLessThanOrEqual(bar.x + bar.width + 1);
  }
  return [bar.y, field.y, strip.y];
}

for (const width of [390, 1440]) {
  for (const colorScheme of ['light', 'dark'] as const) {
    test(`search header and tabs remain painted while scrolling at ${width}px in ${colorScheme}`, async ({
      page,
      candidate,
    }) => {
      await page.setViewportSize({ width, height: 800 });
      await page.emulateMedia({ colorScheme });
      await page.goto('/search?q=sticky');
      const search = page.getByPlaceholder('Search...', { exact: true });
      const tabs = page.getByRole('tablist');
      await expect(search).toHaveValue('sticky');
      await expect(page.getByText('Search for "sticky"', { exact: true })).toHaveCount(0);
      await expect(
        page.getByRole('button', { name: /Search sticky person 0/ }).first(),
      ).toBeVisible();
      await expect
        .poll(() => page.evaluate(() => document.documentElement.scrollHeight))
        .toBeGreaterThan(1600);
      const background = page.getByTestId('search-page-header-background');
      const initial = await measureHeader(background, search, tabs);
      await page.evaluate(() => window.scrollTo(0, 700));
      await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(500);
      expect(await measureHeader(background, search, tabs)).toEqual(initial);
      await tabs.getByRole('tab', { name: 'Users', exact: true }).click();
      await expect(tabs.getByRole('tab', { name: 'Users', exact: true })).toHaveAttribute(
        'aria-selected',
        'true',
      );
      await search.fill('refined');
      await expect(search).toHaveValue('refined');
      await expect(search).toBeFocused();
      const submitted = page.waitForRequest((request) => {
        const url = new URL(request.url());
        return url.pathname === '/profiles/search' && url.searchParams.get('query') === 'refined';
      });
      await search.press('Enter');
      await submitted;
      expect(candidate.scriptErrors).toEqual([]);
    });
  }
}

test('search header stays painted within the Deck column', async ({ page, candidate }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.addInitScript(() => {
    const sources = ['explore', 'trending', 'following', 'saved'];
    const ids = ['deck-custom', 'deck-1', 'deck-2', 'deck-3'];
    const state = {
      syncEnabled: false,
      order: ids,
      panels: Object.fromEntries(
        sources.map((source, index) => [
          ids[index],
          { source, width: 390, resizable: true, appearance: 'solid' },
        ]),
      ),
    };
    localStorage.setItem(
      'mention:deck:workspace',
      JSON.stringify({
        version: 1,
        state: { records: { anonymous: { state, base: null, revision: 0, dirty: false } } },
      }),
    );
  });
  await page.goto('/deck');
  const column = page.getByTestId('mention-shell-panels-deck-custom');
  await column.getByRole('button', { name: 'Search', exact: true }).click();
  const search = column.getByPlaceholder('Search...', { exact: true });
  await search.fill('sticky');
  await search.press('Enter');
  const tabs = column.getByRole('tablist');
  await expect(column.getByRole('button', { name: /Search sticky person 0/ })).toBeVisible();
  const viewport = column.locator('[data-bloom-screen-viewport="element"]');
  await expect(viewport).toHaveCount(1);
  const background = column.getByTestId('search-page-header-background');
  const initial = await measureHeader(background, search, tabs);
  await viewport.evaluate((element) => {
    element.scrollTop = 700;
  });
  await expect.poll(() => viewport.evaluate((element) => element.scrollTop)).toBeGreaterThan(500);
  expect(await measureHeader(background, search, tabs)).toEqual(initial);
  await tabs.getByRole('tab', { name: 'Users', exact: true }).click();
  await expect(tabs.getByRole('tab', { name: 'Users', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  expect(candidate.scriptErrors).toEqual([]);
});

test('starter pack results keep the same horizontal gutter as their panel', async ({
  page,
  candidate,
}) => {
  // Requiring the fixture serves the app from the candidate export. Without it
  // this test loaded whatever production served: the live bundle, whose API
  // calls only matched these routes while both named the same API host.
  expect(candidate.servedPaths).toBeDefined();
  await page.setViewportSize({ width: 390, height: 800 });
  await page.route(`${API_ORIGIN}/starter-packs?**`, (route) =>
    route.fulfill({
      json: {
        items: [{ id: 'gutter-pack', name: 'Gutter pack', memberCount: 3, useCount: 0 }],
        page: 1,
        totalPages: 1,
      },
    }),
  );
  await page.goto('/search?q=gutter');
  await page.getByRole('tab', { name: 'Starter Packs', exact: true }).click();
  const card = page.getByTestId('starterpack-gutter-pack');
  await expect(card).toBeVisible();
  const panel = page.getByTestId('mention-shell-panels-main');
  const [cardBox, panelBox] = await Promise.all([card.boundingBox(), panel.boundingBox()]);
  expect(cardBox).not.toBeNull();
  expect(panelBox).not.toBeNull();
  if (!cardBox || !panelBox) throw new Error('The pack or its panel has no bounds');
  expect(cardBox.x - panelBox.x).toBeGreaterThanOrEqual(10);
  expect(panelBox.x + panelBox.width - cardBox.x - cardBox.width).toBeGreaterThanOrEqual(10);
});
