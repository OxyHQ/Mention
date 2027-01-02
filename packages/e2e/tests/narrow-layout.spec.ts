import type { Locator, Page } from '@playwright/test';
import { installDraftFixture } from '../draftFixture';
import { API_ORIGIN, PROFILE_HANDLE } from '../environment';
import { contractTest, expect, test } from '../fixtures';

async function bounds(target: Locator) {
  const rect = await target.boundingBox();
  if (!rect) throw new Error('Missing geometry');
  return rect;
}

const right = (rect: { x: number; width: number }) => rect.x + rect.width;
const bottom = (rect: { y: number; height: number }) => rect.y + rect.height;

async function expectToolbarInside(page: Page, width: number) {
  const media = page.getByRole('button', { name: 'Add photos or videos', exact: true }).first();
  const last = page.getByRole('button', { name: 'Add your location', exact: true }).first();
  for (const action of [media, last]) {
    await expect(action).toBeInViewport({ ratio: 1 });
    await action.click({ trial: true });
  }
  expect(right(await bounds(last))).toBeLessThanOrEqual(width);
}

for (const width of [360, 1280]) {
  test(`the composer's title and attachments fit at ${width}px`, async ({
    page,
    context,
    candidate,
  }) => {
    await page.setViewportSize({ width, height: 740 });
    await installDraftFixture(context, { seedDrafts: false });
    await page.goto('/compose');
    const title = page.getByText('New post', { exact: true }).filter({ visible: true }).first();
    const options = page.getByRole('button', { name: 'Show posting mode options', exact: true });
    await expect(title).toBeVisible();
    expect(right(await bounds(title))).toBeLessThanOrEqual((await bounds(options)).x);
    await expectToolbarInside(page, width);
    const settings = page.getByRole('group', { name: 'Post settings', exact: true });
    const choices = await settings.getByRole('button').all();
    expect(choices.length).toBeGreaterThan(3);
    for (const choice of [...choices, page.getByTestId('compose-submit')]) {
      const rect = await bounds(choice);
      expect(rect.x).toBeGreaterThanOrEqual(0);
      expect(right(rect)).toBeLessThanOrEqual(width);
      await expect(choice).toBeInViewport({ ratio: 1 });
    }
    expect(candidate.scriptErrors.filter((error) => error.startsWith('uncaught '))).toEqual([]);
  });
}

test('the composer keeps every setting and Post in a short phone window', async ({
  page,
  context,
  candidate,
}) => {
  await page.setViewportSize({ width: 360, height: 420 });
  await installDraftFixture(context, { seedDrafts: false });
  await page.goto('/compose');
  const settings = page.getByRole('group', { name: 'Post settings', exact: true });
  const interaction = settings.getByRole('button').filter({ hasText: 'Anyone can interact' });
  const label = interaction.getByText('Anyone can interact', { exact: true });
  await expect(label).toBeVisible();
  // As long as the longest translation: it ellipsises inside its pill.
  await label.evaluate((node) => {
    node.textContent = 'Anyone can interact with this post whenever they like';
  });
  for (const target of [
    settings.getByRole('button').first(),
    interaction,
    page.getByTestId('compose-submit'),
  ]) {
    await expect(target).toBeInViewport({ ratio: 1 });
  }
  expect(candidate.scriptErrors.filter((error) => error.startsWith('uncaught '))).toEqual([]);
});

/** Whether a pointer over the middle of `target` finds it, and not what floats there. */
const reachable = (target: Locator) =>
  target.evaluate((node) => {
    const { x, y, width, height } = node.getBoundingClientRect();
    return node.contains(document.elementFromPoint(x + width / 2, y + height / 2));
  });

async function openEmptyProfile(page: Page) {
  const headers = {
    'access-control-allow-origin': 'https://mention.org',
    'access-control-allow-credentials': 'true',
  };
  await page.setViewportSize({ width: 360, height: 740 });
  await page.route(`https://api.oxy.so/profiles/username/${PROFILE_HANDLE}**`, (route) =>
    route.fulfill({
      headers,
      json: {
        id: '019e23ee-2d68-7000-8001-000000000078',
        username: PROFILE_HANDLE,
        kind: 'personal',
        name: { displayName: 'Empty profile' },
        bio: 'A short biography line for the profile',
      },
    }),
  );
  await page.route(
    (url) => url.origin === API_ORIGIN && url.pathname === '/feed/mtn',
    (route) => route.fulfill({ headers, json: { items: [], hasMore: false } }),
  );
  await page.goto(`/@${PROFILE_HANDLE}`);
  const empty = page.getByText('No posts yet', { exact: true }).filter({ visible: true }).last();
  await expect(empty).toBeVisible();
  return empty;
}

test('an empty profile reads in full above the tab bar before any scrolling', async ({
  page,
  context,
  candidate,
}) => {
  await installDraftFixture(context, { seedDrafts: false });
  const empty = await openEmptyProfile(page);
  const hint = page
    .getByText('Be the first to share something!', { exact: true })
    .filter({ visible: true })
    .last();
  for (const line of [empty, hint]) await expect.poll(() => reachable(line)).toBe(true);
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
  expect(candidate.scriptErrors.filter((error) => error.startsWith('uncaught '))).toEqual([]);
});

contractTest(
  'an empty profile tab ends above the floating bar at 360px',
  async ({ page, candidate }) => {
    const empty = await openEmptyProfile(page);
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    // Whatever floats there (the tab bar, or a guest's invitation), it must not
    // be what a pointer over the text finds.
    await expect.poll(() => reachable(empty)).toBe(true);

    const tabs = page.getByTestId('profile-sticky-tabs').getByRole('tab');
    const last = tabs.last();
    await last.scrollIntoViewIfNeeded();
    await expect(last).toBeInViewport({ ratio: 1 });
    expect(bottom(await bounds(last))).toBeLessThanOrEqual(740);
    expect(candidate.scriptErrors).toEqual([]);
  },
);
