import type { Locator, Page } from '@playwright/test';
import { APP_ORIGIN } from '../environment';
import { expect, contractTest as test } from '../fixtures';
import {
  firstAuthor,
  firstHighlight,
  installStories,
  secondAuthor,
  secondHighlight,
} from '../fixtures/storyPlayback';

test.use({ hasTouch: true, reducedMotion: 'no-preference', viewport: { width: 390, height: 844 } });

const profile = `/@${firstAuthor.username}`;
const homeRing = `home-stories-story-${firstAuthor.id}`;
const firstTile = `highlight-${firstHighlight.id}`;

/** Hold the real viewer chunk or one detail request. Always release in finally:
 * Playwright drains routes at the end of each contract. */
function gate() {
  let release = () => {};
  const ready = new Promise<void>((resolve) => {
    release = resolve;
  });
  let requested = false;
  return {
    wait: () => {
      requested = true;
      return ready;
    },
    requested: () => requested,
    release,
  };
}

async function frame(page: Page, name: string) {
  const active = page.getByTestId('story-dialog').getByTestId('story-viewer');
  await expect(active).toHaveCount(1);
  await expect(active).toBeVisible();
  await expect(active.getByTestId('story-viewer-name')).toHaveText(name);
  await expect(active.getByText(`${name} frame`, { exact: true })).toBeVisible();
  return active;
}

/** Rotation changes the off-diagonal matrix entries. A press scale, a fading
 * skeleton or the mere presence of an animation cannot pass this check. */
async function rotates(target: Locator) {
  return target.evaluate(async (root) => {
    const phases = new Set<string>();
    for (let i = 0; i < 14; i++) {
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      const nodes = [root, ...Array.from(root.querySelectorAll('*'))];
      const angles = nodes.flatMap((node) => {
        const transform = getComputedStyle(node).transform;
        if (transform === 'none') return [];
        const matrix = new DOMMatrixReadOnly(transform);
        const angle = Math.atan2(matrix.b, matrix.a);
        return Math.abs(angle) > 0.001 ? [angle.toFixed(3)] : [];
      });
      if (angles.length) phases.add(angles.join(','));
    }
    return phases.size >= 3;
  });
}

async function box(target: Locator) {
  const rect = await target.boundingBox();
  if (!rect) throw new Error('Missing story interaction target');
  return rect;
}

/** Inspect a real intermediate pointer position. A completed transition alone
 * cannot tell an interactive turn from an accidental tap on a side button. */
async function turning(page: Page) {
  return page.getByTestId('story-dialog').evaluate((dialog) =>
    Array.from(dialog.querySelectorAll('*')).some((node) => {
      const style = getComputedStyle(node);
      if (!style.transform.startsWith('matrix3d(')) return false;
      const matrix = new DOMMatrixReadOnly(style.transform);
      const rect = node.getBoundingClientRect();
      return (
        Math.abs(matrix.m13) > 0.05 &&
        Math.abs(matrix.m11) > 0.05 &&
        rect.width > 25 &&
        rect.height > 120 &&
        style.visibility !== 'hidden' &&
        style.opacity !== '0'
      );
    }),
  );
}

async function swipe(
  page: Page,
  direction: 'next' | 'previous' | 'cancel' | 'down' | 'restore',
  reduced = false,
) {
  const vertical = direction === 'down' || direction === 'restore';
  const active = page.getByTestId('story-dialog').getByTestId('story-viewer');
  await expect.poll(() => turning(page)).toBe(false);
  await active.getByTestId('story-viewer-next').tap({ trial: true });
  const rect = await box(active);
  const move = direction === 'previous' ? 1 : -1;
  const client = await page.context().newCDPSession(page);
  const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd' | 'touchCancel', offset = 0) =>
    client.send('Input.dispatchTouchEvent', {
      type,
      touchPoints:
        type === 'touchEnd' || type === 'touchCancel'
          ? []
          : [
              {
                x: rect.x + rect.width * (vertical ? 0.69 : 0.5 + move * (offset - 0.28)),
                y: rect.y + rect.height * (vertical ? 0.33 + offset : 0.46),
              },
            ],
    });
  try {
    await touch('touchStart');
    for (const delta of [0.04, 0.11, 0.18, 0.27, 0.35]) await touch('touchMove', delta);
    if (vertical) {
      await expect.poll(async () => (await box(active)).y).toBeGreaterThan(rect.y + 70);
    } else if (reduced) {
      // Give the gesture a painted frame before sampling reduced motion.
      await page.evaluate(
        () =>
          new Promise<void>((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
          ),
      );
      expect(await turning(page)).toBe(false);
    } else
      await expect
        .poll(() => turning(page), {
          message: 'The held story should turn around its vertical edge',
          timeout: 1600,
        })
        .toBe(true);
    if (!vertical && direction !== 'cancel') {
      for (const delta of [0.42, 0.53, 0.62]) await touch('touchMove', delta);
    }
  } finally {
    await touch(direction === 'cancel' || direction === 'restore' ? 'touchCancel' : 'touchEnd');
    await client.detach();
  }
  if (direction === 'down') return;
  if (direction === 'restore') {
    await expect.poll(async () => Math.abs((await box(active)).y - rect.y)).toBeLessThan(1);
  }
  await expect
    .poll(() => turning(page), { message: 'The active face should settle flat' })
    .toBe(false);
}

async function tapAndDrag(page: Page, first: string, second: string, reduced = false) {
  const start = await frame(page, first);
  await start.getByTestId('story-viewer-next').tap();
  const next = await frame(page, second);
  await next.getByTestId('story-viewer-previous').tap();
  await frame(page, first);
  await swipe(page, 'next', reduced);
  await frame(page, second);
  await swipe(page, 'previous', reduced);
  await frame(page, first);
}

for (const origin of ['Home', 'profile']) {
  test(`${origin} rotates only the pressed story ring until the viewer is ready`, async ({
    page,
    candidate,
  }) => {
    await installStories(page);
    const chunk = gate();
    await page.route(
      (url) => url.origin === APP_ORIGIN && /\/StoryDialog-[^/]+\.js$/.test(url.pathname),
      async (route) => {
        await chunk.wait();
        await route.fallback();
      },
    );
    if (origin === 'profile') await page.setViewportSize({ width: 1440, height: 900 });
    const target = page.getByTestId(origin === 'Home' ? homeRing : 'profile-story-ring');
    try {
      await page.goto(origin === 'Home' ? '/' : profile);
      await expect(target).toBeVisible();
      expect(await rotates(target)).toBe(false);
      if (origin === 'Home') await target.tap();
      else await target.click();
      await expect.poll(chunk.requested).toBe(true);
      await expect(page.getByTestId('story-viewer')).toHaveCount(0);
      await expect.poll(() => rotates(target), { timeout: 1800 }).toBe(true);
      if (origin === 'Home') {
        expect(await rotates(page.getByTestId(`home-stories-story-${secondAuthor.id}`))).toBe(
          false,
        );
      }
    } finally {
      chunk.release();
    }
    await frame(page, firstAuthor.name.displayName);
    expect(await rotates(target)).toBe(false);
    expect(candidate.scriptErrors).toEqual([]);
  });
}

test('Home switches people by tapping and by a continuous 3D drag in both directions', async ({
  page,
  candidate,
}) => {
  await installStories(page);
  await page.goto('/');
  await page.getByTestId(homeRing).tap();
  await tapAndDrag(page, firstAuthor.name.displayName, secondAuthor.name.displayName);
  expect(candidate.scriptErrors).toEqual([]);
});

test('cancelling a turn keeps the person and does not mark the adjacent story seen', async ({
  page,
  candidate,
}) => {
  const seen = await installStories(page);
  await page.goto('/');
  await page.getByTestId(homeRing).tap();
  await frame(page, firstAuthor.name.displayName);
  await swipe(page, 'cancel');
  await frame(page, firstAuthor.name.displayName);
  await expect.poll(() => seen).toEqual([`story-${firstAuthor.id}`]);
  expect(candidate.scriptErrors).toEqual([]);
});

for (const reduced of [false, true]) {
  test(`highlights hold the profile still while loading with ${reduced ? 'reduced' : 'full'} motion`, async ({
    page,
    candidate,
  }) => {
    await page.emulateMedia({ reducedMotion: reduced ? 'reduce' : 'no-preference' });
    const detail = gate();
    await installStories(page, async (id) => {
      if (id === firstHighlight.id) await detail.wait();
    });
    const target = page.getByTestId(firstTile);
    const tabs = page.getByRole('tab', { name: 'Posts', exact: true });
    const strip = page.getByTestId('profile-highlights');
    const geometry = async () => {
      const list = await box(strip);
      return { height: list.height, gap: (await box(tabs)).y - list.y };
    };
    try {
      await page.goto(profile);
      await expect(target).toBeVisible();
      await expect(tabs).toBeVisible();
      expect(await rotates(target)).toBe(false);
      const before = await geometry();
      await target.tap();
      await expect.poll(detail.requested).toBe(true);
      await expect(page.getByTestId('story-viewer')).toHaveCount(0);
      const rotating = await rotates(target);
      const after = await geometry();
      expect(
        Math.abs(after.height - before.height),
        'Loading must not add a row underneath the highlight covers',
      ).toBeLessThan(1);
      expect(
        Math.abs(after.gap - before.gap),
        'Posts must not move while the selected highlight is pending',
      ).toBeLessThan(1);
      expect(rotating).toBe(!reduced);
      expect(await rotates(page.getByTestId(`highlight-${secondHighlight.id}`))).toBe(false);
    } finally {
      detail.release();
    }
    await frame(page, firstHighlight.title);
    expect(await rotates(target)).toBe(false);
    expect(candidate.scriptErrors).toEqual([]);
  });

  test(`highlights switch by tapping and dragging both ways with ${reduced ? 'reduced' : 'full'} motion`, async ({
    page,
    candidate,
  }) => {
    await page.emulateMedia({ reducedMotion: reduced ? 'reduce' : 'no-preference' });
    await installStories(page);
    await page.goto(profile);
    await page.getByTestId(firstTile).tap();
    await tapAndDrag(page, firstHighlight.title, secondHighlight.title, reduced);
    expect(candidate.scriptErrors).toEqual([]);
  });
}

test('a downward pull follows the finger, restores on cancel and dismisses on release', async ({
  page,
  candidate,
}) => {
  const seen = await installStories(page);
  await page.goto('/');
  await page.getByTestId(homeRing).tap();
  await frame(page, firstAuthor.name.displayName);
  await swipe(page, 'restore');
  await frame(page, firstAuthor.name.displayName);
  await swipe(page, 'down');
  await expect(page.getByTestId('story-dialog')).toHaveCount(0);
  await expect(page.getByTestId(homeRing)).toBeVisible();
  await expect.poll(() => seen).toEqual([`story-${firstAuthor.id}`]);
  expect(candidate.scriptErrors).toEqual([]);
});

test('a delayed neighboring highlight keeps the same reader until it is ready', async ({
  page,
  candidate,
}) => {
  const detail = gate();
  await installStories(page, async (id) => {
    if (id === secondHighlight.id) await detail.wait();
  });
  await page.goto(profile);
  const strip = page.getByTestId('profile-highlights');
  await expect(page.getByTestId(firstTile)).toBeVisible();
  const layout = await box(strip);
  try {
    await page.getByTestId(firstTile).tap();
    const first = await frame(page, firstHighlight.title);
    const reader = await page.getByTestId('story-dialog').elementHandle();
    await expect.poll(detail.requested).toBe(true);
    await first.getByTestId('story-viewer-next').tap();
    await expect.poll(() => turning(page), { intervals: [20, 32, 48] }).toBe(true);
    await expect.poll(() => turning(page)).toBe(false);
    expect(await reader.evaluate((node) => node.isConnected)).toBe(true);
    expect((await box(strip)).height).toBe(layout.height);
    detail.release();
    await frame(page, secondHighlight.title);
    expect(await reader.evaluate((node) => node.isConnected)).toBe(true);
  } finally {
    detail.release();
  }
  expect(candidate.scriptErrors).toEqual([]);
});

test('desktop fits the stage, keeps the background in place and supports arrows and Escape', async ({
  page,
  candidate,
}) => {
  await page.setViewportSize({ width: 1360, height: 860 });
  await installStories(page);
  await page.goto('/');
  const ring = page.getByTestId(homeRing);
  await ring.click();
  const story = await frame(page, firstAuthor.name.displayName);
  await expect(page.getByTestId('story-dialog-next')).toBeEnabled();
  const rect = await box(story);
  expect(rect.width).toBeLessThanOrEqual(481);
  expect(rect.x + rect.width / 2).toBeCloseTo(680, 0);
  expect(rect.y).toBeGreaterThanOrEqual(18);
  expect(rect.y + rect.height).toBeLessThanOrEqual(842);
  await page.getByTestId('story-dialog-next').click();
  await frame(page, secondAuthor.name.displayName);
  await page.keyboard.press('ArrowLeft');
  await frame(page, firstAuthor.name.displayName);
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('story-dialog')).toHaveCount(0);
  await expect(ring).toBeVisible();
  expect(candidate.scriptErrors).toEqual([]);
});
