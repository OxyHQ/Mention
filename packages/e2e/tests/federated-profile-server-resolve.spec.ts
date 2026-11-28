/**
 * A federated profile page never makes the browser resolve the handle.
 *
 * `GET api.oxy.so/profiles/resolve` runs WebFinger / ActivityPub / atproto
 * discovery: it is Oxy's internal federation work, and the browser starting it
 * is what this pins against. The page asks Mention's own API
 * (`GET /profile/by-handle`), whose backend resolves the handle server-to-server.
 * The Mention route is a fixture here; the backend's own suite owns its behavior.
 */
import { expect, contractTest as test } from '../fixtures';

const handle = 'atrupar.com@bsky.social';

test.beforeEach(async ({ page }) => {
  await page.route('**/feed/mtn?**', (route) =>
    route.fulfill({ json: { items: [], hasMore: false } }),
  );
});

test('a federated profile resolves through Mention, never through Oxy from the browser', async ({
  page,
  context,
  candidate,
}) => {
  const oxyResolves: string[] = [];
  const mentionResolves: string[] = [];
  context.on('request', (request) => {
    const url = new URL(request.url());
    if (url.hostname.endsWith('oxy.so') && url.pathname.startsWith('/profiles/resolve'))
      oxyResolves.push(url.href);
  });
  // Fail loudly rather than reach Oxy, should a regression send one.
  await context.route('https://api.oxy.so/profiles/resolve**', (route) => route.abort());
  await page.route('**/profile/by-handle?**', async (route) => {
    mentionResolves.push(new URL(route.request().url()).searchParams.get('handle') ?? '');
    await route.fulfill({
      json: {
        profile: {
          id: 'fixture-federated-atrupar',
          username: handle,
          type: 'federated',
          isFederated: true,
          name: { displayName: 'Server-resolved fixture' },
          bio: 'Resolved by Mention, not by the browser',
          federation: { actorUri: 'did:plc:fixture-atrupar', domain: 'bsky.social' },
          redirectedUserIds: [],
        },
      },
    });
  });

  await page.goto(`/@${handle}`);

  await expect(page).toHaveTitle(/Server-resolved fixture/);
  expect(mentionResolves).toContain(handle);
  expect(oxyResolves).toEqual([]);
  expect(candidate.scriptErrors).toEqual([]);
});
