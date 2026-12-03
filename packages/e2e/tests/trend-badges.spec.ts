import type { WebSocketRoute } from '@playwright/test';
import { contractTest as test, expect } from '../fixtures';
import { API_ORIGIN } from '../environment';

test('trending shows the new and age badges for the same shared time window', async ({
  page,
  candidate,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const now = Date.now();
  const startedAt = (hours: number) => new Date(now - hours * 60 * 60 * 1000).toISOString();
  await page.route(
    (url) => url.origin === API_ORIGIN && url.pathname === '/trending',
    (route) =>
      route.fulfill({
        json: {
          trending: [
            {
              name: 'fresh-topic',
              displayName: 'Fresh topic',
              type: 'topic',
              startedAt: startedAt(0.5),
            },
            {
              name: 'older-topic',
              displayName: 'Older topic',
              type: 'topic',
              startedAt: startedAt(3),
            },
          ],
        },
      }),
  );
  await page.route('**/trending/history?**', (route) =>
    route.fulfill({ json: { days: [], page: 1, totalPages: 0 } }),
  );

  await page.goto('/explore/trending');
  const main = page.getByTestId('mention-shell-panels-main-surface-bounds');
  await expect(main.getByText('Fresh topic', { exact: true })).toBeVisible();
  await expect(main.getByText('Older topic', { exact: true })).toBeVisible();
  await expect(main.getByText('New', { exact: true })).toBeVisible();
  await expect(main.getByText('3h', { exact: true })).toBeVisible();
  expect(candidate.scriptErrors).toEqual([]);
});

test('signed-out mobile home opens public realtime only when a trends surface is shown', async ({
  page,
  candidate,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  let socketOpens = 0;
  let trendsReads = 0;
  let trendName = 'First trend';
  const connection: { publicSocket?: WebSocketRoute } = {};

  await page.routeWebSocket(
    (url) => url.host === new URL(API_ORIGIN).host && url.pathname === '/socket.io/',
    (socket) => {
      socketOpens += 1;
      socket.send(
        '0{"sid":"trends-fixture","upgrades":[],"pingInterval":25000,"pingTimeout":20000,"maxPayload":1000000}',
      );
      socket.onMessage((message) => {
        if (message !== '40/public,') return;
        socket.send('40/public,{"sid":"public-fixture"}');
        connection.publicSocket = socket;
      });
    },
  );
  await page.route(
    (url) => url.origin === API_ORIGIN && url.pathname === '/feed/mtn',
    (route) => route.fulfill({ json: { items: [], hasMore: false } }),
  );
  await page.route(
    (url) => url.origin === API_ORIGIN && url.pathname === '/trending',
    (route) => {
      trendsReads += 1;
      return route.fulfill({
        json: {
          trending: [{ name: 'fixture-trend', displayName: trendName, type: 'topic' }],
        },
      });
    },
  );
  await page.route('**/trending/history?**', (route) =>
    route.fulfill({ json: { days: [], page: 1, totalPages: 0 } }),
  );

  const homeFeedReceived = page.waitForResponse(
    (response) => new URL(response.url()).pathname === '/feed/mtn' && response.ok(),
  );
  await page.goto('/');
  await homeFeedReceived;
  await expect(page.getByTestId('mention-shell-panels-main')).toBeVisible();
  expect(socketOpens).toBe(0);
  expect(trendsReads).toBe(0);

  await page.goto('/explore/trending');
  const main = page.getByTestId('mention-shell-panels-main-surface-bounds');
  await expect(main.getByText('First trend', { exact: true })).toBeVisible();
  await expect.poll(() => connection.publicSocket !== undefined).toBe(true);
  expect(socketOpens).toBe(1);
  expect(trendsReads).toBe(1);

  // A publication notice still refreshes the public list using the HTTP API.
  trendName = 'Published trend';
  connection.publicSocket?.send('42/public,["trends:updated",{}]');
  await expect(main.getByText('Published trend', { exact: true })).toBeVisible();
  expect(trendsReads).toBe(2);
  expect(candidate.scriptErrors).toEqual([]);
});
