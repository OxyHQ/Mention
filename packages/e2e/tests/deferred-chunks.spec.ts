/**
 * Guard both sides of route splitting. The bundle budget checks modules
 * inside the entry. Browser tests check that screens request optional
 * code only when needed, including through shared Metro chunks.
 */

import type { Page } from '@playwright/test';

import { PROFILE_HANDLE } from '../environment';
import { contractTest as test, expect } from '../fixtures';
import { serveScrollableFeed } from '../fixtures/scrollableFeed';

/** Chunk names (Metro names an async chunk after its entry module). */
const DEFERRED = [
  'AlloWorkspace',
  'ComposeScreen',
  'MentionSettingsModal',
  'LiveFeatureRuntime',
  'VideoReplies',
  'FeedBuilder',
  'MediaPickerSheet',
] as const;

function recordScripts(page: Page): Set<string> {
  const loaded = new Set<string>();
  page.on('response', (response) => {
    const match = /\/([^/]+)-[0-9a-f]{32}\.js$/.exec(new URL(response.url()).pathname);
    if (match) loaded.add(match[1]);
  });
  return loaded;
}

// Check the candidate's actual scripts with stable data. The live navigation
// suite owns backend availability and the anonymous API quota.
test.beforeEach(async ({ page }) => {
  const author = {
    id: '019e23ee-2d68-7000-8001-000000000078',
    username: PROFILE_HANDLE,
    kind: 'personal',
    name: { displayName: 'Profile author' },
  };
  await serveScrollableFeed(page, author);
  await page.route(`https://api.oxy.so/profiles/username/${PROFILE_HANDLE}**`, (route) =>
    route.fulfill({ json: author }),
  );
  await page.route('**/api/rooms?**', (route) => {
    const params = new URL(route.request().url()).searchParams;
    const broadcast = {
      id: '019e23ee-2d68-7000-8001-000000000080',
      title: 'Studio FM',
      host: author.id,
      status: 'live',
      type: 'broadcast',
      participants: [],
      speakers: [],
    };
    const live = params.get('type') === 'broadcast' && params.get('status') === 'live';
    return route.fulfill({ json: { rooms: live ? [broadcast] : [] } });
  });
});

test('home and a profile fetch no optional runtime', async ({ page, candidate }) => {
  const loaded = recordScripts(page);

  await page.goto('/');
  await expect(page.locator('[data-post-uri]').first()).toBeVisible();
  await page.goto(`/@${PROFILE_HANDLE}`);
  await expect(page.getByTestId('profile-sticky-tabs')).toBeVisible();

  expect(DEFERRED.filter((name) => loaded.has(name))).toEqual([]);
  expect(candidate.scriptErrors).toEqual([]);
});

test('the feed builder loads on its create route', async ({ page, candidate }) => {
  const loaded = recordScripts(page);
  await page.goto('/feeds/new');

  await expect(page.getByText('Sign in to build a feed', { exact: true })).toBeVisible();
  expect(loaded.has('FeedBuilder')).toBe(true);
  expect(candidate.scriptErrors).toEqual([]);
});

test('guests can discover live broadcasts after the route loads', async ({ page, candidate }) => {
  const loaded = recordScripts(page);
  await page.goto('/live-rooms');
  await expect.poll(() => loaded.has('LiveFeatureRuntime')).toBe(true);
  await expect(page.getByRole('button', { name: 'Studio FM, live', exact: true })).toBeVisible();
  expect(candidate.scriptErrors).toEqual([]);
});

test('settings and live rooms fetch their chunk when opened, and work', async ({
  page,
  candidate,
}) => {
  const loaded = recordScripts(page);
  await page.goto('/');
  await expect(page.locator('[data-post-uri]').first()).toBeVisible();
  const sidebar = page.getByRole('complementary', { name: 'Sidebar', exact: true });

  await sidebar.getByText('Settings', { exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Settings' })).toBeVisible();
  expect(loaded.has('MentionSettingsModal')).toBe(true);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog', { name: 'Settings' })).toBeHidden();

  await sidebar.getByText('Live Rooms', { exact: true }).click();
  await expect(page).toHaveURL(/\/live-rooms$/);
  await expect.poll(() => loaded.has('LiveFeatureRuntime')).toBe(true);

  expect(candidate.scriptErrors).toEqual([]);
});

test('the Allo workspace opens only on chat routes and returns guests to Mention', async ({
  page,
  candidate,
}) => {
  const loaded = recordScripts(page);
  const workers: string[] = [];
  page.on('worker', (worker) => workers.push(worker.url()));
  await page.goto('/chat');
  await expect(page.getByText('Chats only you can read', { exact: true })).toBeVisible();
  expect(loaded.has('AlloWorkspace')).toBe(true);
  expect(workers.filter((url) => url.includes('allo-engine'))).toEqual([]);
  await page.getByRole('button', { name: 'Back', exact: true }).click();
  await expect(page).toHaveURL(new URL('/', page.url()).href);
  expect(candidate.scriptErrors).toEqual([]);
});
