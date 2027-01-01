import type { Page } from '@playwright/test';
import { API_ORIGIN } from '../environment';
import { contractTest as test, expect } from '../fixtures';
import { installReplySession } from '../fixtures/replySession';
import { scrollableFeedRows } from '../fixtures/scrollableFeed';

const original = scrollableFeedRows({
  id: 'follow-c',
  username: 'follow-c',
  name: { displayName: 'Original author' },
}).slice(0, 18);
const arrived = ['follow-a', 'follow-b'].map((id, index) => ({
  ...original[index],
  id: `019e23ee-2d68-7000-8100-00000000000${index}`,
  user: {
    id,
    username: id,
    name: { displayName: id },
    avatar: `https://media.mention.earth/${id}/avatar.svg`,
  },
  content: { text: `Incoming post from ${id}` },
  metadata: { ...original[index].metadata, createdAt: `2026-10-01T12:0${2 - index}:00Z` },
}));

async function serveFollowing(page: Page) {
  await installReplySession(page.context());
  await page.route('**/feed/preferences', (route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    const savedFeeds = ['for_you', 'following'].map((key, order) => ({
      key,
      descriptor: key,
      pinned: true,
      order,
    }));
    return route.fulfill({ json: { savedFeeds } });
  });
  await page.route('https://media.mention.earth/follow-*/avatar.svg', (route) => {
    const color = route.request().url().includes('follow-a') ? '#9132a8' : '#387556';
    return route.fulfill({
      contentType: 'image/svg+xml',
      headers: { 'access-control-allow-origin': '*' },
      body: `<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><circle cx="16" cy="16" r="16" fill="${color}"/></svg>`,
    });
  });
  let published = false;
  let reads = 0;
  await page.route('**/feed/mtn?**', (route) => {
    const request = route.request();
    if (
      request.method() !== 'GET' ||
      new URL(request.url()).searchParams.get('descriptor') !== 'following'
    )
      return route.fallback();
    // Respond immediately, including on tap. New measurements can otherwise arrive
    // only after an interrupted scroll animation would already have finished.
    if (published) reads++;
    return route.fulfill({
      json: { items: published ? [...arrived, ...original] : original, hasMore: false },
    });
  });

  // Only a signal goes over the socket. The viewer's own HTTP response owns both authors.
  let notify: (() => void) | undefined;
  await page.routeWebSocket(
    (url) => url.host === new URL(API_ORIGIN).host && url.pathname === '/socket.io/',
    (socket) => {
      socket.send(
        '0{"sid":"fixture","upgrades":[],"pingInterval":120000,"pingTimeout":20000,"maxPayload":1000000}',
      );
      socket.onMessage((message) => {
        if (typeof message !== 'string') return;
        if (message === '40' || message.startsWith('40{'))
          socket.send('40{"sid":"following-fixture"}');
        if (!message.startsWith('42[')) return;
        const [event, data] = JSON.parse(message.slice(2));
        if (event === 'joinFeed' && data?.feedType === 'following') {
          notify = () => socket.send('42["feed:updated",{"type":"following"}]');
        }
      });
    },
  );
  return {
    reads: () => reads,
    async publish() {
      await expect.poll(() => Boolean(notify), 'Subscribed to Following').toBe(true);
      published = true;
      notify?.();
      // Cover the one-minute probe interval plus jitter without a minute of wall time.
      await page.clock.fastForward(66_000);
    },
  };
}

function readingPosition(page: Page) {
  return page.locator('[data-post-uri]').evaluateAll((rows) => {
    const row = rows.find((item) => {
      const rect = item.getBoundingClientRect();
      return rect.top > 200 && rect.top < innerHeight - 125;
    });
    if (!row) throw new Error('No visible feed row at the reading position');
    return { id: row.getAttribute('data-post-uri'), top: row.getBoundingClientRect().top, scrollY };
  });
}

for (const width of [390, 1440]) {
  test.describe(`Following at ${width}px`, () => {
    const touch = width === 390;
    test.use({ hasTouch: touch, isMobile: touch, viewport: { width, height: 844 } });
    for (const collapsed of [false, true]) {
      test(`Waits to reveal two new posts with tabs ${collapsed ? 'hidden' : 'visible'}`, async ({
        page,
        candidate,
      }) => {
        await page.clock.install();
        const feed = await serveFollowing(page);
        await page.goto('/');
        const tabs = page.getByTestId('mention-home-feed-tabs');
        const pill = page.getByTestId('new-posts');
        await tabs.getByText('Following', { exact: true }).click();
        await expect(page.getByText('Feed geometry row 1').first()).toBeVisible();
        if (collapsed) {
          await page.getByTestId('mention-home-mark').click();
          await expect(tabs).toBeHidden();
        }
        await page.mouse.move(width / 2, 350);
        await page.mouse.wheel(0, 640);
        await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(500);
        const before = await readingPosition(page);
        await expect(pill).toBeHidden();
        await feed.publish();
        await expect(pill).toBeInViewport({ ratio: 1 });
        await expect(pill).toHaveAccessibleName('2 new posts');
        await expect(pill).toHaveText('2 new posts');
        await expect
          .poll(() =>
            pill.locator('img').evaluateAll((images) =>
              images
                .filter(
                  (image) =>
                    image instanceof HTMLImageElement &&
                    image.naturalWidth > 0 &&
                    image.getBoundingClientRect().width > 0,
                )
                .map((image) => image.getAttribute('src'))
                .sort(),
            ),
          )
          .toEqual(arrived.map((post) => post.user.avatar));
        const edge = collapsed ? page.getByTestId('mention-home-header-bar') : tabs;
        const [header, button] = await Promise.all([edge.boundingBox(), pill.boundingBox()]);
        if (!header || !button) throw new Error('Missing feed header or new posts action');
        const gap = button.y - (header.y + header.height);
        expect(gap).toBeGreaterThanOrEqual(0);
        expect(gap).toBeLessThan(button.height);
        expect(button.x + button.width / 2).toBeCloseTo(header.x + header.width / 2, 0);
        expect(await readingPosition(page)).toEqual(before);
        expect(feed.reads()).toBe(1);
        await expect(page.getByText(/Incoming post from/)).toHaveCount(0);

        if (touch) await pill.tap();
        else await pill.click();
        await expect(pill).toBeHidden();
        for (const post of arrived)
          await expect(page.getByText(post.content.text)).toBeInViewport();
        await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);
        expect(feed.reads()).toBe(2);
        expect(candidate.scriptErrors).toEqual([]);
      });
    }
  });
}
