import { API_ORIGIN } from '../environment';
import { expect, contractTest as test } from '../fixtures';

const updatedAt = '2026-10-02T00:00:00Z';

test('FAIR loads on demand, shares the rail quote and scrubs every period in the post column', async ({
  page,
  candidate,
}) => {
  await page.route(`${API_ORIGIN}/feed/mtn?**`, (route) =>
    route.fulfill({ json: { items: [], hasMore: false } }),
  );
  await page.route(`${API_ORIGIN}/search/overview?**`, (route) =>
    route.fulfill({
      json: {
        lanes: Object.fromEntries(
          ['lists', 'feeds', 'hashtags', 'starterPacks'].map((name) => [
            name,
            { status: 'ok', items: [] },
          ]),
        ),
      },
    }),
  );
  let quotes = 0;
  const periods: string[] = [];
  await page.setViewportSize({ width: 1440, height: 920 });
  await page.route(
    (url) => url.origin === API_ORIGIN && url.pathname === '/faircoin/market',
    (route) => {
      quotes++;
      return route.fulfill({
        json: {
          market: {
            symbol: 'FAIR',
            name: 'FairCoin',
            price: { USD: 0.25, EUR: null },
            change24h: -3.25,
            marketCapUsd: 120000,
            volume24hUsd: 400,
            liquidityUsd: null,
            circulatingSupply: 480000,
            totalSupply: 500000,
            blockHeight: null,
            masternodeCount: null,
            updatedAt,
          },
        },
      });
    },
  );
  await page.route(`${API_ORIGIN}/faircoin/market/history?**`, (route) => {
    const range = new URL(route.request().url()).searchParams.get('range');
    if (!range) return route.abort();
    periods.push(range);
    return route.fulfill({
      json: {
        history: {
          range,
          updatedAt,
          hasVolume: false,
          points: [
            { at: '2026-10-01T00:00:00Z', usd: 0.12, volumeUsd: null },
            { at: '2026-10-01T12:00:00Z', usd: 0.18, volumeUsd: null },
            { at: updatedAt, usd: 0.25, volumeUsd: null },
          ],
        },
      },
    });
  });
  await page.goto('/');
  const widget = page.getByTestId('faircoin-widget');
  await expect(page.getByTestId('mention-shell-panels-context')).toBeVisible();
  await expect(widget).toHaveCount(0);
  expect(quotes).toBe(0);
  await page.evaluate(() => {
    localStorage.setItem('bloom.kv:mention.rail:record', JSON.stringify({ faircoinPrice: true }));
  });
  await page.reload();
  await expect(widget).toContainText('-3.25%');
  expect(periods).toEqual([]);
  await widget.click();
  await expect(page).toHaveURL(/\/search\?q=%24FAIR$/);
  await expect(page.getByTestId('faircoin-figures')).toBeVisible();
  const plot = page.getByTestId('faircoin-history-plot-surface');
  await expect(plot).toBeVisible();
  expect(quotes).toBe(1);
  const selection = page.getByTestId('faircoin-history-plot-value');
  for (const range of ['1d', '1w', '1m', '1y', 'all']) {
    if (range !== '1d') await page.getByTestId(`faircoin-history-range-${range}`).click();
    await expect.poll(() => periods.at(-1)).toBe(range);
    await plot.hover({ position: { x: 10, y: 64 } });
    await expect(selection).toContainText('0.12');
    await page.mouse.move(0, 0);
    await expect(selection).toBeHidden();
  }
  await page.setViewportSize({ width: 320, height: 740 });
  await expect.poll(() => page.evaluate(() => document.body.scrollWidth)).toBeLessThanOrEqual(320);
  await expect(plot).toBeVisible();
  expect(candidate.scriptErrors).toEqual([]);
});
