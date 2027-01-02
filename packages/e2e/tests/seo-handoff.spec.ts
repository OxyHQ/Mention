/** Browser contract between the real backend renderer and the candidate Expo build. */
import { test, expect, type BrowserContext } from '@playwright/test';
import { closeContractPages, installContractApi } from '../contractApi';
import { appRoutePolicy } from '../../backend/src/services/webshell/appRoutePolicy';
import {
  mapHomepageOg,
  renderShellWithOg,
  type OgData,
} from '../../backend/src/services/webshell/webShellRenderer';
import {
  prerenderHideHtml,
  injectPrerender,
  postPath,
  prerenderPost,
  prerenderStyle,
  renderPrerenderPost,
} from '../../backend/src/services/webshell/prerender';
import { API_ORIGIN, APP_ORIGIN, CANDIDATE_ORIGIN, PROFILE_HANDLE } from '../environment';

const profilePath = `/@${PROFILE_HANDLE}`;
const profile: OgData = {
  title: `Nate (@${PROFILE_HANDLE}) on Mention`,
  description: 'Public profile rendered before JavaScript.',
  url: `${APP_ORIGIN}${profilePath}`,
  type: 'profile',
  robots: 'index,follow',
  jsonLd: {
    '@context': 'https://schema.org',
    '@type': 'ProfilePage',
    mainEntity: { '@type': 'Person', name: 'Nate' },
  },
};

// `serveDocument` proxies EVERY request to the app's origin through
// `route.fetch`, including large assets a page may still be downloading when
// its test finishes (an empty state's sticker pulls dotLottie's 1.2 MB
// WebAssembly renderer). Closing the context under such a request made the
// handler's `response.body()` throw "Response has been disposed" and fail a
// test whose assertions had all passed. Dropping the routes first, ignoring
// what is still in flight, is Playwright's own answer to exactly that.
const unexpectedSeoRequests = new WeakMap<BrowserContext, string[]>();
test.afterEach(async ({ context }) => {
  await closeContractPages(context);
  await context.unrouteAll({ behavior: 'ignoreErrors' });
  expect(unexpectedSeoRequests.get(context) ?? []).toEqual([]);
});

// These tests own the renderer/hydration contract, not production feed availability.
// Keep their data stable and avoid charging every metadata variant to the live
// anonymous API budget; dedicated feed/profile flows and preflight remain live.
const seoAuthor = {
  id: '019e23ee-2d68-7000-8001-000000000077',
  username: PROFILE_HANDLE,
  kind: 'personal',
  name: { displayName: 'Nate' },
};
const seoPost = {
  id: '019e23ee-2d68-7000-8000-000000000077',
  user: seoAuthor,
  authors: [],
  attachments: {},
  content: { text: 'Public SEO navigation fixture' },
  metadata: { visibility: 'public', status: 'published', createdAt: '2026-10-01T12:00:00Z' },
  engagement: { likes: 0, boosts: 0, replies: 0 },
  viewerState: { isOwner: false, isLiked: false, isBoosted: false, isSaved: false },
};

async function serveDocument(
  context: BrowserContext,
  path: string,
  og: OgData | null,
  /** The server's first-frame layer, as the web shell adds it to a post page. */
  layer = '',
) {
  unexpectedSeoRequests.set(context, await installContractApi(context));
  await context.route(`${API_ORIGIN}/feed/mtn?**`, (route) =>
    route.fulfill({ json: { items: [seoPost], hasMore: false } }),
  );
  await context.route(`${API_ORIGIN}/feed/item/${seoPost.id}`, (route) =>
    route.fulfill({ json: seoPost }),
  );
  await context.route(`${API_ORIGIN}/profile/design/**`, (route) =>
    route.fulfill({ json: { privacy: { profileVisibility: 'public' } } }),
  );
  await context.route(`https://api.oxy.so/profiles/username/${PROFILE_HANDLE}**`, (route) =>
    route.fulfill({ json: seoAuthor }),
  );

  await context.route(
    (url) => url.origin === APP_ORIGIN,
    async (route) => {
      const url = new URL(route.request().url());
      const response = await route.fetch({
        url: `${CANDIDATE_ORIGIN}${url.pathname}${url.search}`,
      });
      const headers = { ...response.headers() };
      for (const header of ['content-encoding', 'content-length', 'transfer-encoding'])
        delete headers[header];
      const isDocument = route.request().isNavigationRequest() && url.pathname === path;
      let status = response.status();
      // The edge serves the same shell for missing routes. The apex supplies its status.
      if (isDocument && status === 200) {
        const policy = appRoutePolicy(path);
        status = policy.status;
        if (policy.noindex) headers['x-robots-tag'] = 'noindex';
      }
      const body = isDocument
        ? injectPrerender(
            renderShellWithOg(
              layer
                ? (await response.text()).replace(
                    '</head>',
                    `${prerenderHideHtml()}${prerenderStyle()}</head>`,
                  )
                : await response.text(),
              og,
            ),
            layer,
          )
        : await response.body();
      await route.fulfill({ status, headers, body });
    },
  );
}

test('server metadata leaves the application body unchanged without JavaScript', async ({
  browser,
}) => {
  const context = await browser.newContext({ javaScriptEnabled: false });
  try {
    await serveDocument(context, profilePath, profile);
    const page = await context.newPage();
    await page.goto(`${APP_ORIGIN}${profilePath}`);
    await expect(
      page.locator('[data-mention-seo-fallback], body > main, body > article'),
    ).toHaveCount(0);
    await expect(page.locator('#root')).toHaveCSS('visibility', 'visible');
    expect(await page.locator('body').textContent()).not.toContain(profile.description);
    await expect(page.locator('link[rel="canonical"]')).toHaveCount(1);
    expect(await page.locator('script[type="application/ld+json"]').textContent()).toContain(
      'ProfilePage',
    );
  } finally {
    // This test owns its context; fixture teardown cleans a different one.
    await context.unrouteAll({ behavior: 'ignoreErrors' });
    await context.close();
  }
});

test('loaded profile adopts one head and navigation drops the old profile schema', async ({
  context,
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await serveDocument(context, profilePath, profile);
  let releaseProfile!: () => void;
  const profileGate = new Promise<void>((resolve) => {
    releaseProfile = resolve;
  });
  let profileRequested = false;
  await page.route(`https://api.oxy.so/profiles/username/${PROFILE_HANDLE}**`, async (route) => {
    profileRequested = true;
    await profileGate;
    await route.fallback();
  });
  await page.goto(`${APP_ORIGIN}${profilePath}`, { waitUntil: 'domcontentloaded' });
  await expect.poll(() => profileRequested).toBe(true);
  await expect(
    page.locator('[data-mention-seo-fallback], body > main, body > article'),
  ).toHaveCount(0);
  await expect(page.locator('#root')).toHaveCSS('visibility', 'visible');
  expect(await page.locator('body').textContent()).not.toContain(profile.description);
  await expect(page.locator('link[rel="canonical"]')).toHaveCount(1);
  releaseProfile();
  await expect(page.locator('link[rel="canonical"][data-rh="true"]')).toHaveCount(1);
  await expect(page.locator('#root')).toBeVisible();
  await expect(page).toHaveTitle(new RegExp(`\\(@${PROFILE_HANDLE}\\)`));
  await expect(page.locator('link[rel="canonical"]')).toHaveCount(1);
  await expect(page.locator('meta[property="og:url"]')).toHaveCount(1);
  await expect(page.locator('script[type="application/ld+json"]')).toHaveCount(1);
  await page.locator('[data-testid="sidebar-item-explore"]:visible').click();
  await expect(page).toHaveURL(/\/explore(?:\?|$)/);
  await expect(page.locator('link[rel="canonical"]')).toHaveCount(1);
  await expect(page.locator('link[rel="canonical"]')).toHaveAttribute(
    'href',
    `${APP_ORIGIN}/explore`,
  );
  await expect(page.locator('meta[property="og:url"]')).toHaveCount(1);
  await expect(page.locator('script[type="application/ld+json"]')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('a profile is a crawlable page: its name is the heading and its posts and authors are links', async ({
  context,
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await serveDocument(context, profilePath, profile);
  await page.goto(`${APP_ORIGIN}${profilePath}`);

  await expect(page.locator('h1')).toHaveCount(1);
  // A crawler follows anchors, never press handlers: a post reachable only by
  // tapping its row is reachable by no search engine.
  const postLink = page.locator('a[href^="/p/"]').first();
  await expect(postLink).toBeVisible();
  await expect(page.locator('a[href^="/@"]').first()).toBeAttached();

  // A plain click is still an in-app navigation, not a document load.
  const href = await postLink.getAttribute('href');
  await page.evaluate(() => {
    (window as unknown as { __sameDocument: boolean }).__sameDocument = true;
  });
  await postLink.click();
  await expect(page).toHaveURL(`${APP_ORIGIN}${href}`);
  expect(
    await page.evaluate(() => (window as unknown as { __sameDocument?: boolean }).__sameDocument),
  ).toBe(true);
  expect(errors).toEqual([]);
});

test('post hydration cannot loosen authoritative noindex or publish a warning-gated body', async ({
  context,
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const id = 'c186e8a0-e9a5-4e84-9c97-15b285a77777';
  const path = `/p/${id}`;
  await serveDocument(context, path, {
    title: 'Sensitive post on Mention',
    description: 'Content warning',
    url: `${APP_ORIGIN}${path}`,
    type: 'article',
    robots: 'noindex,nofollow',
  });
  // The API DTO deliberately lacks the raw federation warning that the server
  // SEO gate saw: public visibility alone must never override that decision.
  await page.route(`**/feed/item/${id}`, async (route) =>
    route.fulfill({
      json: {
        id,
        type: 'post',
        user: {
          id: 'seo-fixture-user',
          username: 'seo-fixture',
          name: { displayName: 'SEO Fixture' },
        },
        authors: [],
        attachments: {},
        viewerState: {
          isOwner: false,
          isCollaborator: false,
          isLiked: false,
          isBoosted: false,
          isSaved: false,
          isFollowingAuthor: false,
        },
        content: { text: 'WARNING_GATED_BODY_MUST_NOT_ENTER_HEAD', media: [] },
        metadata: { visibility: 'public', status: 'published', createdAt: '2026-01-01T00:00:00Z' },
        engagement: { likes: 0, replies: 0, boosts: 0, views: 0 },
      },
    }),
  );
  await page.goto(`${APP_ORIGIN}${path}`);
  await expect(page.locator('meta[name="robots"][data-rh="true"]')).toHaveAttribute(
    'content',
    'noindex,nofollow',
  );
  await expect(page.locator('meta[name="description"]')).toHaveAttribute(
    'content',
    'Content warning',
  );
  await expect(page.locator('link[rel="canonical"]')).toHaveCount(1);
  await expect(page.locator('script[type="application/ld+json"]')).toHaveCount(0);
  expect(await page.locator('head').innerHTML()).not.toContain(
    'WARNING_GATED_BODY_MUST_NOT_ENTER_HEAD',
  );
  expect(errors).toEqual([]);
});

for (const initialRestricted of [true, false]) {
  test(`unknown profile privacy stays conservative while appearance is delayed and fails (server restriction=${initialRestricted})`, async ({
    context,
    page,
  }) => {
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await serveDocument(
      context,
      profilePath,
      initialRestricted
        ? {
            ...profile,
            robots: 'noindex,nofollow',
            description: 'Profile unavailable',
            jsonLd: undefined,
          }
        : null,
    );
    await page.route(`https://api.oxy.so/profiles/username/${PROFILE_HANDLE}**`, async (route) =>
      route.fulfill({
        json: {
          id: 'seo-private-profile',
          username: PROFILE_HANDLE,
          kind: 'personal',
          name: { displayName: 'Nate' },
          bio: 'PRIVATE_BIO_MUST_NOT_ENTER_HEAD',
          avatar: 'https://example.com/PRIVATE_AVATAR.jpg',
        },
      }),
    );
    let releaseAppearance!: () => void;
    let requested = false;
    const gate = new Promise<void>((resolve) => {
      releaseAppearance = resolve;
    });
    await page.route('**/profile/design/**', async (route) => {
      requested = true;
      await gate;
      await route.fulfill({ status: 503, json: { error: 'Unavailable' } });
    });
    await page.goto(`${APP_ORIGIN}${profilePath}`);
    await expect.poll(() => requested).toBe(true);
    await expect(page.locator('meta[name="robots"][data-rh="true"]')).toHaveAttribute(
      'content',
      'noindex,nofollow',
    );
    await expect(page.locator('script[type="application/ld+json"]')).toHaveCount(0);
    expect(await page.locator('head').innerHTML()).not.toMatch(/PRIVATE_BIO|PRIVATE_AVATAR/);
    const failed = page.waitForResponse(
      (response) => response.url().includes('/profile/design/') && response.status() === 503,
    );
    releaseAppearance();
    await failed;
    await expect(page.locator('meta[name="robots"]')).toHaveAttribute(
      'content',
      'noindex,nofollow',
    );
    expect(await page.locator('head').innerHTML()).not.toMatch(/PRIVATE_BIO|PRIVATE_AVATAR/);
    expect(errors).toEqual([]);
  });
}

test('a verified alias waits for readiness and adopts the primary canonical', async ({
  context,
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const username = 'seoalias@instagram.com';
  const alias = 'seoalias@threads.net';
  const path = `/@${alias}`;
  const canonical = `${APP_ORIGIN}/@${encodeURIComponent(username)}`;
  await serveDocument(context, path, {
    ...profile,
    url: canonical,
    title: 'SEO Alias',
  });
  let release!: () => void;
  let requested = false;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route('**/profile/by-handle?**', async (route) => {
    requested = true;
    await gate;
    await route.fulfill({
      json: {
        profile: {
          id: 'seo-alias-person',
          username,
          type: 'federated',
          isFederated: true,
          name: { displayName: 'SEO Alias' },
          bio: 'Alias profile',
          redirectedUserIds: [],
          externalIdentities: [
            {
              canonicalAcct: username,
              network: 'instagram.com',
              protocol: 'activitypub',
              actorUri: 'https://bridge.example/users/seoalias',
              transportAcct: 'seoalias@bridge.example',
              sourceUserId: 'seo-alias-instagram',
            },
            {
              canonicalAcct: alias,
              network: 'threads.net',
              protocol: 'activitypub',
              actorUri: 'https://threads.net/ap/users/seoalias',
              transportAcct: alias,
              sourceUserId: 'seo-alias-threads',
            },
          ],
        },
      },
    });
  });
  await page.goto(`${APP_ORIGIN}${path}`, { waitUntil: 'domcontentloaded' });
  await expect.poll(() => requested).toBe(true);
  await expect(
    page.locator('[data-mention-seo-fallback], body > main, body > article'),
  ).toHaveCount(0);
  await expect(page.locator('#root')).toHaveCSS('visibility', 'visible');
  expect(await page.locator('body').textContent()).not.toContain(profile.description);
  await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href', canonical);
  release();
  await expect(page.locator('link[rel="canonical"][data-rh="true"]')).toHaveAttribute(
    'href',
    canonical,
  );
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', 'index,follow');
  await page.locator('[data-testid="sidebar-item-explore"]:visible').click();
  await expect(page).toHaveURL(/\/explore(?:\?|$)/);
  await expect(page.locator('link[rel="canonical"]')).toHaveAttribute(
    'href',
    `${APP_ORIGIN}/explore`,
  );
  await expect(page.locator('script[type="application/ld+json"]')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('a retired channel URL stays a non-indexable 404 without a redirect', async ({
  context,
  page,
}) => {
  const path = '/c/seochannel';
  await serveDocument(context, path, null);
  const response = await page.goto(`${APP_ORIGIN}${path}`);
  expect(response?.status()).toBe(404);
  expect(response?.headers()['x-robots-tag']).toBe('noindex');
  await expect(page.getByText('This page does not exist', { exact: true })).toBeVisible();
  await expect(page.locator('meta[name="robots"][data-rh="true"]')).toHaveAttribute(
    'content',
    'noindex,follow',
  );
  await expect(page).toHaveURL(`${APP_ORIGIN}${path}`);
});

test('a publication indexes its profile and keeps that canonical on its Media tab', async ({
  context,
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.route(`${API_ORIGIN}/channels/seo-channel/writers`, (route) =>
    route.fulfill({ status: 404, json: { message: 'Writers not disclosed' } }),
  );
  const handle = 'seochannel';
  const path = `/@${handle}`;
  await serveDocument(context, path, {
    ...profile,
    url: `${APP_ORIGIN}${path}`,
    title: 'SEO Channel',
  });
  await page.route(`https://api.oxy.so/profiles/username/${handle}**`, async (route) =>
    route.fulfill({
      json: {
        id: 'seo-channel',
        username: handle,
        kind: 'channel',
        name: { displayName: 'SEO Channel' },
      },
    }),
  );
  await page.goto(`${APP_ORIGIN}${path}`);
  await expect(page.locator('meta[name="robots"][data-rh="true"]')).toHaveAttribute(
    'content',
    'index,follow',
  );
  const media = page.getByRole('tab', { name: 'Media', exact: true });
  await expect(media).toBeVisible();
  await media.focus();
  await page.keyboard.press('Enter');
  await expect(media).toHaveAttribute('aria-selected', 'true');
  await expect(page).toHaveURL(`${APP_ORIGIN}${path}/media`);
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', 'noindex,follow');
  await expect(page.locator('link[rel="canonical"]')).toHaveAttribute(
    'href',
    `${APP_ORIGIN}${path}`,
  );
  await page.getByRole('tab', { name: 'Posts', exact: true }).click();
  await expect(page).toHaveURL(`${APP_ORIGIN}${path}`);
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', 'index,follow');
  await expect(page.locator('link[rel="canonical"]')).toHaveAttribute(
    'href',
    `${APP_ORIGIN}${path}`,
  );
  expect(errors).toEqual([]);
});

test('delayed application scripts never display a separate SEO screen', async ({
  context,
  page,
}) => {
  await serveDocument(context, profilePath, profile);
  let release!: () => void;
  let blocked = false;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route('**/_expo/static/js/**', async (route) => {
    blocked = true;
    await gate;
    await route.fallback();
  });
  await page.goto(`${APP_ORIGIN}${profilePath}`, { waitUntil: 'commit' });
  await expect.poll(() => blocked).toBe(true);
  await expect(page.locator('#root')).toHaveCSS('visibility', 'visible');
  await expect(
    page.locator('[data-mention-seo-fallback], body > main, body > article'),
  ).toHaveCount(0);
  expect(await page.locator('body').textContent()).not.toContain(profile.description);
  await expect(page.locator('link[rel="canonical"][data-mention-seo="true"]')).toHaveCount(1);
  release();
  await expect(page.locator('link[rel="canonical"][data-rh="true"]')).toHaveCount(1);
  await expect(page.locator('#root')).toBeVisible();
  await expect(
    page.locator('[data-mention-seo-fallback], body > main, body > article'),
  ).toHaveCount(0);
});

test('homepage raw head advertises a real JPEG and transfers ownership on profile navigation', async ({
  context,
  page,
  request,
}) => {
  const response = await request.get(`${CANDIDATE_ORIGIN}/`);
  const shell = await response.text();
  expect(shell).not.toContain('rel="canonical"');
  const html = renderShellWithOg(shell, mapHomepageOg());
  expect(html.slice(html.indexOf('<body'))).toBe(shell.slice(shell.indexOf('<body')));
  const head = html.split('</head>')[0];
  expect(head).toContain(`property="og:image" content="${APP_ORIGIN}/og-image.jpg"`);
  expect(head).toContain('property="og:image:width" content="1200"');
  expect(head).toContain('property="og:image:height" content="630"');
  expect(head).toContain('property="og:image:type" content="image/jpeg"');
  const alt = head.match(/property="og:image:alt" content="([^"]+)"/)?.[1] ?? '';
  expect(alt).toContain('blue Mention mark');
  expect(head).toContain(`name="twitter:image:alt" content="${alt}"`);
  expect(head).toContain('name="twitter:card" content="summary_large_image"');
  const image = await request.get(`${CANDIDATE_ORIGIN}/og-image.jpg`);
  expect(image.status()).toBe(200);
  expect(image.headers()['content-type']).toContain('image/jpeg');
  expect([...(await image.body()).subarray(0, 3)]).toEqual([255, 216, 255]);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await serveDocument(context, '/', mapHomepageOg());
  await page.goto(APP_ORIGIN);
  await expect(page.locator('link[rel="canonical"][data-rh="true"]')).toHaveAttribute(
    'href',
    `${APP_ORIGIN}/`,
  );
  await expect(page.locator('meta[property="og:image"]')).toHaveCount(1);
  await expect(page.locator('link[rel="canonical"]')).toHaveCount(1);
  const dimensions = await page.evaluate(async () => {
    const image = new Image();
    image.src = '/og-image.jpg';
    await image.decode();
    return [image.naturalWidth, image.naturalHeight];
  });
  expect(dimensions).toEqual([1200, 630]);
  await expect(page.locator('meta[property="og:image:width"]')).toHaveAttribute(
    'content',
    String(dimensions[0]),
  );
  await expect(page.locator('meta[property="og:image:height"]')).toHaveAttribute(
    'content',
    String(dimensions[1]),
  );
  await expect(page.locator('meta[property="og:image:type"]')).toHaveAttribute(
    'content',
    'image/jpeg',
  );
  await expect(page.locator('meta[property="og:image:alt"]')).toHaveAttribute('content', alt);
  await expect(page.locator('meta[name="twitter:image:alt"]')).toHaveAttribute('content', alt);
  const author = page
    .locator('[data-post-uri]')
    .first()
    .getByRole('link', {
      name: `@${PROFILE_HANDLE}`,
      exact: true,
    });
  await expect(author).toHaveAttribute('href', profilePath);
  await author.click();
  await expect(page).toHaveURL(`${APP_ORIGIN}${profilePath}`);
  await expect(page.getByRole('tab', { name: 'Posts', exact: true })).toBeVisible();
  await expect(page.locator('link[rel="canonical"]')).toHaveCount(1);
  await expect(page.locator('link[rel="canonical"]')).toHaveAttribute(
    'href',
    `${APP_ORIGIN}${profilePath}`,
  );
  await expect(page.locator('meta[property="og:url"]')).toHaveCount(1);
  await expect(page.locator('meta[property="og:image"]')).toHaveCount(1);
  const profileImage = await page.locator('meta[property="og:image"]').getAttribute('content');
  await expect(page.locator('meta[property="og:image:width"]')).toHaveCount(
    profileImage === `${APP_ORIGIN}/og-image.jpg` ? 1 : 0,
  );
  await expect(page.locator('[data-mention-seo="true"]')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('a JavaScript reader sees only the app while the static post waits for hydration', async ({
  context,
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const path = `/p/${seoPost.id}`;
  const layer = renderPrerenderPost(
    prerenderPost(seoPost as unknown as Parameters<typeof prerenderPost>[0]),
    postPath(seoPost.id),
  );
  await serveDocument(context, path, null, layer);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let blocked = false;
  await page.route('**/_expo/static/js/**', async (route) => {
    blocked = true;
    await gate;
    await route.fallback();
  });
  const frame = page.locator('#mention-prerender');
  try {
    await page.goto(`${APP_ORIGIN}${path}`, { waitUntil: 'commit' });
    await expect.poll(() => blocked).toBe(true);
    // The static post stays crawlable but must never paint over the application.
    await expect(frame).toContainText(seoPost.content.text);
    await expect(frame.locator(`a[href="/@${PROFILE_HANDLE}"]`).first()).toBeAttached();
    await expect(frame).toBeHidden();
    await expect(page.locator('#root')).toHaveCSS('visibility', 'visible');
  } finally {
    release();
  }
  await expect(page.locator('#root h1').first()).toBeVisible();
  await expect(page.locator('#root')).toContainText(seoPost.content.text);
  await expect(frame).toHaveCount(0);
  await expect(page.locator('#mention-prerender-style')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('a signed-in reader never sees the first frame', async ({ context, page }) => {
  const path = `/p/${seoPost.id}`;
  const layer = renderPrerenderPost(
    prerenderPost(seoPost as unknown as Parameters<typeof prerenderPost>[0]),
    postPath(seoPost.id),
  );
  await serveDocument(context, path, null, layer);
  // A browser holding an Oxy session (`@oxy.so/core`'s durable auth state).
  await page.addInitScript(() => {
    localStorage.setItem('oxy.auth.v1', JSON.stringify({ sessionId: 's', userId: 'u' }));
  });
  await page.route('**/_expo/static/js/**', (route) => route.abort());
  await page.goto(`${APP_ORIGIN}${path}`, { waitUntil: 'domcontentloaded' });
  const frame = page.locator('#mention-prerender');
  await expect(frame).toBeAttached();
  await expect(frame).toBeHidden();
});

test('without JavaScript the first frame is the readable page', async ({ browser }) => {
  const context = await browser.newContext({ javaScriptEnabled: false });
  try {
    const path = `/p/${seoPost.id}`;
    const layer = renderPrerenderPost(
      prerenderPost(seoPost as unknown as Parameters<typeof prerenderPost>[0]),
      postPath(seoPost.id),
    );
    await serveDocument(context, path, null, layer);
    const page = await context.newPage();
    await page.goto(`${APP_ORIGIN}${path}`);
    const frame = page.locator('#mention-prerender');
    await expect(frame).toBeVisible();
    await expect(frame.locator('h1')).toBeVisible();
    await expect(frame.locator('h1')).toHaveText(seoAuthor.name.displayName);
    await expect(frame.locator(`a[href="/@${PROFILE_HANDLE}"]`).first()).toBeVisible();
    await expect(frame).toContainText(seoPost.content.text);
  } finally {
    await context.unrouteAll({ behavior: 'ignoreErrors' });
    await context.close();
  }
});
