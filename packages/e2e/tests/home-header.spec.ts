import { contractTest as test, expect } from '../fixtures';
import { serveScrollableFeed } from '../fixtures/scrollableFeed';

test.beforeEach(async ({ page }) => {
  await serveScrollableFeed(page, {
    id: '019e23ee-2d68-7000-8001-000000000079',
    username: 'home-author',
    name: { displayName: 'Home author' },
  });
});

for (const width of [355, 1440]) {
  test(`Home keeps the mark centered and switches from tabs to a scroll fade at ${width}px`, async ({
    page,
    candidate,
  }) => {
    await page.setViewportSize({ width, height: 790 });
    await page.goto('/');
    const mark = page.getByTestId('mention-home-mark');
    const bar = page.getByTestId('mention-home-header-bar');
    const fill = page.getByTestId('mention-home-header-docked-fill');
    const fade = page.getByTestId('mention-home-header-scrim');
    const tabs = page.getByTestId('mention-home-feed-tabs');
    const banner = page.getByTestId('sign-in-banner').filter({ visible: true });
    await expect(page.getByText('Feed geometry row 1', { exact: false }).first()).toBeVisible();
    await expect(tabs).toBeVisible();
    await expect(fill).toHaveCSS('opacity', '1');
    await expect(fade).toHaveCSS('opacity', '0');
    await expect(banner).toBeVisible();

    const alignment = async () => {
      const [button, toolbar] = await Promise.all([mark.boundingBox(), bar.boundingBox()]);
      if (!button || !toolbar) return Infinity;
      return Math.abs(button.x + button.width / 2 - toolbar.x - toolbar.width / 2);
    };
    await expect.poll(alignment).toBeLessThanOrEqual(1);
    const top = (await mark.boundingBox())?.y;
    await mark.click();
    await expect(tabs).toBeHidden();
    await expect(fill).toHaveCSS('opacity', '0');

    // Preferences must survive a fresh page, including the undocked toolbar.
    await page.reload();
    await expect(page.getByText('Feed geometry row 1').first()).toBeVisible();
    await expect(mark).toBeVisible();
    await expect(tabs).toBeHidden();
    await expect(fill).toHaveCSS('opacity', '0');
    await expect(fade).toHaveCSS('opacity', '0');
    await page.mouse.move(width / 2, 350);
    await page.mouse.wheel(0, 480);
    await expect(fade).toHaveCSS('opacity', '1');
    await expect.poll(alignment).toBeLessThanOrEqual(1);
    await expect.poll(async () => (await mark.boundingBox())?.y).toBe(top);

    // Away from the top the first tap scrolls back, the next restores the strip.
    await mark.click();
    await expect(fade).toHaveCSS('opacity', '0');
    await expect(tabs).toBeHidden();
    await mark.click();
    await expect(tabs).toBeVisible();
    await expect(fill).toHaveCSS('opacity', '1');
    expect(candidate.scriptErrors).toEqual([]);
  });
}

test('keyboard visitors can open both sign-up policies without losing Home', async ({
  page,
  context,
  candidate,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await context.route('https://oxy.so/transparency/legal/**', (route) =>
    route.fulfill({ contentType: 'text/html', body: '<p>Policy</p>' }),
  );
  await page.goto('/');
  const banner = page.getByTestId('sign-in-banner').filter({ visible: true });
  const terms = banner.getByRole('link', { name: 'Terms of Service' });
  const privacy = banner.getByRole('link', { name: 'Privacy Policy' });
  await terms.focus();
  for (const [link, path] of [
    [terms, 'terms/#section-24'],
    [privacy, 'privacy/#section-11'],
  ] as const) {
    await expect(link).toBeFocused();
    const url = `https://oxy.so/transparency/legal/${path}`;
    await expect(link).toHaveAttribute('href', url);
    const popup = page.waitForEvent('popup');
    await page.keyboard.press('Enter');
    const policy = await popup;
    await expect(policy).toHaveURL(url);
    expect(await policy.evaluate(() => window.opener === null)).toBe(true);
    await policy.close();
    if (link === terms) await page.keyboard.press('Tab');
  }
  await expect(page.getByTestId('mention-home-header-bar')).toBeVisible();
  expect(candidate.scriptErrors).toEqual([]);
});
