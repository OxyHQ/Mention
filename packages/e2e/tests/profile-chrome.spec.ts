import { PROFILE_HANDLE } from '../environment';
import { expect, contractTest as test } from '../fixtures';

// Geometry needs a stable avatar and enough rows to scroll, not whichever
// posts happen to be on the production account when the release runs.
const author = {
  id: '019e23ee-2d68-7000-8001-000000000078',
  username: PROFILE_HANDLE,
  kind: 'personal',
  trustScore: 42,
  name: { displayName: 'Profile geometry' },
  avatar: 'https://media.mention.earth/profile-geometry/avatar.svg',
};
test.beforeEach(async ({ page }) => {
  await page.route(author.avatar, (route) =>
    route.fulfill({
      contentType: 'image/svg+xml',
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128"><rect width="128" height="128" fill="blue"/></svg>',
    }),
  );
  await page.route(`https://api.oxy.so/profiles/username/${PROFILE_HANDLE}**`, (route) =>
    route.fulfill({ json: author }),
  );
  await page.route('**/feed/mtn?**', (route) =>
    route.fulfill({
      json: {
        items: Array.from({ length: 30 }, (_, index) => ({
          id: `019e23ee-2d68-7000-8000-${String(index + 100).padStart(12, '0')}`,
          user:
            index === 1
              ? {
                  ...author,
                  id: '019e23ee-2d68-7000-8001-000000000079',
                  username: 'geometry@example.social',
                  name: { displayName: 'Remote geometry' },
                  trustScore: undefined,
                  isFederated: true,
                  instance: 'example.social',
                }
              : author,
          authors: [],
          attachments: {},
          content: {
            text: `Profile geometry row ${index + 1}\nStable content for a scrollable profile.`,
          },
          metadata: {
            visibility: 'public',
            status: 'published',
            createdAt: '2026-10-01T12:00:00Z',
          },
          engagement: { likes: 0, downvotes: 0, boosts: 0, replies: 0 },
          viewerState: { isOwner: false, isLiked: false, isBoosted: false, isSaved: false },
        })),
        hasMore: false,
      },
    }),
  );
});

test('viewing a profile does not load the media editing sheet', async ({ page, candidate }) => {
  const pickerRequests: string[] = [];
  page.on('request', (request) => {
    if (/\/MediaPickerSheet-[0-9a-f]{32}\.js$/.test(new URL(request.url()).pathname)) {
      pickerRequests.push(request.url());
    }
  });
  await page.goto(`/@${PROFILE_HANDLE}`);
  await expect(page.getByTestId('profile-sticky-tabs')).toBeVisible();
  await expect(page.getByText('Profile geometry row 1', { exact: false }).first()).toBeVisible();
  expect(pickerRequests).toEqual([]);
  expect(candidate.scriptErrors).toEqual([]);
});

test('the profile avatar opens and reopens its image on the first click', async ({
  page,
  candidate,
}) => {
  await page.goto(`/@${PROFILE_HANDLE}`);
  const avatar = page.getByLabel('Profile avatar').first();
  const close = page.getByLabel('Close media viewer').first();
  await expect(avatar).toBeVisible();
  await expect(close).toHaveCount(0);

  await avatar.click();
  await expect(close).toBeVisible();
  await expect(page.locator(`img[src="${author.avatar}"]`).last()).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(close).not.toBeVisible();

  await avatar.click();
  await expect(close).toBeVisible();
  expect(candidate.scriptErrors).toEqual([]);
});

for (const width of [390, 1024, 1440]) {
  for (const colorScheme of ['light', 'dark'] as const) {
    test(`profile media and docked chrome share geometry (${width}, ${colorScheme})`, async ({
      page,
      candidate,
    }) => {
      await page.setViewportSize({ width, height: 800 });
      await page.emulateMedia({ colorScheme });
      await page.goto(`/@${PROFILE_HANDLE}`);
      const header = page.getByTestId('profile-page-header');
      const banner = page.getByTestId('profile-hero-cover');
      const summary = page.getByTestId('profile-hero-content');
      const tabs = page.getByTestId('profile-sticky-tabs');
      const fill = page.getByTestId('profile-page-header-docked-fill');
      await expect(tabs).toBeVisible();
      await page.evaluate(() => window.scrollTo(0, 0));
      if (width >= 500) {
        const sidebar = page.getByRole('complementary', { name: 'Sidebar', exact: true });
        const footer = sidebar.getByTestId('sidebar-footer');
        await expect(footer).toBeVisible();
        const [s, f] = await Promise.all([sidebar.boundingBox(), footer.boundingBox()]);
        expect(s && f ? s.y + s.height - f.y - f.height : Infinity).toBeLessThanOrEqual(24);
      }

      // The media starts behind the header; the header reserves no blank band.
      await expect
        .poll(async () => {
          const [h, b] = await Promise.all([header.boundingBox(), banner.boundingBox()]);
          return h && b ? Math.abs(h.y - b.y) : Infinity;
        })
        .toBeLessThan(1);

      // The avatar rises 45px into the banner, painted over it, and the tab
      // strip starts where the summary ends — no transform hole under it.
      const hero = await page.evaluate(() => {
        const cover = document
          .querySelector('[data-testid="profile-hero-cover"]')!
          .getBoundingClientRect();
        const content = document.querySelector('[data-testid="profile-hero-content"]')!;
        const avatar = [...content.querySelectorAll('img')].find(
          (img) => img.getBoundingClientRect().width >= 80,
        );
        if (!avatar) return null;
        const a = avatar.getBoundingClientRect();
        const hit = document.elementFromPoint(a.left + a.width / 2, cover.bottom - 10);
        return {
          overlap: cover.bottom - a.top,
          onTop: Boolean(hit && avatar.parentElement?.contains(hit)),
        };
      });
      expect(hero).not.toBeNull();
      expect(Math.abs(hero!.overlap - 41)).toBeLessThanOrEqual(2); // 45 minus the 4px ring
      expect(hero!.onTop).toBe(true);
      const [sb, tb] = await Promise.all([summary.boundingBox(), tabs.boundingBox()]);
      expect(sb && tb ? Math.abs(tb.y - (sb.y + sb.height)) : Infinity).toBeLessThan(1);

      // Wait for actual feed runway. Scrolling before posts arrive clamps to 0
      // and would accidentally inspect the resting chrome twice.
      await expect
        .poll(() => page.evaluate(() => document.documentElement.scrollHeight - innerHeight))
        .toBeGreaterThan(900);
      for (const offset of [600, 850]) {
        await page.evaluate((y) => window.scrollTo(0, y), offset);
        await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(offset);
        await expect
          .poll(async () => {
            const [h, t] = await Promise.all([header.boundingBox(), tabs.boundingBox()]);
            return h && t ? Math.abs(t.y - h.y - h.height) : Infinity;
          })
          .toBeLessThan(1);
        await expect(fill).toHaveCSS('opacity', '1');
        const headerFill = await fill.evaluate((node) => getComputedStyle(node).backgroundColor);
        expect(headerFill).not.toBe('rgba(0, 0, 0, 0)');
        await expect(tabs).toHaveCSS('background-color', headerFill);
        // Mask/border layers must not cover the interactive header islands.
        const back = page.getByTestId('profile-page-header-back');
        expect(
          await back.evaluate((node) => {
            const r = node.getBoundingClientRect();
            return node.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
          }),
        ).toBe(true);
      }
      expect(candidate.scriptErrors).toEqual([]);
    });
  }
}

for (const width of [390, 1440]) {
  test(`Posts stops at the tab strip without skipping the first post (${width}px)`, async ({
    page,
    candidate,
  }) => {
    await page.setViewportSize({ width, height: 800 });
    await page.goto(`/@${PROFILE_HANDLE}`);
    const firstPost = page.getByText('Profile geometry row 1', { exact: false }).first();
    await expect(firstPost).toBeVisible();
    await page.getByTestId('profile-stats').getByRole('button', { name: /Posts/ }).click();

    const header = page.getByTestId('profile-page-header');
    const summary = page.getByTestId('profile-hero-content');
    const tabs = page.getByTestId('profile-sticky-tabs');
    await expect
      .poll(async () => {
        const [h, s, t] = await Promise.all([
          header.boundingBox(),
          summary.boundingBox(),
          tabs.boundingBox(),
        ]);
        if (!h || !s || !t) return Infinity;
        return Math.max(Math.abs(h.y + h.height - t.y), Math.abs(s.y + s.height - t.y));
      })
      .toBeLessThan(2);
    expect(candidate.scriptErrors).toEqual([]);
  });
}

test('post authors share the ringless seal and align the Fediverse marker with the name', async ({
  page,
  candidate,
}) => {
  await page.goto(`/@${PROFILE_HANDLE}`);
  const centerDifference = (name: HTMLElement, label: string) => {
    const row = name.closest('a')?.parentElement?.parentElement;
    const mark = row?.querySelector(`[role="img"][aria-label="${label}"]`);
    if (!mark || mark.children.length !== 1 || mark.firstElementChild?.localName !== 'svg') {
      return Infinity;
    }
    const a = name.getBoundingClientRect();
    const b = mark.getBoundingClientRect();
    return Math.abs(a.top + a.height / 2 - (b.top + b.height / 2));
  };
  const authorName = page.getByRole('link', { name: 'Profile geometry', exact: true }).first();
  const remoteName = page.getByRole('link', { name: 'Remote geometry', exact: true }).first();
  await expect(authorName).toBeVisible();
  await expect(remoteName).toBeVisible();
  expect(
    await authorName.evaluate(centerDifference, 'This account has earned 42% trust.'),
  ).toBeLessThan(2);
  expect(
    await remoteName.evaluate(centerDifference, 'This account is from another network'),
  ).toBeLessThan(2);
  expect(candidate.scriptErrors).toEqual([]);
});

test('connection tabs share their header surface and span its full width', async ({
  page,
  candidate,
}) => {
  await page.route('**/profile/connections/**', (route) => route.fulfill({ json: { users: [] } }));
  await page.goto(`/@${PROFILE_HANDLE}/followers`);
  const header = page.getByTestId('profile-connections-header');
  const tabs = header.getByRole('tablist');
  await expect(tabs).toBeVisible();
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await expect
      .poll(async () => {
        const [bar, strip] = await Promise.all([header.boundingBox(), tabs.boundingBox()]);
        return bar && strip
          ? Math.abs(strip.x - bar.x) + Math.abs(strip.width - bar.width)
          : Infinity;
      })
      .toBeLessThan(1);
    const surface = await header.evaluate((element) => {
      const row = element.firstElementChild;
      return row && getComputedStyle(row).backgroundColor;
    });
    expect(surface).toBeTruthy();
    expect(surface).not.toBe('rgba(0, 0, 0, 0)');
  }
  await tabs.getByRole('tab', { name: 'Following', exact: true }).click();
  await expect(page).toHaveURL((url) => url.pathname === `/@${PROFILE_HANDLE}/following`);
  expect(candidate.scriptErrors).toEqual([]);
});

test('Experience and Starter Packs show illustrated states at Bloom’s default sizes', async ({
  page,
  candidate,
}) => {
  await page.route('**/starter-packs?**', (route) => route.fulfill({ json: { items: [] } }));
  await page.route('**/api/experience/users/**', (route) =>
    route.fulfill({ json: { items: [], nextCursor: null } }),
  );
  for (const [tab, title, description] of [
    ['experience', 'No experience yet', 'This person hasn’t added any experience yet.'],
    [
      'starter_packs',
      'No starter packs yet',
      'Starter packs shared by this account will appear here.',
    ],
  ]) {
    await page.goto(`/@${PROFILE_HANDLE}/${tab}`);
    const heading = page.getByRole('heading', { name: title, exact: true });
    const state = page.getByRole('group', { name: new RegExp(title) });
    await expect(heading).toHaveCSS('font-size', '16px');
    await expect(state.getByText(description, { exact: true })).toHaveCSS('font-size', '14px');
    await expect(state.locator('svg').first()).toBeVisible();
  }
  expect(candidate.scriptErrors).toEqual([]);
});

test('old federated profile links open the verified move destination', async ({
  page,
  candidate,
}) => {
  const old = 'move-old@old.example';
  const destination = 'move-new@new.example';
  const oldId = '019e23ee-2d68-7000-8001-000000000080';
  const destinationId = '019e23ee-2d68-7000-8001-000000000081';
  const targetUri = 'https://new.example/users/move-new';
  await page.route('**/profile/by-handle?**', (route) => {
    const current = new URL(route.request().url()).searchParams.get('handle') === destination;
    return route.fulfill({
      json: {
        profile: {
          id: current ? destinationId : oldId,
          username: current ? destination : old,
          name: { displayName: current ? 'Current profile' : 'Retired profile' },
          kind: 'personal',
          type: 'federated',
          isFederated: true,
        },
      },
    });
  });
  // The followers tab asks for the old account's list as soon as its id is known, before the
  // design payload that carries `movedTo` lands and the layout redirects.
  await page.route('**/profile/connections/**', (route) => route.fulfill({ json: { users: [] } }));
  await page.route('**/profile/design/**', (route) =>
    route.fulfill({
      json: {
        data: {
          privacy: { profileVisibility: 'public' },
          ...(new URL(route.request().url()).pathname.endsWith(oldId) && {
            remote: { movedTo: { handle: destination, actorUri: targetUri } },
          }),
        },
      },
    }),
  );
  await page.goto(`/@${old}/followers`);
  await expect(page).toHaveURL((url) => url.pathname === `/@${destination}`);
  await expect(page.getByRole('heading', { name: 'Current profile', exact: true })).toBeVisible();
  expect(candidate.scriptErrors).toEqual([]);
});
