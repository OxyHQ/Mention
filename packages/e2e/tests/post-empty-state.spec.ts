import { expect, contractTest as test } from '../fixtures';

test('a missing post uses the shared illustrated empty state', async ({ page, candidate }) => {
  const postId = 'c0bfaae7-e8b7-4e64-9e97-2d344603a8e1';
  await page.route(
    (url) => new RegExp(`^/(?:feed/item|posts)/${postId}$`).test(url.pathname),
    (route) => route.fulfill({ status: 404, json: { message: 'Post not found' } }),
  );
  await page.route('**/feed/mtn?**', (route) =>
    route.fulfill({ json: { items: [], hasMore: false } }),
  );
  await page.goto(`/p/${postId}`);

  const state = page.getByTestId('post-not-found');
  await expect(state.getByText('Post not found', { exact: true })).toBeVisible();
  await expect(state.getByRole('button', { name: 'Go Back' })).toBeVisible();
  await expect(state.locator('svg').first()).toBeVisible();
  expect(candidate.scriptErrors).toEqual([]);
});
