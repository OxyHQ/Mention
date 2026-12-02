/** Real profile/grid/query observers; the commerce API boundary is a seller-curation fixture. */
import { APP_ORIGIN, PROFILE_HANDLE } from '../environment';
import { expect, contractTest as test } from '../fixtures';
import { installCommerceProfile } from '../commerceFixture';

const storeRef = { kind: 'store', id: 'featured-store' };
const collection = (id: string) => ({
  ref: { kind: 'collection', id },
  store: storeRef,
  title: `Shelf ${id}`,
  description: null,
  image: null,
  url: `https://mercaria.co/collections/${id}`,
});
const product = (id: string) => ({
  ref: { kind: 'product', id },
  title: `Featured product ${id}`,
  primaryImage: null,
  price: { amount: 12900, currency: 'EUR' },
  compareAtPrice: null,
  priceRange: null,
  availability: 'in_stock',
  condition: { key: 'new', group: 'new' },
  seller: {
    kind: 'store',
    store: storeRef,
    handle: 'fixture',
    name: 'Fixture shop',
    logoUrl: null,
  },
  url: `https://mercaria.co/products/${id}`,
  description: '',
  images: [],
  purchaseOptions: [],
  updatedAt: '2026-10-28T00:00:00Z',
  viewer: null,
});

test('seller shelf order survives pagination and removed or failing shelves stop presenting products', async ({
  page,
  context,
  candidate,
}) => {
  await installCommerceProfile(context);
  let selected = ['b', 'a'];
  let outage = false;
  let pendingPage = false;
  let canceledPage = false;
  let featuredRequestedAt: number | undefined;
  let releasePage: (() => Promise<void>) | undefined;
  const batches: number[] = [];
  const catalogQueries: URLSearchParams[] = [];
  page.on('requestfailed', (request) => {
    if (request.url().includes('cursor=b-next')) canceledPage = true;
  });
  await page.clock.install();
  await context.route('**/commerce/**', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const headers = {
      'access-control-allow-origin': APP_ORIGIN,
      'access-control-allow-credentials': 'true',
      'access-control-allow-methods': 'GET,POST,OPTIONS',
      'access-control-allow-headers': '*',
    };
    const json = (body: unknown, status = 200) => route.fulfill({ headers, json: body, status });
    if (request.method() === 'OPTIONS') return route.fulfill({ headers, status: 204 });
    if (url.pathname.endsWith('/hydrate')) {
      const refs = request.postDataJSON().refs as { id: string }[];
      batches.push(refs.length);
      return json({
        items: refs.map((ref) => {
          const item = product(ref.id);
          return { state: 'available', ref: item.ref, product: item, url: item.url };
        }),
      });
    }
    if (url.pathname.includes('/metrics/')) return route.fulfill({ headers, status: 204 });
    if (url.pathname.endsWith('/featured-collections')) {
      featuredRequestedAt = Date.now();
      return json({ items: selected.map(collection), nextCursor: null });
    }
    if (url.pathname.includes('/featured-collections/') && url.pathname.endsWith('/products')) {
      expect(url.searchParams.get('limit')).toBe('6');
      const id = url.pathname.split('/').at(-2);
      if (!id) throw new Error('Missing collection id in fixture request');
      if (!selected.includes(id)) return json({ message: 'Withdrawn' }, 404);
      if (outage) return json({ message: 'Unavailable' }, 503);
      if (url.searchParams.has('cursor')) {
        pendingPage = true;
        await new Promise<void>((resolve) => {
          releasePage = async () => {
            await json({ items: [product('late')], nextCursor: null });
            resolve();
          };
        });
        return;
      }
      return json({ items: [product(id)], nextCursor: id === 'b' ? 'b-next' : null });
    }
    if (url.pathname.endsWith('/products')) {
      catalogQueries.push(new URLSearchParams(url.searchParams));
      return json({
        items: url.searchParams.get('query') ? [product('filtered')] : [],
        nextCursor: null,
      });
    }
    if (url.pathname.endsWith('/collections')) return json({ items: [], nextCursor: null });
    const store = {
      ref: storeRef,
      oxyAccountId: url.pathname.split('/').at(-1),
      handle: 'fixture',
      name: 'Featured fixture shop',
      description: null,
      logoUrl: null,
      coverImageUrl: null,
      brandColor: '#123456',
      rating: null,
      reviewCount: 0,
      url: 'https://mercaria.co/stores/fixture',
    };
    return json({ state: 'available', ref: store.ref, store, url: store.url });
  });
  await page.goto(`${APP_ORIGIN}/@${PROFILE_HANDLE}/shop`, { waitUntil: 'domcontentloaded' });
  await expect(page.getByText('Featured product b', { exact: true })).toBeVisible();
  await expect(page.getByText('Featured product a', { exact: true })).toBeVisible();
  expect(await page.getByRole('heading', { name: /^Shelf / }).allTextContents()).toEqual([
    'Shelf b',
    'Shelf a',
  ]);
  // Put the pending page just before the shelf refresh. Its 15s transport
  // timeout must not be what cancels it when the seller withdraws the shelf.
  // The refresh is a 30s interval that starts with the featured-collections
  // request, and the page clock runs in real time until the first jump, so a
  // fixed jump crosses the refresh on a runner that took over a second to get
  // here. Anchor both jumps to the refresh instead.
  if (featuredRequestedAt === undefined) throw new Error('The shop never asked for its shelves');
  const refreshAt =
    (await page.evaluate(() => Date.now())) + 30_000 - (Date.now() - featuredRequestedAt);
  await page.clock.fastForward(refreshAt - 8_000 - (await page.evaluate(() => Date.now())));
  await page.getByRole('button', { name: 'Load more · Shelf b', exact: true }).click();
  await expect.poll(() => pendingPage).toBe(true);
  const pendingAt = await page.evaluate(() => Date.now());
  expect(pendingAt).toBeLessThan(refreshAt);
  selected = ['a'];
  await page.clock.fastForward(refreshAt + 1_000 - pendingAt);
  await expect(page.getByRole('heading', { name: 'Shelf b', exact: true })).toHaveCount(0);
  await expect(page.getByText('Featured product b', { exact: true })).toHaveCount(0);
  await expect.poll(() => canceledPage).toBe(true);
  expect((await page.evaluate(() => Date.now())) - pendingAt).toBeLessThan(15_000);
  await releasePage?.();
  await expect(page.getByText('Featured product late', { exact: true })).toHaveCount(0);
  outage = true;
  await page.clock.fastForward(31_000);
  await expect(page.getByText('Featured product a', { exact: true })).toHaveCount(0);
  await expect(
    page.getByText('The catalog is temporarily unavailable. Try again shortly.', { exact: true }),
  ).toBeVisible();
  selected = [];
  await page.clock.fastForward(31_000);
  await expect(
    page.getByRole('heading', { name: 'Featured collections', exact: true }),
  ).toHaveCount(0);
  selected = ['b', 'a'];
  outage = false;
  await page.clock.fastForward(31_000);
  await expect(page.getByText('Featured product b', { exact: true })).toBeVisible();
  const search = page.getByPlaceholder('Search products', { exact: true });
  await search.fill('needle');
  await expect.poll(() => catalogQueries.at(-1)?.get('query')).toBe('needle');
  await expect(
    page.getByRole('heading', { name: 'Featured collections', exact: true }),
  ).toHaveCount(0);
  await expect(page.getByText('Featured product filtered', { exact: true })).toBeVisible();
  await search.fill('');
  await expect(page.getByText('Featured product b', { exact: true })).toBeVisible();
  await expect(page.getByText('Featured product filtered', { exact: true })).toHaveCount(0);
  expect(await page.getByRole('heading', { name: /^Shelf / }).allTextContents()).toEqual([
    'Shelf b',
    'Shelf a',
  ]);
  expect(batches.every((count) => count <= 24)).toBe(true);
  expect(candidate.scriptErrors).toEqual([]);
});
