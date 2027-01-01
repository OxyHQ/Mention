import { expect, contractTest as test } from '../fixtures';
import { APP_ORIGIN } from '../environment';
import { installReplySession } from '../fixtures/replySession';
import { arrangeVideoPost, POST_ID } from '../fixtures/videoPlayback';

for (const width of [390, 1440]) {
  test(`holding Send hands only the selected draft to Allo at ${width}px`, async ({
    page,
    context,
    candidate,
  }) => {
    await installReplySession(context);
    await arrangeVideoPost(page, 'mp4');
    await page.setViewportSize({ width, height: 844 });
    const drafts: string[] = [];
    await page.exposeFunction('captureDraft', (href: string) => {
      drafts.push(href);
    });
    await page.addInitScript(() => {
      window.open = (href) => {
        void (window as Window & { captureDraft?: (url: string) => void }).captureDraft?.(
          String(href),
        );
        return null;
      };
    });
    let reads = 0;
    const data = ['Avery', 'Bea', 'Carlo', 'Daria', 'Erin'].map((username) => ({
      id: username.toLowerCase(),
      type: 'local',
      username,
      name: { displayName: username },
    }));
    await page.route('**/users/account-flow-fixture-user/following**', (route) => {
      const headers = {
        'access-control-allow-origin': APP_ORIGIN,
        'access-control-allow-credentials': 'true',
        'access-control-allow-methods': 'GET,OPTIONS',
        'access-control-allow-headers': '*',
      };
      if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
      expect(route.request().method()).toBe('GET');
      reads++;
      return route.fulfill({
        headers,
        json: { data, pagination: { total: data.length, hasMore: false } },
      });
    });

    await page.goto(`/p/${POST_ID}`);
    const send = page
      .getByTestId('post-screen')
      .getByRole('button', { name: 'Send in Allo', exact: true })
      .first();
    await expect(send).toHaveAttribute('aria-haspopup', 'dialog');
    await send.scrollIntoViewIfNeeded();
    await send.hover();
    expect(reads).toBe(0);
    await page.mouse.down();
    const picker = page.getByRole('dialog', { name: 'Send in Allo' });
    const friend = picker.getByRole('button', { name: 'Carlo' });
    await expect(friend).toBeVisible();
    await expect(picker.getByRole('button')).toHaveCount(4);
    expect(reads).toBe(1);
    expect(drafts).toHaveLength(0);
    const box = await picker.boundingBox();
    if (!box) throw new Error('Missing quick send row');
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(width);
    await page.mouse.up();
    await page.keyboard.press('Escape');
    await expect(picker).toHaveCount(0);
    expect(drafts).toHaveLength(0);
    await send.press('Shift+F10');
    await friend.click();
    await expect(picker).toHaveCount(0);
    const message = encodeURIComponent(`https://mention.org/p/${POST_ID}`);
    await expect.poll(() => drafts).toEqual([`https://allo.you/c/carlo?text=${message}`]);
    await send.hover();
    await page.mouse.down();
    const next = picker.getByRole('button', { name: 'Bea' });
    await expect(next).toBeVisible();
    await expect(picker.getByRole('button').first()).toHaveAccessibleName('Carlo');
    await next.hover();
    await page.mouse.up();
    await expect(picker).toHaveCount(0);
    const direct = [
      `https://allo.you/c/carlo?text=${message}`,
      `https://allo.you/c/bea?text=${message}`,
    ];
    await expect.poll(() => drafts).toEqual(direct);
    await send.click();
    await expect.poll(() => drafts).toEqual([...direct, `https://allo.you/share?text=${message}`]);
    expect(candidate.scriptErrors).toEqual([]);
  });
}
