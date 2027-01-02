/**
 * All three persistent layouts are in the web entry. Cold boot must reuse its
 * preload once, with no later requests for the root, app or tabs layouts.
 */

import { expect, test } from '../fixtures';

const SHELL_SCRIPT = /\/_expo\/static\/js\/web\/(?:entry|_layout)-[0-9a-f]{32}\.js$/;

test('cold boot reuses the preloaded app shell without fetching more layouts', async ({
  page,
  candidate,
}) => {
  const layoutRequests: string[] = [];
  page.on('request', (request) => {
    if (SHELL_SCRIPT.test(new URL(request.url()).pathname)) layoutRequests.push(request.url());
  });

  await page.goto('/');
  await expect(page.locator('[data-post-uri]').first()).toBeVisible();

  const preloads = await page
    .locator('head link[rel="preload"][as="script"][data-route-layout]')
    .evaluateAll((links) =>
      links.map((link) => ({
        href: (link as HTMLLinkElement).href,
        crossOrigin: (link as HTMLLinkElement).crossOrigin,
      })),
    );
  expect(preloads).toHaveLength(1);
  expect(preloads[0].href).toMatch(/\/entry-[0-9a-f]{32}\.js$/);

  const entries = await page.evaluate(() =>
    performance
      .getEntriesByType('resource')
      .filter((entry) => /\/(?:entry|_layout)-[0-9a-f]{32}\.js$/.test(new URL(entry.name).pathname))
      .map((entry) => ({
        url: entry.name,
        initiator: (entry as PerformanceResourceTiming).initiatorType,
      })),
  );

  expect(
    [...new Set(layoutRequests)].sort(),
    'the page must request exactly the preloaded layouts',
  ).toEqual(preloads.map((preload) => preload.href).sort());
  for (const preload of preloads) {
    expect(
      preload.crossOrigin,
      'Expo uses a plain <script src>; only a no-cors preload is reused',
    ).toBeNull();
    expect(
      layoutRequests.filter((url) => url === preload.href),
      `${preload.href} must be requested exactly once; twice means the preload was not reused`,
    ).toHaveLength(1);
    expect(entries.filter((entry) => entry.url === preload.href)).toEqual([
      { url: preload.href, initiator: 'link' },
    ]);
  }

  expect(candidate.scriptErrors).toEqual([]);
});
