import { contractTest as test, expect } from '../fixtures';

test('guests can reach New Post above the account controls in a short sidebar', async ({
  page,
  candidate,
}) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto('/chat');
  const sidebar = page.getByRole('complementary', { name: 'Sidebar', exact: true });
  const compose = sidebar.getByTestId('sidebar-primary-action');
  const signup = sidebar.getByTestId('sidebar-create-account');
  await expect(signup).toBeVisible();
  for (const height of [720, 580, 900]) {
    await page.setViewportSize({ width: 1280, height });
    await expect(compose).toBeInViewport({ ratio: 1 });
    await expect(signup).toBeInViewport({ ratio: 1 });
    await expect
      .poll(async () => {
        const [button, account] = await Promise.all([compose.boundingBox(), signup.boundingBox()]);
        return button && account ? account.y - (button.y + button.height) : -1;
      })
      .toBeGreaterThan(0);
  }
  expect(candidate.scriptErrors).toEqual([]);
});
