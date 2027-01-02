import type { Locator } from '@playwright/test';
import { expect, contractTest as test } from '../fixtures';
import { serveScrollableFeed } from '../fixtures/scrollableFeed';
import { API_ORIGIN } from '../environment';

async function bounds(target: Locator) {
  const rect = await target.boundingBox();
  if (!rect) throw new Error('Missing Home panel geometry');
  return rect;
}

// A trial click may scroll a covered target into view. Hit-test the painted
// position first, including the top of the input where clipping first shows.
const receivesPointer = (target: Locator, top = false) =>
  target.evaluate((node, checkTop) => {
    const { x, y, width, height } = node.getBoundingClientRect();
    return node.contains(document.elementFromPoint(x + width / 2, y + (checkTop ? 2 : height / 2)));
  }, top);

test('Guest Home keeps search pinned and ends its panel with the app QR, clear of every name', async ({
  page,
  candidate,
}) => {
  const viewport = { width: 1440, height: 650 };
  await page.setViewportSize(viewport);
  const recommendations = Array.from({ length: 5 }, (_, i) => ({
    id: `019e23ee-2d68-7000-8000-${String(401 + i).padStart(12, '0')}`,
    username: `panelreader${i}`,
    name: { displayName: `Panel reader ${i + 1}` },
  }));
  const trending = Array.from({ length: 5 }, (_, i) => ({
    name: `panel-topic-${i + 1}`,
    displayName: `Panel topic ${i + 1}`,
    type: 'topic',
    volume: 24,
    rank: i + 1,
  }));
  await serveScrollableFeed(page, recommendations[0]);
  await page.route(
    (url) => url.origin === API_ORIGIN && url.pathname === '/trending',
    (route) => route.fulfill({ json: { trending, count: trending.length } }),
  );
  await page.route(
    (url) => url.origin === API_ORIGIN && url.pathname === '/recommendations',
    (route) => route.fulfill({ json: { recommendations, hasMore: false } }),
  );
  await page.goto('/');
  const panel = page.getByTestId('mention-shell-panels-context');
  const search = panel.getByPlaceholder('Search Mention', { exact: true });
  const qr = page.getByTestId('get-the-app-qr');
  const last = panel.getByText('CrowdSource', { exact: true });
  await expect(qr).toBeVisible();
  // One code, in the panel's own flow: floating, it covered the accounts' names.
  await expect(panel.getByTestId('get-the-app-qr')).toHaveCount(1);
  await expect(last).toBeVisible();
  await expect(panel.getByText('Panel topic 5', { exact: true })).toBeVisible();
  await expect(panel.getByText('Panel reader 5', { exact: true })).toBeVisible();
  await expect(page.getByText('Feed geometry row 1', { exact: false }).first()).toBeVisible();
  await expect(search).toBeVisible();
  await expect(page.getByTestId('sign-in-banner').filter({ visible: true })).toBeVisible();
  await expect(last).not.toBeInViewport();
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollHeight))
    .toBeGreaterThan(viewport.height * 2);

  const rail = await bounds(panel);
  const code = await bounds(qr);
  const field = await bounds(search);
  const end = await bounds(last);
  expect(rail.y).toBeGreaterThanOrEqual(0);
  expect(rail.y).toBeLessThan(16);
  expect
    .soft(rail.height, 'The panel should use the full height')
    .toBeCloseTo(viewport.height - 2 * rail.y, 0);
  expect(code.y).toBeGreaterThanOrEqual(end.y + end.height);
  expect(field.y).toBeGreaterThanOrEqual(rail.y);

  const checkPinned = async () => {
    expect(await bounds(panel)).toEqual(rail);
    expect
      .soft(await bounds(search), 'Search must stay pinned for the whole scroll')
      .toEqual(field);
    expect(await receivesPointer(search, true)).toBe(true);
    expect(await page.evaluate(() => window.scrollY)).toBe(0);
  };

  await checkPinned();
  await page.mouse.move(rail.x + rail.width / 4, rail.y + rail.height / 2);
  await page.mouse.wheel(0, 150);
  await expect.poll(async () => (await bounds(last)).y).toBeLessThan(end.y - 100);
  await checkPinned();

  await page.mouse.wheel(0, code.y + code.height);
  for (const target of [last, qr]) {
    await expect(target).toBeInViewport({ ratio: 1 });
    expect(await receivesPointer(target)).toBe(true);
  }
  await last.click({ trial: true });
  await checkPinned();

  await page.mouse.click(field.x + field.width / 2, field.y + 2);
  await expect(search).toBeFocused();
  expect(candidate.scriptErrors).toEqual([]);

  // A window with a margin beside the panel keeps the code in its corner.
  await page.setViewportSize({ width: 1680, height: 900 });
  await expect(panel.getByTestId('get-the-app-qr')).toHaveCount(0);
  await expect(qr).toBeInViewport({ ratio: 1 });
  const wide = await bounds(panel);
  await expect.poll(async () => (await bounds(qr)).x).toBeGreaterThanOrEqual(wide.x + wide.width);
});
