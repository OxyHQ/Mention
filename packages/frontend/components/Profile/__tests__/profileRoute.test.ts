import { profileBasePath, profileHrefForUser } from '@/components/Profile/profileRoute';

describe('one public address for every account', () => {
  it('keeps a handle whole, including its server', () => {
    expect(profileBasePath('news')).toBe('/@news');
    expect(profileBasePath('news@remote.test')).toBe('/@news@remote.test');
  });
  it.each(['personal', 'channel', 'organization', 'project', 'community', 'bot'] as const)(
    'links the %s account and every video surface directly with no family redirect',
    (kind) => {
      const user = { username: 'studio', kind };
      expect(profileHrefForUser(user)).toBe('/@studio');
      for (const subpath of [
        'about',
        'watch',
        'clips',
        'playlists',
        'writers',
        'followers',
        'following',
      ]) {
        expect(profileHrefForUser(user, subpath)).toBe(`/@studio/${subpath}`);
      }
    },
  );
});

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

  it('answers null for an account that names no handle', () => {
    // The degraded author the feed renders when Oxy is unreachable. A caller
    // that linked it anyway would offer a tap that lands on `/@`.
    expect(profileHrefForUser({ username: '' })).toBeNull();
    expect(profileHrefForUser(null)).toBeNull();
    expect(profileHrefForUser(undefined)).toBeNull();
  });
});
