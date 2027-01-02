import type { Locator, Page } from '@playwright/test';
import { expect, test } from '../fixtures';
import { APP_ORIGIN, PROFILE_HANDLE } from '../environment';
import { installDraftFixture } from '../draftFixture';
import { peableCheckoutSession } from '../fixtures/peableCheckoutSession';

const SESSION_ID = 'cs_0123456789abcdef01234567';
const headers = {
  'access-control-allow-origin': APP_ORIGIN,
  'access-control-allow-credentials': 'true',
  'access-control-allow-headers': '*',
  'access-control-allow-methods': 'GET,POST,OPTIONS',
};

const plainPost = {
  id: '019e23ee-2d68-7000-8000-000000000021',
  user: {
    id: '019e23ee-2d68-7000-8000-000000000022',
    username: 'boost-author',
    name: { displayName: 'Boost author' },
  },
  authors: [],
  content: { text: 'A post nobody has boosted.' },
  attachments: {},
  metadata: {
    visibility: 'public',
    status: 'published',
    createdAt: '2026-10-01T12:00:00.000Z',
    updatedAt: '2026-10-01T12:00:00.000Z',
  },
  engagement: { likes: 3, boosts: 1, replies: 0 },
  viewerState: {
    isOwner: false,
    isCollaborator: false,
    isLiked: false,
    isBoosted: false,
    isSaved: false,
  },
  permissions: { canReply: true, canDelete: false, canPin: false, canViewSources: false },
  promotionBalance: { currency: 'EUR', amount: 0 },
};
const boostedPost = {
  ...plainPost,
  id: '019e23ee-2d68-7000-8000-000000000023',
  content: { text: 'A post with money behind it.' },
  promotionBalance: { currency: 'EUR', amount: 12.34 },
  paidPromotion: {
    adId: 'boost_fixture',
    payer: { oxyUserId: 'boost-payer', handle: 'payer', displayName: 'Boost Payer' },
    isDonation: true,
  },
};

async function servePosts(page: Page) {
  await page.route('**/feed/mtn?**', (route) =>
    route.fulfill({ headers, json: { items: [boostedPost, plainPost], hasMore: false } }),
  );
  await page.route('**/feed/item/*', (route) =>
    route.fulfill({
      headers,
      json: route.request().url().includes(plainPost.id) ? plainPost : boostedPost,
    }),
  );
  await page.route('**/feed/thread-continuations/**', (route) =>
    route.fulfill({ headers, json: { items: [] } }),
  );
  await page.route('**/feed/replies/**', (route) =>
    route.fulfill({ headers, json: { items: [], hasMore: false } }),
  );
}

/** The amount on the Boost button is the disclosure: no reader may miss it, and it is not an ad label. */
async function expectDisclosure(page: Page) {
  const amount = page.getByRole('button', { name: 'Boost, €12.34 received' }).first();
  await expect(amount).toBeVisible();
  await expect(amount.getByText('€12.34', { exact: true })).toBeVisible();
  await expect(page.getByText('Promoted', { exact: true })).toHaveCount(0);
  return amount;
}

/** The content of a Boost dialog stands clear of both sides, which its title bar leaves to it. */
async function expectSideInsets(dialog: Locator, content: Locator) {
  await expect
    .poll(async () => {
      const [outer, inner] = [await dialog.boundingBox(), await content.boundingBox()];
      if (!outer || !inner) return 0;
      return Math.min(inner.x - outer.x, outer.x + outer.width - inner.x - inner.width);
    })
    .toBeGreaterThanOrEqual(16);
}

for (const width of [1440, 390]) {
  test(`a signed-in reader gets to Boost checkout without paying at ${width}px`, async ({
    page,
    context,
    candidate,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await installDraftFixture(context, { seedDrafts: false });
    await servePosts(page);
    const orders: unknown[] = [];
    let confirms = 0;
    await page.route(`**/posts/${boostedPost.id}/boost**`, (route) =>
      route.fulfill({
        headers,
        json: {
          eligible: true,
          ineligibleReasons: [],
          minimum: { currency: 'EUR', amount: 1 },
          // Most of it is spent, and the button keeps what the post received.
          remaining: { currency: 'EUR', amount: 1.5 },
          received: { currency: 'EUR', amount: 12.34 },
          boosters: [
            {
              oxyUserId: 'boost-payer',
              handle: 'payer',
              displayName: 'Boost Payer',
              contributedAt: '2026-10-01T12:00:00.000Z',
            },
          ],
        },
      }),
    );
    await page.route(`**/posts/${boostedPost.id}/boost/checkout`, (route) =>
      route.fulfill({
        headers,
        json: { termsVersion: 'fixture', minAmountMinorUnits: 100, maxAmountMinorUnits: 50000 },
      }),
    );
    await page.route(`**/posts/${boostedPost.id}/boost/contributions`, (route) => {
      if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
      orders.push(route.request().postDataJSON());
      return route.fulfill({
        headers,
        json: {
          contribution: { id: 'contribution_fixture', status: 'pending_payment' },
          checkout: {
            clientSecret: `${SESSION_ID}_secret_0123456789abcdef`,
            checkoutAmountMinorUnits: 500,
            currency: 'EUR',
            livemode: false,
          },
        },
      });
    });
    await page.route('**/v1/checkout_sessions/**', (route) => {
      if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
      if (route.request().method() !== 'GET') {
        confirms++;
        return route.abort();
      }
      return route.fulfill({
        headers,
        json: peableCheckoutSession({
          id: SESSION_ID,
          mode: 'payment',
          currency: 'EUR',
          amount: '500',
          merchant: 'Oxy Platforms, Inc.',
          item: 'Boost',
        }),
      });
    });

    await page.goto('/');
    const button = await expectDisclosure(page);
    await expect(page.getByRole('button', { name: 'Boost, €0.00 received' }).first()).toBeVisible();
    await page.screenshot({ path: `/tmp/mention-boost-feed-${width}.png` });
    await button.click();

    const sheet = page.getByRole('dialog', { name: 'Boost' });
    await expect(sheet.getByText('Boost Payer', { exact: true })).toBeVisible();
    await expect(
      page
        .getByRole('button', { name: 'Boost, €12.34 received', includeHidden: true })
        .first()
        .getByText('€12.34', { exact: true }),
    ).toBeVisible();
    const consents = sheet.getByRole('checkbox');
    await expect(consents).toHaveCount(2);
    for (const consent of await consents.all()) await expect(consent).not.toBeChecked();
    await expect(sheet.getByRole('link', { name: 'Terms', exact: true })).toBeVisible();
    const proceed = sheet.getByRole('button', { name: 'Continue to payment', exact: true });
    await expectSideInsets(sheet, proceed);
    await sheet.getByRole('textbox').fill('5');
    await expect(proceed).toBeDisabled();
    await page.screenshot({ path: `/tmp/mention-boost-sheet-${width}.png` });
    await consents.nth(0).click();
    await expect(proceed).toBeDisabled();
    await consents.nth(1).click();
    await expect(proceed).toBeEnabled();
    expect(orders).toEqual([]);
    await proceed.click();

    // Peable's sheet is open on the unpaid order. The test stops here.
    const payment = page.getByRole('dialog').last();
    await expect(payment.getByText('Pay Oxy Platforms, Inc.', { exact: true })).toBeVisible();
    await expect(payment.getByText('€5.00', { exact: true }).first()).toBeVisible();
    await expect(payment.getByRole('button', { name: 'Continue', exact: true })).toBeVisible();
    await page.screenshot({ path: `/tmp/mention-boost-checkout-${width}.png` });
    expect(orders).toEqual([
      expect.objectContaining({
        amount: 5,
        currency: 'EUR',
        political: false,
        immediateStartAcknowledged: true,
        termsVersion: 'fixture',
      }),
    ]);
    expect(confirms).toBe(0);
    expect(candidate.scriptErrors.filter((error) => error.startsWith('uncaught'))).toEqual([]);
  });
}

for (const width of [1280, 360]) {
  test(`Escape and the close button close the Boost refusal at ${width}px`, async ({
    page,
    context,
    candidate,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await installDraftFixture(context, { seedDrafts: false });
    await servePosts(page);
    await page.route(`**/posts/${plainPost.id}/boost**`, (route) =>
      route.fulfill({
        headers,
        json: {
          eligible: false,
          ineligibleReasons: ['buyer-protected'],
          minimum: { currency: 'EUR', amount: 5 },
          remaining: { currency: 'EUR', amount: 0 },
          received: { currency: 'EUR', amount: 0 },
          boosters: [],
        },
      }),
    );
    await page.goto('/');
    const button = page.getByRole('button', { name: 'Boost, €0.00 received' }).first();
    const sheet = page.getByRole('dialog', { name: 'Boost' });
    const refusal = sheet.getByText('Only accounts with a confirmed adult age can boost posts.');
    const close = [
      () => page.keyboard.press('Escape'),
      // Nothing in the dialog has the focus: a click on its text leaves it nowhere.
      async () => {
        await refusal.click();
        await page.keyboard.press('Escape');
      },
      () => sheet.getByRole('button', { name: 'Close', exact: true }).click(),
    ];
    for (const closeIt of close) {
      await button.click();
      await expect(refusal).toBeVisible();
      await expectSideInsets(sheet, refusal);
      await closeIt();
      await expect(sheet).toHaveCount(0);
    }
    expect(candidate.scriptErrors.filter((error) => error.startsWith('uncaught'))).toEqual([]);
  });
}

for (const path of ['/', `/p/${boostedPost.id}`]) {
  test(`a signed-out reader sees who boosted a post at ${path}`, async ({ page, candidate }) => {
    await page.setViewportSize({ width: 390, height: 900 });
    await servePosts(page);
    await page.goto(path);
    const button = await expectDisclosure(page);
    await page.screenshot({
      path: `/tmp/mention-boost-signed-out${path === '/' ? '-feed' : ''}.png`,
    });
    await button.click();
    const info = page.getByRole('dialog', { name: 'Post info' });
    await expect(info.getByText('Boost paid for by Boost Payer (@payer)')).toBeVisible();
    await expect(info.getByRole('link', { name: 'Terms', exact: true })).toBeVisible();
    await expectSideInsets(info, info.getByText('Boost paid for by Boost Payer (@payer)'));
    await page.screenshot({ path: `/tmp/mention-boost-info${path === '/' ? '-feed' : ''}.png` });
    expect(candidate.scriptErrors.filter((error) => error.startsWith('uncaught'))).toEqual([]);
  });
}

test('a signed-out reader is asked to sign in from a post nobody has boosted', async ({
  page,
  candidate,
}) => {
  await page.setViewportSize({ width: 390, height: 900 });
  const { promotionBalance: _, ...anonymousPost } = plainPost;
  await page.route('**/feed/mtn?**', (route) =>
    route.fulfill({ headers, json: { items: [anonymousPost], hasMore: false } }),
  );
  await page.goto('/');
  await page.getByRole('button', { name: 'Boost, €0.00 received' }).first().click();
  await expect(page.getByRole('dialog', { name: 'AccountDialog' })).toBeVisible();
  expect(candidate.scriptErrors.filter((error) => error.startsWith('uncaught'))).toEqual([]);
});

const poster = `data:image/svg+xml,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720"><rect width="1280" height="720" fill="#3b6ea5"/></svg>',
)}`;
const boostedVideo = {
  ...boostedPost,
  content: {
    title: 'A film with money behind it',
    text: 'A film with money behind it',
    media: [
      { id: 'photo-fixture', type: 'image', url: poster, thumbUrl: poster },
      {
        id: 'video-fixture',
        type: 'video',
        url: 'https://media.example.test/fixture.mp4',
        posterUrl: poster,
        thumbUrl: poster,
        width: 1280,
        height: 720,
        durationSec: 95,
      },
    ],
  },
  engagement: { ...boostedPost.engagement, views: 1234 },
};

/** Compact cards have no Boost button: the same amount stands on the card itself. */
for (const width of [1440, 390]) {
  test(`compact cards keep the amount of a boosted post at ${width}px`, async ({
    page,
    context,
    candidate,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await installDraftFixture(context, { seedDrafts: false });
    await page.route(`https://api.oxy.so/profiles/username/${PROFILE_HANDLE}**`, (route) =>
      route.fulfill({
        headers,
        json: {
          id: boostedVideo.user.id,
          username: PROFILE_HANDLE,
          kind: 'personal',
          name: { displayName: 'Boost author' },
        },
      }),
    );
    const plainVideo = { ...plainPost, content: boostedVideo.content };
    await page.route('**/feed/mtn?**', (route) =>
      route.fulfill({
        headers,
        json: {
          items: [boostedVideo, plainVideo],
          hasMore: false,
        },
      }),
    );
    await page.route('**/feed/item/*', (route) => route.fulfill({ headers, json: boostedVideo }));
    const amounts = page.getByTestId('boost-amount').filter({ visible: true });

    for (const [path, count] of [
      [`/@${PROFILE_HANDLE}/media`, 2],
      [`/@${PROFILE_HANDLE}/videos`, 1],
      ['/watch/videos', 1],
      [`/compose?quotePostId=${boostedVideo.id}`, 1],
    ] as const) {
      await page.goto(path);
      await expect(amounts).toHaveText(Array(count).fill('€12.34'));
      await expect(page.getByText('Promoted', { exact: true })).toHaveCount(0);
      const name = path.split('?')[0].slice(1).replace(/\W+/g, '-');
      await page.screenshot({ path: `/tmp/mention-boost-card-${name}-${width}.png` });
    }
    expect(candidate.scriptErrors.filter((error) => error.startsWith('uncaught'))).toEqual([]);
  });
}
