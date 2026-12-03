import { API_ORIGIN, APP_ORIGIN } from '../environment';
import { expect, test } from '../fixtures';
import { installNotificationFixture } from '../notificationFixture';

const packs = Array.from({ length: 3 }, (_, index) => ({
  id: `019e23ee-2d68-7000-8001-${String(index + 100).padStart(12, '0')}`,
  name: `Geometry pack ${index}`,
  description: 'A stable starter pack used for card geometry.',
  creator: { id: 'geometry-creator', username: 'geometrycreator' },
  memberCount: 3,
  memberOxyUserIds: [],
  useCount: 0,
}));

for (const width of [390, 1440]) {
  test(`starter pack rows match the column width at ${width}px`, async ({
    page,
    context,
    candidate,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await installNotificationFixture(context);
    await page.route(`${API_ORIGIN}/starter-packs**`, (route) =>
      route.fulfill({
        headers: {
          'access-control-allow-origin': APP_ORIGIN,
          'access-control-allow-credentials': 'true',
        },
        json: { items: packs, hasMore: false },
      }),
    );
    await page.goto('/explore/starter-packs');
    const card = page.getByTestId(`starterpack-${packs[0].id}`);
    await expect(card).toBeVisible();
    const cardBox = await card.boundingBox();
    const columnBox = await page.getByRole('tablist').first().boundingBox();
    expect(cardBox).not.toBeNull();
    expect(columnBox).not.toBeNull();
    const left = (cardBox?.x ?? 0) - (columnBox?.x ?? 0);
    const right =
      (columnBox?.x ?? 0) + (columnBox?.width ?? 0) - (cardBox?.x ?? 0) - (cardBox?.width ?? 0);
    expect(Math.abs(left)).toBeLessThanOrEqual(1);
    expect(Math.abs(right)).toBeLessThanOrEqual(1);
    expect(candidate.scriptErrors).toEqual([]);
  });
}

test('search starter-pack skeletons match the result row width', async ({
  page,
  context,
  candidate,
}) => {
  await page.setViewportSize({ width: 390, height: 900 });
  await installNotificationFixture(context);
  let release: () => void = () => {
    throw new Error('Search response gate was not initialized');
  };
  let markRequested: () => void = () => {
    throw new Error('Search request signal was not initialized');
  };
  const waitForRelease = new Promise<void>((resolve) => {
    release = resolve;
  });
  const requested = new Promise<void>((resolve) => {
    markRequested = resolve;
  });
  await page.route(`${API_ORIGIN}/starter-packs?**`, async (route) => {
    markRequested();
    await waitForRelease;
    await route.fulfill({
      headers: {
        'access-control-allow-origin': APP_ORIGIN,
        'access-control-allow-credentials': 'true',
      },
      json: { items: packs, hasMore: false },
    });
  });
  try {
    await page.goto('/search?q=uniquegeometrytest');
    await page.getByRole('tab', { name: 'Starter Packs', exact: true }).click();
    await requested;
    const skeleton = page.getByTestId('starter-pack-skeleton').first();
    await expect(skeleton).toBeVisible();
    const panel = page.getByTestId('mention-shell-panels-main');
    const [skeletonBox, panelBox] = await Promise.all([
      skeleton.boundingBox(),
      panel.boundingBox(),
    ]);
    if (!skeletonBox || !panelBox) throw new Error('The skeleton or its panel has no bounds');
    expect(Math.abs(skeletonBox.x - panelBox.x)).toBeLessThanOrEqual(1);
    expect(Math.abs(skeletonBox.width - panelBox.width)).toBeLessThanOrEqual(1);
  } finally {
    release();
  }
  await expect(page.getByTestId(`starterpack-${packs[0].id}`)).toBeVisible();
  expect(candidate.scriptErrors).toEqual([]);
});
