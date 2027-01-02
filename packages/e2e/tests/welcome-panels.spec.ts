import type { Locator } from '@playwright/test';
import { API_ORIGIN } from '../environment';
import { contractTest as test, expect } from '../fixtures';
import { serveScrollableFeed } from '../fixtures/scrollableFeed';
import { scrollSettled } from '../scrollSettled';

async function column(panel: Locator) {
  return panel.evaluate((node) => {
    const { x, width } = node.getBoundingClientRect();
    return { x, width };
  });
}

for (const width of [990, 1440]) {
  test(`Welcome replaces the widgets at ${width}px, keeps its step on mobile and returns to the same post`, async ({
    page,
    candidate,
  }) => {
    await serveScrollableFeed(page, {
      id: '019e23ee-2d68-7000-8000-000000000550',
      username: 'panel-reader',
      name: { displayName: 'Panel reader' },
    });
    await page.route(
      (url) => url.origin === API_ORIGIN && url.pathname === '/topics/categories',
      (route) =>
        route.fulfill({
          json: { topics: [{ slug: 'photography', displayName: 'Photography' }] },
        }),
    );
    await page.route(
      (url) => url.origin === API_ORIGIN && url.pathname === '/starter-packs',
      (route) => route.fulfill({ json: { items: [], total: 0 } }),
    );
    const main = page.getByTestId('mention-shell-panels-main');
    const widgets = page.getByTestId('mention-shell-panels-context');
    const welcome = page.getByTestId('mention-shell-panels-route:welcome');
    const search = widgets.getByPlaceholder('Search Mention', { exact: true });
    const firstPost = main.getByText(/^Feed geometry row 1\b/);
    const columns = (side: Locator) => Promise.all([column(main), column(side)]);
    const resize = async (pixels: number) => {
      await page.setViewportSize({ width: pixels, height: 900 });
      await scrollSettled(page);
    };

    await page.setViewportSize({ width, height: 900 });
    await page.goto('/');
    await expect(firstPost).toBeInViewport();
    await expect(search).toBeVisible();
    const desktop = await columns(widgets);

    await page.goto('/welcome?preview=1');
    await expect(welcome.getByRole('heading', { name: 'What are you into?' })).toBeVisible();
    await expect(welcome.getByText('Photography', { exact: true })).toBeVisible();
    await expect(firstPost).toBeInViewport();
    await expect(widgets).toHaveCount(0);
    await expect.poll(() => columns(welcome)).toEqual(desktop);
    await welcome.getByRole('button', { name: 'Skip', exact: true }).click();
    const people = welcome.getByRole('heading', { name: 'Find people to follow' });
    await expect(people).toBeVisible();

    for (const narrow of [989, 390]) {
      await resize(narrow);
      await expect(main).toHaveCount(0);
      await expect(widgets).toHaveCount(0);
      await expect(people).toBeInViewport();
      await expect(welcome).toHaveCount(1);
    }
    await expect.poll(() => column(welcome)).toEqual({ x: 0, width: 390 });

    await resize(width);
    await expect(people).toBeInViewport();
    await expect(firstPost).toBeInViewport();
    await expect(widgets).toHaveCount(0);
    await expect.poll(() => columns(welcome)).toEqual(desktop);

    // Welcome scrolls the panel. Home scrolls the document. Compare the visible
    // post, since identical scrollTop values on different owners can still jump.
    const [feed] = desktop;
    await page.mouse.move(feed.x + feed.width / 2, 420);
    await page.mouse.wheel(0, 2160);
    await expect(firstPost).not.toBeInViewport();
    await scrollSettled(page);
    const anchor = await main.getByText(/^Feed geometry row \d+/).evaluateAll((rows) => {
      for (const row of rows) {
        const { y } = row.getBoundingClientRect();
        if (y > innerHeight / 4 && y < innerHeight * 0.65) return { text: row.textContent, y };
      }
    });
    if (!anchor?.text) throw new Error('Expected a feed post near the center of the viewport');
    await welcome.getByRole('button', { name: 'Not now', exact: true }).click();
    await expect(page).toHaveURL('/');
    await expect(welcome).toHaveCount(0);
    await expect(search).toBeVisible();
    await expect.poll(() => columns(widgets)).toEqual(desktop);
    const restored = main.getByText(anchor.text, { exact: true });
    await expect(restored).toBeInViewport();
    await scrollSettled(page);
    await expect.poll(async () => (await restored.boundingBox())?.y).toBeCloseTo(anchor.y, 0);
    expect(candidate.scriptErrors).toEqual([]);
  });
}
