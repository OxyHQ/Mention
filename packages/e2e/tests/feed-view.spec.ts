import { API_ORIGIN } from '../environment';
import { serveScrollableFeed } from '../fixtures/scrollableFeed';
import { expect, contractTest as test } from '../fixtures';

test('the Expo feed viewer preserves an encoded trend term and sort', async ({
  page,
  candidate,
}) => {
  const term = 'C++ & 東京';
  const descriptor = `trend|${term}|top`;
  const requested: string[] = [];
  await page.route(`${API_ORIGIN}/feed/mtn?**`, (route) => {
    const input = new URL(route.request().url()).searchParams.get('descriptor');
    if (input) requested.push(input);
    return route.fulfill({ json: { items: [], hasMore: false } });
  });
  // The Worker redirect is covered by shell-worker.test.mjs. Enter the target
  // directly so Chromium keeps serving every asset from the isolated candidate.
  await page.goto(`/feeds/view?descriptor=${encodeURIComponent(descriptor)}`);
  const final = new URL(page.url());
  expect(final.pathname).toBe('/feeds/view');
  expect(final.searchParams.getAll('descriptor')).toEqual([descriptor]);
  await expect(page.getByText(term, { exact: true }).first()).toBeVisible();
  await expect.poll(() => requested).toContain(descriptor);
  expect(candidate.scriptErrors).toEqual([]);
});

test('a limit on the first Home request waits for a manual refresh', async ({
  page,
  candidate,
}) => {
  await serveScrollableFeed(page, {
    id: '019e23ee-2d68-7000-8001-000000000079',
    username: 'home-author',
    name: { displayName: 'Home author' },
  });
  let reads = 0;
  let retry = false;
  await page.route(`${API_ORIGIN}/feed/mtn?**`, (route) => {
    if (new URL(route.request().url()).searchParams.get('descriptor') !== 'for_you') {
      return route.fallback();
    }
    reads++;
    if (retry) return route.fallback();
    return route.fulfill({
      status: 429,
      headers: { 'Retry-After': '11' },
      contentType: 'text/html',
      body: 'Too many requests, please try again later.',
    });
  });

  await page.goto('/');
  const notice = page.getByText('Please wait a moment before refreshing your feed.', {
    exact: true,
  });
  await expect(notice).toBeVisible();
  await expect(page.getByText(/No connection/)).toHaveCount(0);
  expect(reads).toBe(1);
  retry = true;
  await page.getByRole('button', { name: 'Try again', exact: true }).click();
  await expect(page.locator('[data-post-uri]').first()).toBeVisible();
  await expect(notice).toHaveCount(0);
  expect(reads).toBe(2);
  expect(candidate.scriptErrors).toEqual([]);
});
