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

test('Guest Home keeps search and the floating QR usable through the last context link', async ({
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
  await expect(qr).toBeInViewport({ ratio: 1 });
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
  await expect(panel.getByTestId('get-the-app-qr')).toHaveCount(0);
  const corner = await bounds(qr);
  const field = await bounds(search);
  const end = await bounds(last);
  expect(rail.y).toBeGreaterThanOrEqual(0);
  expect(rail.y).toBeLessThan(16);
  expect
    .soft(rail.height, 'The QR should float over a full-height panel')
    .toBeCloseTo(viewport.height - 2 * rail.y, 0);
  expect(corner.x).toBeLessThan(rail.x + rail.width);
  expect(field.y).toBeGreaterThanOrEqual(rail.y);

  const checkPinned = async () => {
    expect(await bounds(panel)).toEqual(rail);
    expect
      .soft(await bounds(search), 'Search must stay pinned for the whole scroll')
      .toEqual(field);
    expect(await receivesPointer(search, true)).toBe(true);
    expect(await bounds(qr)).toEqual(corner);
    expect(await receivesPointer(qr)).toBe(true);
    expect(await page.evaluate(() => window.scrollY)).toBe(0);
  };

  await checkPinned();
  await page.mouse.move(rail.x + rail.width / 4, rail.y + rail.height / 2);
  await page.mouse.wheel(0, 150);
  await expect.poll(async () => (await bounds(last)).y).toBeLessThan(end.y - 100);
  await checkPinned();

  await page.mouse.wheel(0, end.y);
  await expect(last).toBeInViewport({ ratio: 1 });
  await expect
    .poll(async () => {
      const footer = await bounds(last);
      return footer.y + footer.height;
    })
    // Just the byline and its normal bottom padding follow the last link.
    // Reserving the floating prompt's height would leave a blank scroll tail.
    .toBeGreaterThan(rail.y + rail.height - 48);
  expect(await receivesPointer(last)).toBe(true);
  await last.click({ trial: true });
  await checkPinned();

  // Opening the larger code must not rebuild the column or lose its scroll position.
  const beforeDialog = await bounds(last);
  const dialog = page.getByTestId('get-the-app-dialog');
  await qr.focus();
  await page.keyboard.press('Enter');
  await expect(dialog).toBeVisible();
  const action = page.getByTestId(/^get-the-app-action-(share|install)$/);
  await expect(action).toBeInViewport({ ratio: 1 });
  await page.keyboard.press('Escape');
  await expect(dialog).not.toBeVisible();
  await expect.poll(() => bounds(last)).toEqual(beforeDialog);
  await checkPinned();

  await page.mouse.click(field.x + field.width / 2, field.y + 2);
  await expect(search).toBeFocused();
  expect(candidate.scriptErrors).toEqual([]);

  // A window with a margin beside the panel keeps the code in its corner.
  await page.setViewportSize({ width: 1680, height: viewport.height });
  await expect(panel.getByTestId('get-the-app-qr')).toHaveCount(0);
  await expect(qr).toBeInViewport({ ratio: 1 });
  const wide = await bounds(panel);
  await expect.poll(async () => (await bounds(qr)).x).toBeGreaterThanOrEqual(wide.x + wide.width);
  await page.mouse.move(wide.x + 32, wide.y + 200);
  await page.mouse.wheel(0, 2400);
  await expect
    .poll(async () => {
      const link = await bounds(last);
      return wide.y + wide.height - link.y - link.height;
    })
    .toBeLessThan(48);

  await page.setViewportSize({ width: 390, height: 844 });
  await expect(qr).toHaveCount(0);
  await expect(candidate.scriptErrors).toEqual([]);
});
