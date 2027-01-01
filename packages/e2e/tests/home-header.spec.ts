import { contractTest as test, expect } from '../fixtures';
import { serveScrollableFeed } from '../fixtures/scrollableFeed';

for (const width of [355, 1440]) {
  test(`Home keeps the mark centered and switches from tabs to a scroll fade at ${width}px`, async ({
    page,
    candidate,
  }) => {
    await page.setViewportSize({ width, height: 790 });
    await serveScrollableFeed(page, {
      id: '019e23ee-2d68-7000-8001-000000000079',
      username: 'home-author',
      name: { displayName: 'Home author' },
    });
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
