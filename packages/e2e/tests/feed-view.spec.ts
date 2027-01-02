import { API_ORIGIN } from '../environment';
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
