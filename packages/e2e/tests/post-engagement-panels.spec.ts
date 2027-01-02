import type { Locator, Page } from '@playwright/test';
import { expect, test } from '../fixtures';

const post = {
  id: '019e23ee-2d68-7000-8000-000000000011',
  user: {
    id: '019e23ee-2d68-7000-8000-000000000012',
    username: 'panel-author',
    name: { displayName: 'Panel author' },
  },
  authors: [],
  content: { text: 'Read this post while browsing its likes.' },
  attachments: {},
  metadata: {
    visibility: 'public',
    createdAt: '2026-10-01T12:00:00.000Z',
    updatedAt: '2026-10-01T12:00:00.000Z',
  },
  engagement: { likes: 80, boosts: 2, replies: 0 },
  viewerState: {
    isOwner: false,
    isCollaborator: false,
    isLiked: false,
    isBoosted: false,
    isSaved: false,
  },
  permissions: { canReply: true, canDelete: false, canPin: false, canViewSources: false },
};

// This is a layout contract. Both page content and every list page are owned fixtures.
test.beforeEach(async ({ page }) => {
  await page.route('**/feed/mtn?**', (route) =>
    route.fulfill({ json: { items: [post], hasMore: false } }),
  );
  await page.route(`**/feed/item/${post.id}`, (route) => route.fulfill({ json: post }));
  await page.route('**/feed/thread-continuations/**', (route) =>
    route.fulfill({ json: { items: [] } }),
  );
  await page.route('**/feed/replies/**', (route) =>
    route.fulfill({ json: { items: [], hasMore: false } }),
  );
  await page.route(`**/posts/${post.id}/likes?**`, (route) =>
    route.fulfill({
      json: {
        users: Array.from({ length: 80 }, (_, index) => ({
          id: `engager-${index}`,
          username: `reader-${index}`,
          name: { displayName: `Reader ${index}` },
        })),
        hasMore: false,
        totalCount: 80,
      },
    }),
  );
});

test('likes split the post bounds, scroll independently and close without remounting the post', async ({
  page,
  candidate,
}) => {
  await page.goto(`/p/${post.id}`);
  const group = page.getByTestId('mention-shell-panels-main');
  const content = page.getByTestId('mention-shell-panels-main-content');
  const screen = content.getByTestId('post-screen');
  await expect(screen).toBeVisible();
  await screen.evaluate((node) => node.setAttribute('data-original-post', 'true'));
  await content.getByText('likes', { exact: true }).click();
  const likes = page.getByTestId('mention-shell-panels-main-engagement');
  await expect(likes.getByRole('heading', { name: 'Likes', exact: true })).toBeVisible();
  await expect(screen).toHaveAttribute('data-original-post', 'true');
  await expect
    .poll(async () => {
      const top = await content.boundingBox();
      const bottom = await likes.boundingBox();
      if (!top || !bottom) return false;
      return (
        Math.abs(top.height - bottom.height) <= 2 &&
        Math.abs(bottom.y - top.y - top.height - 8) <= 1 &&
        bottom.y + bottom.height <= 900
      );
    })
    .toBe(true);
  const postOwner = screen.locator('[data-bloom-screen-viewport="element"]');
  const listOwner = likes.locator('[data-bloom-screen-viewport="element"]');
  await expect(listOwner).toHaveCount(1);
  const postOffset = await postOwner.evaluate((node) => node.scrollTop);
  await listOwner.hover();
  await page.mouse.wheel(0, 350);
  await expect.poll(() => listOwner.evaluate((node) => node.scrollTop)).toBeGreaterThan(0);
  expect(await postOwner.evaluate((node) => node.scrollTop)).toBe(postOffset);
  const divider = group.getByRole('separator').first();
  await divider.focus();
  const before = await content.boundingBox();
  await divider.press('ArrowUp');
  await expect
    .poll(async () => (await content.boundingBox())?.height ?? 0)
    .toBeLessThan(before?.height ?? 0);
  const topStop = await divider.boundingBox();
  if (!topStop) throw new Error('Split divider has no pointer target');
  await page.mouse.move(topStop.x + topStop.width / 2, topStop.y + topStop.height / 2);
  await page.mouse.down();
  await page.mouse.move(topStop.x + topStop.width / 2, 10, { steps: 10 });
  await page.mouse.up();
  await expect.poll(async () => (await content.boundingBox())?.height ?? 0).toBeCloseTo(368, 0);
  const bottomStop = await divider.boundingBox();
  if (!bottomStop) throw new Error('Split divider disappeared after resizing');
  await page.mouse.move(bottomStop.x + bottomStop.width / 2, bottomStop.y + bottomStop.height / 2);
  await page.mouse.down();
  await page.mouse.move(bottomStop.x + bottomStop.width / 2, 890, { steps: 10 });
  await page.mouse.up();
  await expect.poll(async () => (await likes.boundingBox())?.height ?? 0).toBeCloseTo(128, 0);
  const closeFromMinimum = await divider.boundingBox();
  if (!closeFromMinimum) throw new Error('Split divider disappeared before closing');
  await page.mouse.move(
    closeFromMinimum.x + closeFromMinimum.width / 2,
    closeFromMinimum.y + closeFromMinimum.height / 2,
  );
  await page.mouse.down();
  await page.mouse.move(closeFromMinimum.x + closeFromMinimum.width / 2, 10, { steps: 10 });
  await page.mouse.up();
  await expect.poll(async () => (await content.boundingBox())?.height ?? 0).toBeCloseTo(368, 0);
  const closingFrames = likes.evaluate(
    (panel) =>
      new Promise<number[]>((resolve) => {
        const positions: number[] = [];
        const started = performance.now();
        const sample = (time: number) => {
          const box = panel.getBoundingClientRect();
          if (box.width > 1 && box.height > 1) positions.push(box.x);
          if (time - started < 700) requestAnimationFrame(sample);
          else resolve(positions);
        };
        requestAnimationFrame(sample);
      }),
  );
  await likes.getByRole('button', { name: 'Close', exact: true }).click();
  const horizontalPositions = await closingFrames;
  expect(horizontalPositions.every((x) => Math.abs(x - (before?.x ?? 0)) <= 1)).toBe(true);
  await expect(likes).toBeHidden();
  await expect(likes).toHaveAttribute('aria-hidden', 'true');
  await expect(likes.getByRole('heading', { name: 'Likes', exact: true })).toHaveCount(0);
  await expect(screen).toHaveAttribute('data-original-post', 'true');
  await expect(postOwner).toHaveCount(0);
  await expect.poll(async () => (await content.boundingBox())?.height ?? 0).toBeGreaterThan(850);
  await expect
    .poll(async () => (await content.boundingBox())?.height ?? 0)
    .toBeCloseTo((await group.boundingBox())?.height ?? 0, 0);
  await screen.getByText('likes', { exact: true }).click();
  await expect(likes.getByRole('heading', { name: 'Likes', exact: true })).toBeVisible();
  const closeTimeline = await samplePanelTransition(
    likes.getByRole('button', { name: 'Close', exact: true }),
    'height',
  );
  await test.info().attach('split-close-timeline', {
    body: JSON.stringify(closeTimeline),
    contentType: 'application/json',
  });
  const visibleClose = closeTimeline.filter((frame) => frame.auxiliaryHeight > 1);
  expect(visibleClose.length).toBeGreaterThan(1);
  expect(visibleClose.every((frame) => Math.abs(frame.auxiliaryX - (before?.x ?? 0)) <= 1)).toBe(
    true,
  );
  await expect(likes).toBeHidden();
  expect(candidate.scriptErrors).toEqual([]);
});

test('phone likes use one bottom sheet and leave the post mounted', async ({ page, candidate }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/p/${post.id}`);
  const screen = page.getByTestId('post-screen');
  await expect(screen).toBeVisible();
  await screen.evaluate((node) => node.setAttribute('data-original-post', 'true'));
  await screen.getByText('likes', { exact: true }).click();
  const sheet = page.getByRole('dialog', { name: 'Likes', exact: true });
  await expect(sheet).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Likes', exact: true })).toHaveCount(1);
  await expect(screen).toHaveAttribute('data-original-post', 'true');
  await sheet.getByRole('button', { name: 'Close', exact: true }).last().click();
  await expect(sheet).toBeHidden();
  await expect(screen).toHaveAttribute('data-original-post', 'true');
  expect(candidate.scriptErrors).toEqual([]);
});

test('two Deck columns keep independent engagement panels and retain their reorder grips', async ({
  page,
  candidate,
}) => {
  await page.setViewportSize({ width: 1800, height: 900 });
  await page.addInitScript((postId) => {
    const order = ['custom-a', 'custom-b'];
    const state = {
      syncEnabled: false,
      order,
      panels: Object.fromEntries(
        order.map((id) => [
          id,
          {
            source: 'explore',
            width: 390,
            resizable: true,
            appearance: 'solid',
            navigation: { entries: [{ key: 'root', name: `/p/${postId}` }], index: 0 },
          },
        ]),
      ),
    };
    localStorage.setItem(
      'mention:deck:workspace',
      JSON.stringify({
        version: 1,
        state: {
          records: {
            anonymous: { state, base: null, revision: 0, dirty: false },
          },
        },
      }),
    );
  }, post.id);
  await page.goto('/deck');
  const first = page.getByTestId('mention-shell-panels-custom-a');
  const second = page.getByTestId('mention-shell-panels-custom-b');
  await expect(first.getByTestId('post-screen')).toBeVisible();
  await expect(second.getByTestId('post-screen')).toBeVisible();
  await expect(page.getByTestId('mention-shell-panels-custom-a-reorder')).toBeVisible();
  await first.getByText('likes', { exact: true }).click();
  await second.getByText('likes', { exact: true }).click();
  const firstList = page.getByTestId('mention-shell-panels-custom-a-engagement');
  const secondList = page.getByTestId('mention-shell-panels-custom-b-engagement');
  await expect(firstList.getByRole('heading', { name: 'Likes', exact: true })).toBeVisible();
  await expect(secondList.getByRole('heading', { name: 'Likes', exact: true })).toBeVisible();
  await expect
    .poll(async () => {
      const upper = await page.getByTestId('mention-shell-panels-custom-a-content').boundingBox();
      const lower = await firstList.boundingBox();
      return upper && lower ? lower.y - upper.y - upper.height : -1;
    })
    .toBeCloseTo(8, 0);
  await expect(first.locator('[role="separator"][aria-orientation="horizontal"]')).toHaveCount(1);
  await expect(second.locator('[role="separator"][aria-orientation="horizontal"]')).toHaveCount(1);
  const widthDivider = page
    .getByTestId('mention-shell-panels-custom-a-resize-anchor')
    .getByRole('separator');
  await widthDivider.focus();
  await widthDivider.press('ArrowRight');
  await expect.poll(async () => (await first.boundingBox())?.width ?? 0).toBeGreaterThan(390);
  await firstList.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(firstList).toBeHidden();
  await expect(firstList).toHaveAttribute('aria-hidden', 'true');
  await expect
    .poll(
      async () =>
        (await page.getByTestId('mention-shell-panels-custom-a-content').boundingBox())?.height ??
        0,
    )
    .toBeCloseTo((await first.boundingBox())?.height ?? 0, 0);
  await expect(secondList.getByRole('heading', { name: 'Likes', exact: true })).toBeVisible();
  await expect(page).toHaveURL(/\/$/);
  expect(candidate.scriptErrors).toEqual([]);
});

test('the normal post keeps its viewport mask and document reading position through a split', async ({
  page,
  candidate,
}) => {
  const longPost = {
    ...post,
    content: {
      text: Array.from(
        { length: 24 },
        (_, index) =>
          `Paragraph ${index + 1}. Keep the normal document scroll and its rounded viewport mask while reading this post.`,
      ).join('\n\n'),
    },
  };
  await page.route(`**/feed/item/${post.id}`, (route) => route.fulfill({ json: longPost }));
  await page.goto(`/p/${post.id}`);
  const content = page.getByTestId('mention-shell-panels-main-content');
  const screen = content.getByTestId('post-screen');
  const mask = content.locator('[data-bloom-panel-mask="viewport"]');
  await expect(screen).toBeVisible();
  await expect(mask).toHaveCount(1);
  const initialMask = await mask.boundingBox();
  expect(initialMask).not.toBeNull();
  await screen.evaluate((node) => node.setAttribute('data-original-post', 'true'));
  await screen.hover();
  const initialOffset = await page.evaluate(() => window.scrollY);
  await page.mouse.wheel(0, 240);
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(initialOffset + 200);
  const readingOffset = await page.evaluate(() => window.scrollY);
  await expect
    .poll(async () => (await mask.boundingBox())?.y ?? -1000)
    .toBeCloseTo(initialMask?.y ?? 0, 0);
  // Preserve the established reading offset rather than scrolling the counter into view.
  await screen.getByText('likes', { exact: true }).evaluate((node: HTMLElement) => node.click());
  const likes = page.getByTestId('mention-shell-panels-main-engagement');
  await expect(likes.getByRole('heading', { name: 'Likes', exact: true })).toBeVisible();
  await expect(screen).toHaveAttribute('data-original-post', 'true');
  const bounded = screen.locator('[data-bloom-screen-viewport="element"]');
  await expect.poll(() => bounded.evaluate((node) => node.scrollTop)).toBeCloseTo(readingOffset, 0);
  await likes.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(likes).toBeHidden();
  await expect(likes).toHaveAttribute('aria-hidden', 'true');
  await expect(screen).toHaveAttribute('data-original-post', 'true');
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeCloseTo(readingOffset, 0);
  await expect(mask).toHaveCount(1);
  await expect
    .poll(async () => (await mask.boundingBox())?.y ?? -1000)
    .toBeCloseTo(initialMask?.y ?? 0, 0);
  expect(candidate.scriptErrors).toEqual([]);
});

test('a short desktop window presents likes as a sheet instead of violating split minimums', async ({
  page,
  candidate,
}) => {
  await page.setViewportSize({ width: 1440, height: 500 });
  await page.goto(`/p/${post.id}`);
  const screen = page.getByTestId('post-screen');
  await expect(screen).toBeVisible();
  await screen.getByText('likes', { exact: true }).evaluate((node: HTMLElement) => node.click());
  const sheet = page.getByRole('dialog', { name: 'Likes', exact: true });
  await expect(sheet).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Likes', exact: true })).toHaveCount(1);
  await expect(screen.locator('[data-bloom-screen-viewport="element"]')).toHaveCount(1);
  await sheet.getByRole('button', { name: 'Close', exact: true }).last().click();
  await expect(sheet).toBeHidden();
  await expect(screen.locator('[data-bloom-screen-viewport="document"]')).toHaveCount(1);
  expect(candidate.scriptErrors).toEqual([]);
});

test('normal and Deck preserve the post through continuous visible width transitions', async ({
  page,
  candidate,
}) => {
  await page.goto(`/p/${post.id}`);
  const screen = page.getByTestId('post-screen');
  await expect(screen).toBeVisible();
  await screen.evaluate((node) => node.setAttribute('data-retained-post', 'true'));
  await page
    .getByRole('button', { name: 'Deck mode', exact: true })
    .evaluate((node) => node.setAttribute('data-deck-transition-trigger', 'true'));
  const transitions = await page.evaluate(async () => {
    const main = document.querySelector('[data-testid="mention-shell-panels-main"]');
    const retained = document.querySelector('[data-testid="post-screen"]');
    const button = document.querySelector<HTMLElement>('[data-deck-transition-trigger]');
    if (!main || !retained || !button) throw new Error('Post or Deck control was not mounted');
    const record = () =>
      new Promise<Array<{ time: number; width: number; opacity: number; retained: boolean }>>(
        (resolve) => {
          const frames: Array<{ time: number; width: number; opacity: number; retained: boolean }> =
            [];
          const started = performance.now();
          const sample = (now: number) => {
            let opacity = 1;
            let node: Element | null = retained;
            while (node) {
              opacity *= Number(getComputedStyle(node).opacity);
              node = node.parentElement;
            }
            frames.push({
              time: now - started,
              width: main.getBoundingClientRect().width,
              opacity,
              retained:
                retained.isConnected &&
                document.querySelector('[data-testid="post-screen"]') === retained,
            });
            if (now - started < 1000) requestAnimationFrame(sample);
            else resolve(frames);
          };
          requestAnimationFrame(sample);
          button.click();
        },
      );
    return [await record(), await record()];
  });
  for (const frames of transitions) {
    expect(frames.every((frame) => frame.retained && frame.opacity >= 0.99)).toBe(true);
    expect(frames.every((frame) => frame.width >= 389 && frame.width <= 621)).toBe(true);
    for (let index = 1; index < frames.length; index += 1) {
      const previous = frames[index - 1];
      const current = frames[index];
      // Account for dropped frames; a hard max-width clamp used to jump 141px in 17ms.
      const pixelsPerMillisecond =
        Math.abs(current.width - previous.width) / Math.max(1, current.time - previous.time);
      expect(pixelsPerMillisecond).toBeLessThan(3.5);
    }
  }
  await test.info().attach('mode-width-raf', {
    body: JSON.stringify(transitions),
    contentType: 'application/json',
  });
  const trigger = page.getByRole('button', { name: 'Deck mode', exact: true });
  for (const entering of [true, false]) {
    const progression = await samplePanelTransition(trigger, 'width');
    await test.info().attach(`mode-width-timeline-${entering ? 'enter' : 'exit'}`, {
      body: JSON.stringify(progression),
      contentType: 'application/json',
    });
    expect(
      progression.filter((frame) => frame.width > 391 && frame.width < 619).length,
    ).toBeGreaterThan(2);
    expect(progression[0].width).toBeCloseTo(entering ? 620 : 390, 0);
    for (let index = 1; index < progression.length; index++) {
      if (entering) expect(progression[index].width).toBeLessThan(progression[index - 1].width);
      else expect(progression[index].width).toBeGreaterThan(progression[index - 1].width);
    }
    await expect
      .poll(async () => (await page.getByTestId('mention-shell-panels-main').boundingBox())?.width)
      .toBeCloseTo(entering ? 390 : 620, 0);
  }
  await expect(screen).toHaveAttribute('data-retained-post', 'true');
  expect(candidate.scriptErrors).toEqual([]);
});

test('closing a split keeps virtualized replies and their reading offset through document handoff', async ({
  page,
  candidate,
}) => {
  const replies = replyRows();
  await page.route('**/feed/replies/**', (route) =>
    route.fulfill({ json: { items: replies, hasMore: false } }),
  );
  await page.goto(`/p/${post.id}`);
  const screen = page.getByTestId('post-screen');
  await expect(screen).toBeVisible();
  await screen.hover();
  await page.mouse.wheel(0, 500);
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(450);
  const readingOffset = await page.evaluate(() => window.scrollY);
  await screen.getByText('likes', { exact: true }).evaluate((node: HTMLElement) => node.click());
  const likes = page.getByTestId('mention-shell-panels-main-engagement');
  await expect(likes.getByRole('heading', { name: 'Likes', exact: true })).toBeVisible();
  await expect(
    page.getByTestId('mention-shell-panels-main').locator('[data-bloom-resize-handle]'),
  ).toHaveCount(1);
  const framesPromise = page.evaluate(
    () =>
      new Promise<
        Array<{
          owner: string | undefined;
          offset: number;
          height: number;
          opacity: number;
          retained: boolean;
        }>
      >((resolve) => {
        const retained = document.querySelector('[data-testid="post-screen"]');
        const frames: Array<{
          owner: string | undefined;
          offset: number;
          height: number;
          opacity: number;
          retained: boolean;
        }> = [];
        const started = performance.now();
        function sample(now: number) {
          const current = document.querySelector('[data-testid="post-screen"]');
          const owner = current?.querySelector<HTMLElement>('[data-bloom-screen-viewport]');
          let opacity = 1;
          for (let node = current; node; node = node.parentElement)
            opacity *= Number(getComputedStyle(node).opacity);
          frames.push({
            owner: owner?.dataset.bloomScreenViewport,
            offset:
              owner?.dataset.bloomScreenViewport === 'document'
                ? window.scrollY
                : (owner?.scrollTop ?? -1),
            height: current?.getBoundingClientRect().height ?? 0,
            opacity,
            retained: current === retained,
          });
          if (now - started < 1200) requestAnimationFrame(sample);
          else resolve(frames);
        }
        requestAnimationFrame(sample);
      }),
  );
  await likes.getByRole('button', { name: 'Close', exact: true }).click();
  const frames = await framesPromise;
  expect(frames.some((frame) => frame.owner === 'element')).toBe(true);
  expect(frames.some((frame) => frame.owner === 'document')).toBe(true);
  expect(
    frames.every((frame) => frame.retained && frame.opacity >= 0.99 && frame.height >= 367),
  ).toBe(true);
  expect(frames.every((frame) => Math.abs(frame.offset - readingOffset) <= 1)).toBe(true);
  await expect(likes).toHaveAttribute('aria-hidden', 'true');
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeCloseTo(readingOffset, 0);
  await expect(screen.getByText(replies[3].content.text, { exact: true })).toBeVisible();

  // Reopening during close must cancel the document handoff, retaining one list and one route.
  await screen.getByText('likes', { exact: true }).evaluate((node: HTMLElement) => node.click());
  await expect(likes).not.toHaveAttribute('aria-hidden', 'true');
  await likes
    .getByRole('button', { name: 'Close', exact: true })
    .evaluate((node: HTMLElement) => node.click());
  await screen.getByText('likes', { exact: true }).evaluate((node: HTMLElement) => node.click());
  await expect(likes).not.toHaveAttribute('aria-hidden', 'true');
  await expect(screen.locator('[data-bloom-screen-viewport="element"]')).toHaveCount(1);
  await expect(likes.getByRole('heading', { name: 'Likes', exact: true })).toHaveCount(1);
  await likes.getByRole('button', { name: 'Close', exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeCloseTo(readingOffset, 0);
  expect(candidate.scriptErrors).toEqual([]);
});

function replyRows() {
  return Array.from({ length: 50 }, (_, index) => ({
    ...post,
    id: `019e23ee-2d68-7000-8000-${String(index + 100).padStart(12, '0')}`,
    content: { text: `Reply ${index + 1}. Keep reading.` },
    parentPostId: post.id,
  }));
}

type PanelMotionFrame = {
  time: number;
  height: number;
  auxiliaryHeight: number;
  readingVisible: boolean;
  chromeVisible: boolean;
  routeRetained: boolean;
  owner: string | undefined;
  offset: number;
  documentOffset: number;
};

/** Sample clipped DOM visibility and geometry; the companion film checks actual compositor paint. */
function capturePanelMotion(page: Page, readingText: string) {
  return page.evaluate(
    (text) =>
      new Promise<PanelMotionFrame[]>((resolve) => {
        const original = document.querySelector('[data-testid="post-screen"]');
        const started = performance.now();
        const frames: PanelMotionFrame[] = [];
        const isVisibleInClip = (node: Element | null | undefined) => {
          if (!node?.isConnected) return false;
          const rect = node.getBoundingClientRect();
          const visible = {
            left: Math.max(0, rect.left),
            right: Math.min(innerWidth, rect.right),
            top: Math.max(0, rect.top),
            bottom: Math.min(innerHeight, rect.bottom),
          };
          for (let ancestor: Element | null = node; ancestor; ancestor = ancestor.parentElement) {
            const style = getComputedStyle(ancestor);
            if (
              Number(style.opacity) < 0.99 ||
              style.visibility !== 'visible' ||
              style.display === 'none'
            )
              return false;
            const bounds = ancestor.getBoundingClientRect();
            if (/(hidden|clip|auto|scroll)/.test(style.overflowX)) {
              visible.left = Math.max(visible.left, bounds.left);
              visible.right = Math.min(visible.right, bounds.right);
            }
            if (/(hidden|clip|auto|scroll)/.test(style.overflowY)) {
              visible.top = Math.max(visible.top, bounds.top);
              visible.bottom = Math.min(visible.bottom, bounds.bottom);
            }
          }
          if (visible.right - visible.left < 1 || visible.bottom - visible.top < 1) return false;
          const hit = document.elementFromPoint(
            (visible.left + visible.right) / 2,
            (visible.top + visible.bottom) / 2,
          );
          return !!hit && (node.contains(hit) || hit.contains(node));
        };
        const sample = (now: number) => {
          const screen = document.querySelector('[data-testid="post-screen"]');
          const owner = screen?.querySelector<HTMLElement>('[data-bloom-screen-viewport]');
          const reading = [...(screen?.querySelectorAll('div,span') ?? [])]
            .filter((node) => node.textContent === text)
            .at(-1);
          frames.push({
            time: now - started,
            height: Math.min(innerHeight - 16, screen?.getBoundingClientRect().height ?? 0),
            auxiliaryHeight:
              document
                .querySelector('[data-testid="mention-shell-panels-main-engagement"]')
                ?.getBoundingClientRect().height ?? 0,
            readingVisible: isVisibleInClip(reading),
            chromeVisible: isVisibleInClip(
              document.querySelector('[data-testid="sidebar-item-index"]'),
            ),
            routeRetained: screen === original && !!original?.isConnected,
            owner: owner?.dataset.bloomScreenViewport,
            documentOffset: scrollY,
            offset:
              owner?.dataset.bloomScreenViewport === 'document'
                ? scrollY
                : (owner?.scrollTop ?? -1),
          });
          if (now - started < 1100) requestAnimationFrame(sample);
          else resolve(frames);
        };
        requestAnimationFrame(sample);
      }),
    readingText,
  );
}

/**
 * Parks the pointer in the page's left gutter, which no panel ever occupies. A click on the Deck
 * toggle leaves the pointer where the toggle was, and the panels then move under it: whatever
 * lands there is hovered, and an author name or avatar opens its profile card over the content
 * these flows measure. With Bloom 23.11.1's 36px floating controls on a desktop (Bloom #1097) the
 * Deck toggle's spot falls just past the post panel's back button, on the first reply's avatar.
 * The flows test panel motion, not where a resting pointer lands.
 */
async function parkPointer(page: Page) {
  const height = page.viewportSize()?.height ?? 900;
  await page.mouse.move(4, Math.round(height / 2));
}

async function openReadingPosition(page: Page) {
  const replies = replyRows();
  await page.route('**/feed/replies/**', (route) =>
    route.fulfill({ json: { items: replies, hasMore: false } }),
  );
  await page.goto(`/p/${post.id}`);
  const screen = page.getByTestId('post-screen');
  await expect(screen).toBeVisible();
  await screen.hover();
  await page.mouse.wheel(0, 500);
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(450);
  await expect(screen.getByText(replies[3].content.text, { exact: true })).toBeVisible();
  return {
    screen,
    readingText: replies[3].content.text,
    offset: await page.evaluate(() => window.scrollY),
  };
}

test('repeated normal and Deck changes keep readable content and the full viewport painted', async ({
  page,
  candidate,
}) => {
  const { readingText, offset } = await openReadingPosition(page);
  const trigger = page.getByRole('button', { name: 'Deck mode', exact: true });
  for (let round = 0; round < 4; round += 1) {
    const recording = capturePanelMotion(page, readingText);
    await trigger.click();
    await parkPointer(page);
    const frames = await recording;
    await test.info().attach(`mode-transition-${round}`, {
      body: JSON.stringify(frames),
      contentType: 'application/json',
    });
    expect(
      frames.every((frame) => frame.routeRetained && frame.chromeVisible && frame.readingVisible),
    ).toBe(true);
    expect(frames.every((frame) => frame.owner !== 'element' || frame.documentOffset === 0)).toBe(
      true,
    );
    expect(Math.min(...frames.map((frame) => frame.height))).toBeGreaterThanOrEqual(882);
    expect(frames.every((frame) => Math.abs(frame.offset - offset) <= 1)).toBe(true);
  }
  const interrupted = capturePanelMotion(page, readingText);
  await trigger.evaluate((node: HTMLElement) => {
    node.click();
    requestAnimationFrame(() => requestAnimationFrame(() => node.click()));
  });
  const interruptedFrames = await interrupted;
  await test.info().attach('interrupted-mode-transition', {
    body: JSON.stringify(interruptedFrames),
    contentType: 'application/json',
  });
  expect(
    interruptedFrames.every(
      (frame) => frame.routeRetained && frame.chromeVisible && frame.readingVisible,
    ),
  ).toBe(true);
  expect(
    interruptedFrames.every((frame) => frame.owner !== 'element' || frame.documentOffset === 0),
  ).toBe(true);
  expect(Math.min(...interruptedFrames.map((frame) => frame.height))).toBeGreaterThanOrEqual(882);
  expect(interruptedFrames.every((frame) => Math.abs(frame.offset - offset) <= 1)).toBe(true);
  expect(candidate.scriptErrors).toEqual([]);
});

/** Sample owned CSS geometry timelines; RAF continuity checks remain separate. */
async function samplePanelTransition(trigger: Locator, axis: 'width' | 'height') {
  return trigger.evaluate(
    (button: HTMLElement, axis) =>
      new Promise<
        Array<{
          progress: number;
          width: number;
          height: number;
          auxiliaryHeight: number;
          auxiliaryX: number;
          path: string;
          retainedContent: boolean;
        }>
      >((resolve, reject) => {
        const host = document.querySelector<HTMLElement>(
          '[data-testid="mention-shell-panels-main"]',
        )!;
        const mainTrack =
          axis === 'width'
            ? host
            : document
                .querySelector('[data-testid="post-screen"]')!
                .closest<HTMLElement>('[data-bloom-panel-owner][data-bloom-panel-index]')!;
        const auxiliaryTrack = document.querySelector<HTMLElement>(
          '[data-testid="mention-shell-panels-main-engagement"]',
        );
        const requiredTracks = axis === 'width' ? [mainTrack] : [mainTrack, auxiliaryTrack!];
        // Shared flex space depends on sibling tracks and the semantic shell's
        // reading envelope. Seek their coupled constraints together, just as
        // the real RAF transition does, including outgoing columns.
        const tracks =
          axis === 'width'
            ? [
                ...document.querySelectorAll<HTMLElement>(
                  `[data-bloom-panel-owner="${mainTrack.dataset.bloomPanelOwner}"][data-bloom-panel-index],
                   [data-bloom-reading-envelope="${mainTrack.dataset.bloomPanelOwner}"],
                   [data-bloom-shell-frame="${mainTrack.dataset.bloomPanelOwner}"]`,
                ),
              ]
            : requiredTracks;
        if (
          axis === 'height' &&
          mainTrack.dataset.bloomPanelOwner !== auxiliaryTrack?.dataset.bloomPanelOwner
        )
          throw new Error('Split tracks do not share their layout owner');
        const geometry = [
          'flex-basis',
          'flex-grow',
          `min-${axis}`,
          `max-${axis}`,
          axis,
          'margin-top',
          ...(axis === 'width' ? ['padding-left', 'padding-right'] : []),
        ];
        const onTransition = (event: Event) => {
          const transition = event as TransitionEvent;
          if (
            !requiredTracks.includes(transition.target as HTMLElement) ||
            !geometry.includes(transition.propertyName)
          )
            return;
          host.removeEventListener('transitionrun', onTransition, true);
          let animations: Animation[] = [];
          const originalTimes = new Map<Animation, Animation['currentTime']>();
          try {
            animations = tracks.flatMap((track) =>
              track
                .getAnimations()
                .filter(
                  (animation) =>
                    animation instanceof CSSTransition &&
                    geometry.includes(animation.transitionProperty) &&
                    animation.effect instanceof KeyframeEffect &&
                    animation.effect.target === track,
                ),
            );
            if (
              requiredTracks.some(
                (track) =>
                  !animations.some(
                    (animation) =>
                      animation.effect instanceof KeyframeEffect &&
                      animation.effect.target === track,
                  ),
              )
            )
              throw new Error('Every sampled track must expose its own geometry transitions');
            for (const animation of animations) {
              originalTimes.set(animation, animation.currentTime);
              animation.pause();
            }
            // Never seek the finished boundary: that would manufacture lifecycle completion.
            const frames = [0, 0.25, 0.5, 0.75].map((progress) => {
              for (const animation of animations) {
                const timing = animation.effect!.getComputedTiming();
                animation.currentTime = Number(timing.delay) + Number(timing.duration) * progress;
              }
              return {
                progress,
                width: mainTrack.getBoundingClientRect().width,
                // Document content may exceed its visible viewport before splitting.
                height: Math.min(innerHeight - 16, mainTrack.getBoundingClientRect().height),
                auxiliaryHeight: auxiliaryTrack?.getBoundingClientRect().height ?? 0,
                auxiliaryX: auxiliaryTrack?.getBoundingClientRect().x ?? 0,
                path: location.pathname,
                retainedContent: auxiliaryTrack?.textContent?.includes('Reader 0') ?? false,
              };
            });
            resolve(frames);
          } catch (error) {
            reject(error);
          } finally {
            host.removeEventListener('transitionrun', onTransition, true);
            for (const animation of animations) {
              const originalTime = originalTimes.get(animation);
              if (originalTime !== undefined) animation.currentTime = originalTime;
              animation.play();
            }
          }
        };
        host.addEventListener('transitionrun', onTransition, true);
        button.click();
      }),
    axis,
  );
}

test('opening a split progressively shares the viewport without collapsing the reading panel', async ({
  page,
  candidate,
}) => {
  const { screen, readingText } = await openReadingPosition(page);
  for (const mode of ['normal', 'deck']) {
    const recording = capturePanelMotion(page, readingText);
    await screen.getByText('likes', { exact: true }).evaluate((node: HTMLElement) => node.click());
    const frames = await recording;
    await test.info().attach(`split-opening-${mode}`, {
      body: JSON.stringify(frames),
      contentType: 'application/json',
    });
    expect(
      frames.every((frame) => frame.routeRetained && frame.chromeVisible && frame.readingVisible),
    ).toBe(true);
    expect(Math.min(...frames.map((frame) => frame.height))).toBeGreaterThanOrEqual(436);
    expect(Math.max(...frames.map((frame) => frame.auxiliaryHeight))).toBeLessThanOrEqual(440);
    for (let index = 1; index < frames.length; index += 1) {
      expect(frames[index].height - frames[index - 1].height).toBeLessThanOrEqual(2);
    }
    const likes = page.getByTestId('mention-shell-panels-main-engagement');
    await likes.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(likes).toBeHidden();
    const progression = await samplePanelTransition(
      screen.getByText('likes', { exact: true }),
      'height',
    );
    await test.info().attach(`split-timeline-${mode}`, {
      body: JSON.stringify(progression),
      contentType: 'application/json',
    });
    expect(
      progression.filter((frame) => frame.height > 440 && frame.height < 882).length,
    ).toBeGreaterThan(2);
    expect(
      progression.filter((frame) => frame.auxiliaryHeight > 2 && frame.auxiliaryHeight < 436)
        .length,
    ).toBeGreaterThan(2);
    for (let index = 1; index < progression.length; index++) {
      expect(progression[index].height).toBeLessThan(progression[index - 1].height);
      expect(progression[index].auxiliaryHeight).toBeGreaterThan(
        progression[index - 1].auxiliaryHeight,
      );
    }
    await likes.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(likes).toBeHidden();
    if (mode === 'normal') {
      await expect(screen.locator('[data-bloom-screen-viewport="document"]')).toHaveCount(1);
      await page.getByRole('button', { name: 'Deck mode', exact: true }).click();
      await parkPointer(page);
      await expect
        .poll(
          async () => (await page.getByTestId('mention-shell-panels-main').boundingBox())?.width,
        )
        .toBeCloseTo(390, 0);
    }
  }
  expect(candidate.scriptErrors).toEqual([]);
});

const ownedPost = {
  ...post,
  viewerState: { ...post.viewerState, isOwner: true },
  permissions: { ...post.permissions, canViewInsights: true },
};

for (const width of [1440, 390]) {
  test(`post Insights opens from the focused detail in its host at ${width}px`, async ({
    page,
    candidate,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.route('**/feed/mtn?**', (route) =>
      route.fulfill({ json: { items: [ownedPost], hasMore: false } }),
    );
    await page.route(`**/feed/item/${post.id}`, (route) => route.fulfill({ json: ownedPost }));
    await page.goto(`/p/${post.id}`);
    const main = page.getByTestId('mention-shell-panels-main-content');
    await expect(main.getByText(post.content.text, { exact: true })).toBeVisible();
    await main.getByRole('button', { name: 'Insights', exact: true }).click();
    if (width < 768) {
      const sheet = page.getByRole('dialog');
      await expect(sheet.getByTestId('post-insights-screen')).toBeVisible();
      await expect(sheet.getByRole('heading', { name: 'Post Insights', exact: true })).toHaveCount(
        1,
      );
      await expect(page.getByTestId('post-insights-screen')).toHaveCount(1);
    } else {
      const supporting = page.getByTestId('mention-shell-panels-main-engagement');
      await expect(supporting.getByTestId('post-insights-screen')).toBeVisible();
      await expect(
        supporting.getByRole('heading', { name: 'Post Insights', exact: true }),
      ).toBeVisible();
      await expect(supporting.locator('[data-bloom-screen-viewport="element"]')).toHaveCount(1);
      await expect(page.getByRole('dialog')).toHaveCount(0);
    }
    await expect(main.getByText(post.content.text, { exact: true })).toBeVisible();
    expect(new URL(page.url()).pathname).toBe(`/p/${post.id}`);
    expect(candidate.scriptErrors).toEqual([]);
  });
}

test('the Insights button and overflow menu target their independent Deck hosts', async ({
  page,
  candidate,
}) => {
  await page.route('**/feed/mtn?**', (route) =>
    route.fulfill({ json: { items: [ownedPost], hasMore: false } }),
  );
  await page.route(`**/feed/item/${post.id}`, (route) => route.fulfill({ json: ownedPost }));
  await page.addInitScript((postId) => {
    const order = ['custom-a', 'custom-b'];
    const state = {
      syncEnabled: false,
      order,
      panels: Object.fromEntries(
        order.map((id) => [
          id,
          {
            source: 'explore',
            width: 390,
            resizable: true,
            appearance: 'solid',
            navigation: { entries: [{ key: 'root', name: `/p/${postId}` }], index: 0 },
          },
        ]),
      ),
    };
    localStorage.setItem(
      'mention:deck:workspace',
      JSON.stringify({
        version: 1,
        state: { records: { anonymous: { state, base: null, revision: 0, dirty: false } } },
      }),
    );
  }, post.id);
  // A cold entry can render independent columns before Expo's /deck redirect
  // chunk arrives. Keep that ordering deterministic: neither column may lose
  // its engagement panel when the global route subsequently becomes home.
  let releaseDeckEntry!: () => void;
  const deckEntryReady = new Promise<void>((resolve) => {
    releaseDeckEntry = resolve;
  });
  await page.route('**/_expo/static/js/web/deck-*.js', async (route) => {
    await deckEntryReady;
    await route.fallback();
  });
  const first = page.getByTestId('mention-shell-panels-custom-a-content');
  const second = page.getByTestId('mention-shell-panels-custom-b-content');
  try {
    await page.goto('/deck', { waitUntil: 'domcontentloaded' });
    await expect(first.getByTestId('post-screen')).toBeVisible();
    await first.getByRole('button', { name: 'Insights', exact: true }).click();
    await expect(
      page
        .getByTestId('mention-shell-panels-custom-a-engagement')
        .getByTestId('post-insights-screen'),
    ).toBeVisible();
    await expect(
      page
        .getByTestId('mention-shell-panels-custom-b-engagement')
        .getByTestId('post-insights-screen'),
    ).toHaveCount(0);
    await expect(page).toHaveURL(/\/deck$/);
  } finally {
    releaseDeckEntry();
  }
  await expect(page).toHaveURL(/\/$/);
  await second.getByRole('button', { name: 'Post options', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Insights', exact: true }).click();
  await expect(
    page
      .getByTestId('mention-shell-panels-custom-b-engagement')
      .getByTestId('post-insights-screen'),
  ).toBeVisible();
  await expect(
    page
      .getByTestId('mention-shell-panels-custom-a-engagement')
      .getByTestId('post-insights-screen'),
  ).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(candidate.scriptErrors).toEqual([]);
});

test('feed cards keep Insights in the permitted overflow menu without a direct action button', async ({
  page,
  candidate,
}) => {
  await page.route('**/feed/mtn?**', (route) =>
    route.fulfill({ json: { items: [ownedPost], hasMore: false } }),
  );
  await page.goto('/');
  const main = page.getByTestId('mention-shell-panels-main-content');
  await expect(main.getByText(post.content.text, { exact: true })).toBeVisible();
  await expect(main.getByRole('button', { name: 'Insights', exact: true })).toHaveCount(0);
  await main.getByRole('button', { name: 'Post options', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Insights', exact: true }).click();
  await expect(
    page.getByTestId('mention-shell-panels-main-engagement').getByTestId('post-insights-screen'),
  ).toBeVisible();
  expect(new URL(page.url()).pathname).toBe('/');
  expect(candidate.scriptErrors).toEqual([]);
});

async function expectInitialSplit(lower: Locator) {
  // A mounted row is visible while its panel is still only a few pixels high.
  // Start measuring the exit from the settled split, not a reversed entry.
  await expect.poll(async () => (await lower.boundingBox())?.height ?? 0).toBeCloseTo(438, 0);
}

test('navigation keeps outgoing panel content until its exit and releases it without carrying the old route scroll', async ({
  page,
  candidate,
}) => {
  const { screen } = await openReadingPosition(page);
  const homePosts = Array.from({ length: 50 }, (_, index) => ({
    ...post,
    id: `019e23ee-2d68-7000-8000-${String(index + 1000).padStart(12, '0')}`,
    content: { text: `Home item ${index + 1}. A different reading position.` },
  }));
  await page.route('**/feed/mtn?**', (route) =>
    route.fulfill({ json: { items: homePosts, hasMore: false } }),
  );
  await screen.getByText('likes', { exact: true }).evaluate((node: HTMLElement) => node.click());
  const supporting = page.getByTestId('mention-shell-panels-main-engagement');
  await expect(supporting.getByText('Reader 0', { exact: true })).toBeVisible();
  await expectInitialSplit(supporting);
  const recording = page.evaluate(
    () =>
      new Promise<Array<{ path: string; height: number; retainedContent: boolean }>>((resolve) => {
        const frames: Array<{ path: string; height: number; retainedContent: boolean }> = [];
        const start = performance.now();
        function sample(now: number) {
          const supporting = document.querySelector(
            '[data-testid="mention-shell-panels-main-engagement"]',
          );
          frames.push({
            path: location.pathname,
            height: supporting?.getBoundingClientRect().height ?? 0,
            retainedContent: supporting?.textContent?.includes('Reader 0') ?? false,
          });
          if (now - start < 1100) requestAnimationFrame(sample);
          else resolve(frames);
        }
        requestAnimationFrame(sample);
      }),
  );
  await page.getByTestId('sidebar-scroll').getByTestId('sidebar-item-index').click();
  const frames = await recording;
  await test.info().attach('route-exit-content', {
    body: JSON.stringify(frames),
    contentType: 'application/json',
  });
  const leaving = frames.filter((frame) => frame.path === '/' && frame.height > 2);
  expect(leaving.every((frame) => frame.retainedContent)).toBe(true);
  await expect(supporting.getByRole('heading', { name: 'Likes', exact: true })).toHaveCount(0);
  await expect(
    page
      .getByTestId('mention-shell-panels-main-content')
      .getByText(homePosts[0].content.text, { exact: true }),
  ).toBeVisible();
  await expect.poll(() => page.evaluate(() => scrollY)).toBe(0);
  await page.goBack();
  await expect(page.getByTestId('post-screen')).toBeVisible();
  await expect(supporting.getByRole('heading', { name: 'Likes', exact: true })).toHaveCount(0);
  await page.getByTestId('post-screen').getByText('likes', { exact: true }).click();
  await expect(supporting.getByText('Reader 0', { exact: true })).toBeVisible();
  await expectInitialSplit(supporting);
  const departure = await samplePanelTransition(
    page.getByTestId('sidebar-scroll').getByTestId('sidebar-item-index'),
    'height',
  );
  await test.info().attach('route-exit-timeline', {
    body: JSON.stringify(departure),
    contentType: 'application/json',
  });
  const visibleDeparture = departure.filter(
    (frame) => frame.path === '/' && frame.auxiliaryHeight > 2,
  );
  expect(visibleDeparture.length).toBeGreaterThan(2);
  expect(visibleDeparture.every((frame) => frame.retainedContent)).toBe(true);
  await expect(supporting.getByRole('heading', { name: 'Likes', exact: true })).toHaveCount(0);
  expect(candidate.scriptErrors).toEqual([]);
});

for (const count of [1, 3, 40]) {
  test(`supporting-panel resize respects ${count} users without changing its initial split`, async ({
    page,
    candidate,
  }) => {
    await page.route(`**/posts/${post.id}/likes?**`, (route) =>
      route.fulfill({
        json: {
          users: Array.from({ length: count }, (_, index) => ({
            id: `reader-${index}`,
            username: `reader-${index}`,
            name: { displayName: `Reader ${index}` },
          })),
          hasMore: false,
          totalCount: count,
        },
      }),
    );
    await page.goto(`/p/${post.id}`);
    const main = page.getByTestId('mention-shell-panels-main-content');
    const lower = page.getByTestId('mention-shell-panels-main-engagement');
    await main.getByText('likes', { exact: true }).click();
    await expect(lower.getByText('Reader 0', { exact: true })).toBeVisible();
    await expectInitialSplit(lower);
    const measuredContentHeight =
      count < 40
        ? await lower.evaluate((node, lastIndex) => {
            const lastRow = node.querySelector(`[data-index="${lastIndex}"]`);
            if (!lastRow) throw new Error('Short list has not rendered its final row');
            return lastRow.getBoundingClientRect().bottom - node.getBoundingClientRect().top;
          }, count - 1)
        : 508;
    const contentStop = Math.max(128, measuredContentHeight);
    const divider = page.getByTestId('mention-shell-panels-main').getByRole('separator').first();
    const dragTo = async (y: number) => {
      const handle = await divider.boundingBox();
      if (!handle) throw new Error('Missing split divider');
      await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
      await page.mouse.down();
      await page.mouse.move(handle.x + handle.width / 2, y, { steps: 12 });
      await page.mouse.up();
    };
    await dragTo(10);
    await expect
      .poll(async () => (await lower.boundingBox())?.height ?? 0)
      .toBeCloseTo(count === 40 ? 508 : 438, 0);
    const reverseHandle = await divider.boundingBox();
    if (!reverseHandle) throw new Error('Missing split divider before reversing the drag');
    const dragX = reverseHandle.x + reverseHandle.width / 2;
    await page.mouse.move(dragX, reverseHandle.y + reverseHandle.height / 2);
    await page.mouse.down();
    await page.mouse.move(dragX, 890, { steps: 12 });
    await expect.poll(async () => (await lower.boundingBox())?.height ?? 0).toBeCloseTo(128, 0);
    // Reverse inside the same gesture: shrinking must not reopen the initial empty allowance.
    await page.mouse.move(dragX, 10, { steps: 12 });
    await page.mouse.up();
    await expect
      .poll(async () => (await lower.boundingBox())?.height ?? 0)
      .toBeCloseTo(contentStop, 0);
    await divider.focus();
    await divider.press('ArrowUp');
    await expect
      .poll(async () => (await lower.boundingBox())?.height ?? 0)
      .toBeCloseTo(contentStop, 0);
    expect(candidate.scriptErrors).toEqual([]);
  });
}
