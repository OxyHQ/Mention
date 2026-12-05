import type { AccountKind } from '@oxy.so/core';

/**
 * The SDK barrel is ESM and reaches `@oxy.so/protocol` through a crypto polyfill,
 * neither of which this transform takes — the same reason every other suite that
 * touches it mocks it. Only the handle rule is needed here, and it is stated
 * exactly as the SDK states it: local handles pass through, a federated one is
 * qualified with its instance unless it already carries one.
 */
jest.mock('@oxy.so/core', () => ({
  getNormalizedUserHandle: (
    user:
      | {
          username?: string | null;
          instance?: string | null;
          isFederated?: boolean | null;
        }
      | null
      | undefined,
  ) => {
    const username = user?.username?.trim().replace(/^@+/, '');
    if (!username) return null;
    return user?.isFederated && user.instance && !username.includes('@')
      ? `${username}@${user.instance}`
      : username;
  },
}));

// The mock above must be installed first.
import {
  canonicalProfileHref,
  movedProfileHref,
  profileBasePath,
  profileHrefForUser,
  profileRouteFamily,
  profileSubPath,
  type ProfileRouteAccount,
  type ProfileRouteFamily,
} from '@/components/Profile/profileRoute';

/**
 * Every kind the account graph can hand back, so "a kind Oxy adds later" cannot
 * quietly acquire its own URL family by being forgotten here.
 */
const ALL_KINDS: (AccountKind | undefined)[] = [
  undefined,
  'personal',
  'organization',
  'project',
  'bot',
  'channel',
  'community',
];

/** Every kind, local and remote: the whole input the family is read from. */
const ALL_ACCOUNTS: ProfileRouteAccount[] = ALL_KINDS.flatMap((kind) => [
  { kind },
  { kind, isFederated: true },
]);

const FAMILIES: ProfileRouteFamily[] = ['person', 'channel'];

describe('profileRouteFamily', () => {
  it('sends only a LOCAL channel to the channel family', () => {
    // A remote channel (a PeerTube channel) and a remote community are remote
    // profiles like any other, on the person family.
    expect(ALL_ACCOUNTS.filter((account) => profileRouteFamily(account) === 'channel')).toEqual([
      { kind: 'channel' },
    ]);
  });

  it('reads an absent account as a person, never as a channel', () => {
    expect(profileRouteFamily(undefined)).toBe('person');
  });
});

describe('profileBasePath', () => {
  it('serves a channel at /c/<handle>', () => {
    expect(profileBasePath('channel', 'news')).toBe('/c/news');
  });

  it('serves a person at /@<handle>', () => {
    expect(profileBasePath('person', 'nate')).toBe('/@nate');
  });

  it('keeps a federated handle whole', () => {
    expect(profileBasePath('person', 'nate@example.social')).toBe('/@nate@example.social');
  });
});

describe('canonicalProfileHref', () => {
  it('redirects a channel sat on the person route', () => {
    expect(
      canonicalProfileHref({
        routedFamily: 'person',
        account: { kind: 'channel' },
        handle: 'news',
        resolved: true,
      }),
    ).toBe('/c/news');
  });

  it('redirects a person sat on the channel route', () => {
    expect(
      canonicalProfileHref({
        routedFamily: 'channel',
        account: { kind: 'personal' },
        handle: 'nate',
        resolved: true,
      }),
    ).toBe('/@nate');
  });

  it('stays put when the route already matches the account', () => {
    expect(
      canonicalProfileHref({
        routedFamily: 'channel',
        account: { kind: 'channel' },
        handle: 'news',
        resolved: true,
      }),
    ).toBeNull();
    expect(
      canonicalProfileHref({
        routedFamily: 'person',
        account: { kind: 'personal' },
        handle: 'nate',
        resolved: true,
      }),
    ).toBeNull();
  });

  // The account's kind is only knowable once it has resolved. Redirecting on a
  // guess would bounce every channel through `/@` on each cold load, and the
  // reader would watch it happen.
  it('does not redirect before the account resolves', () => {
    expect(
      canonicalProfileHref({
        routedFamily: 'person',
        account: { kind: undefined },
        handle: 'news',
        resolved: false,
      }),
    ).toBeNull();
  });

  it('does not redirect without a handle to redirect to', () => {
    expect(
      canonicalProfileHref({
        routedFamily: 'channel',
        account: { kind: 'personal' },
        handle: '',
        resolved: true,
      }),
    ).toBeNull();
  });

  /**
   * THE property this module exists for.
   *
   * Two screens each deciding where to send a reader is how a bounce loop gets
   * built: `/c/x` sends to `/@x`, `/@x` sends back, and the browser spins. One
   * shared rule makes that impossible, and this is the assertion that says so —
   * following the redirect ONCE must always land somewhere that redirects no
   * further, for every combination of arrival route and account kind.
   */
  it('reaches a fixed point in one hop, from every route and every kind', () => {
    for (const routedFamily of FAMILIES) {
      for (const account of ALL_ACCOUNTS) {
        const first = canonicalProfileHref({
          routedFamily,
          account,
          handle: 'acct',
          resolved: true,
        });
        if (first === null) continue;

        // Where the redirect actually landed the reader, read off the URL rather
        // than assumed — that is the whole point of following it.
        const landedFamily: ProfileRouteFamily = String(first).startsWith('/c/')
          ? 'channel'
          : 'person';
        const second = canonicalProfileHref({
          routedFamily: landedFamily,
          account,
          handle: 'acct',
          resolved: true,
        });
        expect(second).toBeNull();
      }
    }
  });

  // A vacuity floor for the loop test above: if `canonicalProfileHref` ever
  // returned null for everything, the loop would pass by never redirecting at
  // all. Exactly half the (family × kind) grid must redirect — one family is
  // always wrong for any given kind.
  it('actually redirects half the grid, so the fixed-point test is not vacuous', () => {
    const redirects = FAMILIES.flatMap((routedFamily) =>
      ALL_ACCOUNTS.map((account) =>
        canonicalProfileHref({ routedFamily, account, handle: 'acct', resolved: true }),
      ),
    ).filter((href) => href !== null);

    expect(redirects).toHaveLength(ALL_ACCOUNTS.length);
  });
});

describe('profileSubPath', () => {
  it('serves a channel sub-surface under /c/', () => {
    expect(profileSubPath('channel', 'news', 'about')).toBe('/c/news/about');
  });

  it('serves a person sub-surface under /@', () => {
    expect(profileSubPath('person', 'nate', 'about')).toBe('/@nate/about');
  });
});

describe('canonicalProfileHref — sub-routes', () => {
  it('carries the sub-surface across the redirect, both ways', () => {
    // Dropping it would land the reader at the top of a profile they were
    // already looking at, which reads as a dead link rather than a redirect.
    expect(
      canonicalProfileHref({
        routedFamily: 'person',
        account: { kind: 'channel' },
        handle: 'news',
        resolved: true,
        subpath: 'about',
      }),
    ).toBe('/c/news/about');
    expect(
      canonicalProfileHref({
        routedFamily: 'channel',
        account: { kind: 'personal' },
        handle: 'nate',
        resolved: true,
        subpath: 'about',
      }),
    ).toBe('/@nate/about');
  });

  it('stays put on the right family, sub-route included', () => {
    expect(
      canonicalProfileHref({
        routedFamily: 'channel',
        account: { kind: 'channel' },
        handle: 'news',
        resolved: true,
        subpath: 'about',
      }),
    ).toBeNull();
  });

  /**
   * The same fixed-point property as the profile root, now that sub-routes have
   * widened the surface. A sub-route redirecting to its counterpart is exactly
   * the shape that can ping-pong, since BOTH ends now exist and both are
   * legitimately reachable.
   */
  it('reaches a fixed point in one hop for a sub-route too', () => {
    let redirects = 0;
    for (const routedFamily of FAMILIES) {
      for (const account of ALL_ACCOUNTS) {
        const first = canonicalProfileHref({
          routedFamily,
          account,
          handle: 'acct',
          resolved: true,
          subpath: 'about',
        });
        if (first === null) continue;
        redirects += 1;
        expect(String(first).endsWith('/about')).toBe(true);

        const landedFamily: ProfileRouteFamily = String(first).startsWith('/c/')
          ? 'channel'
          : 'person';
        expect(
          canonicalProfileHref({
            routedFamily: landedFamily,
            account,
            handle: 'acct',
            resolved: true,
            subpath: 'about',
          }),
        ).toBeNull();
      }
    }
    // Vacuity floor, same as the root case.
    expect(redirects).toBe(ALL_ACCOUNTS.length);
  });
});

/**
 * `profileHrefForUser` is where every "tap an account" surface now gets its
 * destination, so the cases below are the ones those surfaces actually hand it:
 * a local person, a federated author, a channel, and the degraded row the feed
 * paints when an author cannot be resolved.
 */
describe('profileHrefForUser', () => {
  it('sends a local person to their `/@` page', () => {
    expect(profileHrefForUser({ username: 'nate' })).toBe('/@nate');
  });

  it('qualifies a federated author with their instance', () => {
    expect(
      profileHrefForUser({
        username: 'r74n',
        isFederated: true,
        instance: 'mastodon.gamedev.place',
      }),
    ).toBe('/@r74n@mastodon.gamedev.place');
  });

  it('leaves an already-qualified federated handle alone', () => {
    expect(
      profileHrefForUser({
        username: 'r74n@mastodon.gamedev.place',
        isFederated: true,
        instance: 'mastodon.gamedev.place',
      }),
    ).toBe('/@r74n@mastodon.gamedev.place');
  });

  it('sends a remote channel to its `/@` page', () => {
    expect(
      profileHrefForUser({
        username: 'videos',
        isFederated: true,
        instance: 'peertube.example',
        kind: 'channel',
      }),
    ).toBe('/@videos@peertube.example');
  });

  it('sends a channel to `/c/`, without a redirect on the way', () => {
    // The whole reason the account object is passed rather than a handle: the
    // family is only knowable from `kind`, and a caller holding a bare string
    // cannot ask.
    expect(profileHrefForUser({ username: 'notas', kind: 'channel' })).toBe('/c/notas');
  });

  it('carries a sub-surface under whichever family the account owns', () => {
    expect(profileHrefForUser({ username: 'nate' }, 'videos')).toBe('/@nate/videos');
    expect(profileHrefForUser({ username: 'notas', kind: 'channel' }, 'about')).toBe(
      '/c/notas/about',
    );
  });

  it('answers null for an account that names no handle', () => {
    // The degraded author the feed renders when Oxy is unreachable. A caller
    // that linked it anyway would offer a tap that lands on `/@`.
    expect(profileHrefForUser({ username: '' })).toBeNull();
    expect(profileHrefForUser(null)).toBeNull();
    expect(profileHrefForUser(undefined)).toBeNull();
  });

  it('agrees with the canonicalizer about where a channel belongs', () => {
    // Two rules that must never disagree: the link says `/c/`, and the
    // canonicalizer asked about `/c/` says "already there".
    const href = profileHrefForUser({ username: 'notas', kind: 'channel' });
    expect(href).toBe('/c/notas');
    expect(
      canonicalProfileHref({
        routedFamily: 'channel',
        account: { kind: 'channel' },
        handle: 'notas',
        resolved: true,
      }),
    ).toBeNull();
  });
});

describe('movedProfileHref', () => {
  const source = 'alice@old.example';
  const actorUri = 'https://new.example/users/alice';

  it('normalizes the destination to a local profile route', () => {
    expect(movedProfileHref(source, source, { handle: '@Alice@new.example', actorUri })).toBe(
      '/@alice@new.example',
    );
  });

  it.each([source, 'alice@new.example/@someone', 'alice@new.example%2F', 'a@b@c'])(
    'does not follow a self-reference or invalid handle %s',
    (handle) => expect(movedProfileHref(source, source, { handle, actorUri })).toBeNull(),
  );
});

describe('profile hrefs spell `@` literally', () => {
  const handle = 'alice@remote.example';

  it('never encodes the `@` of a federated handle, on any route the app builds', () => {
    const { profileHrefForUser, profileBasePath, profileSubPath } =
      require('../profileRoute') as typeof import('../profileRoute');
    const { profileTabHref } = require('../profileTabRoute') as typeof import('../profileTabRoute');
    const { TAB_NAMES } = require('../types') as typeof import('../types');
    const { galleryProfilePermalink } =
      require('@/utils/gallerySharePermalink') as typeof import('@/utils/gallerySharePermalink');

    const hrefs = [
      profileHrefForUser({ username: handle, isFederated: true }),
      profileHrefForUser({ username: handle, isFederated: true }, 'about'),
      profileBasePath('person', handle),
      profileSubPath('person', handle, 'followers'),
      galleryProfilePermalink(handle, 'person'),
      ...TAB_NAMES.map((tab) => profileTabHref(handle, { key: tab, tab } as never)),
    ].map(String);

    expect(hrefs.length).toBeGreaterThan(10);
    for (const href of hrefs) {
      expect(href).toContain('@alice@remote.example');
      expect(href).not.toMatch(/%40/i);
    }
  });
});
