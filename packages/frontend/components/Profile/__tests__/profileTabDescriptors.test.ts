import {
  PUBLICATION_TAB_NAMES,
  ORGANIZATION_ONLY_TAB_NAMES,
  PERSONAL_ONLY_TAB_NAMES,
  TAB_NAMES,
  buildProfileTabDescriptors,
  laneTabKey,
  profileTabIndex,
  followVerbForAccountKind,
  profileTabsForAccountKind,
  type ProfileTab,
} from '@/components/Profile/types';

const LABELS: Record<ProfileTab, string> = Object.fromEntries(
  [
    ...TAB_NAMES,
    ...PUBLICATION_TAB_NAMES,
    ...ORGANIZATION_ONLY_TAB_NAMES,
    ...PERSONAL_ONLY_TAB_NAMES,
  ].map((tab) => [tab, `label:${tab}`]),
) as Record<ProfileTab, string>;

/**
 * The regression this file exists for: `REPLIES_TAB_INDEX = 1` and
 * `BOOSTS_TAB_INDEX = 5` were hardcoded against a fixed tuple, and a single lane
 * on the profile makes both name the wrong tab — with nothing thrown and nothing
 * logged, just a stats row that jumps somewhere else. Every assertion below
 * resolves a tab BY NAME with lanes present.
 */
describe('profile tab descriptors', () => {
  it('is exactly the static strip when the publisher has no lanes', () => {
    const descriptors = buildProfileTabDescriptors(LABELS);
    expect(descriptors.map((d) => d.key)).toEqual([...TAB_NAMES, 'experience']);
    expect(descriptors.slice(0, 6).map((d) => d.key)).toEqual([
      'posts',
      'replies',
      'watch',
      'clips',
      'playlists',
      'media',
    ]);
    expect(descriptors.every((d) => d.laneId === undefined)).toBe(true);
  });

  it('splices lane tabs directly after posts, in order', () => {
    const descriptors = buildProfileTabDescriptors(LABELS, [
      { id: 'lane-a', name: 'dev' },
      { id: 'lane-b', name: 'photos' },
    ]);

    expect(descriptors.slice(0, 4).map((d) => d.key)).toEqual([
      'posts',
      laneTabKey('lane-a'),
      laneTabKey('lane-b'),
      'replies',
    ]);
    expect(descriptors[1]).toEqual({
      key: laneTabKey('lane-a'),
      label: 'dev',
      tab: 'posts',
      laneId: 'lane-a',
    });
    // Every static tab survives, once each.
    for (const tab of TAB_NAMES) {
      expect(descriptors.filter((d) => d.key === tab)).toHaveLength(1);
    }
  });

  it('moves the tabs the old hardcoded indices named', () => {
    const withLanes = buildProfileTabDescriptors(LABELS, [{ id: 'lane-a', name: 'dev' }]);

    // The exact breakage: index 1 is no longer `replies`, index 5 no longer
    // `boosts`. Resolving by name is what keeps the stats row honest.
    expect(withLanes[1].key).not.toBe('replies');
    expect(withLanes[5].key).not.toBe('reposts');
    expect(profileTabIndex(withLanes, 'replies')).toBe(2);
    expect(profileTabIndex(withLanes, 'reposts')).toBe(8);
    expect(profileTabIndex(withLanes, 'posts')).toBe(0);
  });

  it('uses the chosen layout independently of kind and keeps an organization’s Jobs tab', () => {
    expect(profileTabsForAccountKind('organization', 'publication')).toEqual([
      'posts',
      'watch',
      'clips',
      'playlists',
      'media',
      'reposts',
      'mentions',
      'writers',
      'jobs',
    ]);
    expect(profileTabsForAccountKind('personal', 'publication')).not.toContain('experience');
    expect(profileTabsForAccountKind('channel', 'standard')).toEqual(TAB_NAMES);
  });

  it('gives a channel only the tabs its account kind can fill', () => {
    expect(profileTabsForAccountKind('channel')).toEqual([
      'posts',
      'watch',
      'clips',
      'playlists',
      'media',
      'reposts',
      'mentions',
      // Channel-only, and last: this asks the account kind whether the tab is
      // POSSIBLE, not whether this particular channel gets it — that second
      // question is `disclosesWriters`, and it lives in the descriptor builder.
      'writers',
    ]);
  });

  it('offers the writers tab to a channel and to nobody else', () => {
    expect(profileTabsForAccountKind('channel')).toContain('writers');
    for (const kind of ['personal', 'organization', 'project', 'bot', undefined] as const) {
      expect(profileTabsForAccountKind(kind)).not.toContain('writers');
    }
  });

  /**
   * The five are dropped for five DIFFERENT reasons (see `CHANNEL_EXCLUDED_TABS`),
   * so they are asserted one at a time: a single `toEqual` on the whole strip
   * cannot say which one a future change put back.
   */
  it.each(['replies', 'likes', 'feeds', 'starter_packs', 'lists'] as const)(
    'drops the %s tab on a channel',
    (tab) => {
      expect(profileTabsForAccountKind('channel')).not.toContain(tab);
      expect(profileTabsForAccountKind(undefined)).toContain(tab);
    },
  );

  it('leaves the likes tab off the strip unless the likes are shown', () => {
    const keys = (showsLikes: boolean) =>
      buildProfileTabDescriptors(LABELS, [], 'personal', false, showsLikes).map((d) => d.key);
    expect(keys(true)).toContain('likes');
    expect(keys(false)).not.toContain('likes');
  });

  it('keeps the boosts tab on a channel', () => {
    expect(profileTabsForAccountKind('channel')).toContain('reposts');
  });

  it('keeps the mentions tab on a channel', () => {
    // A channel is mentioned like anyone else; the tab lists other people's
    // posts, so none of the channel exclusions' reasons apply to it.
    expect(profileTabsForAccountKind('channel')).toContain('mentions');
  });

  it.each(['bot'] as const)('leaves the full strip alone for kind %s', (kind) => {
    expect(profileTabsForAccountKind(kind)).toEqual([...TAB_NAMES]);
  });

  /**
   * `organization` and `project` (OxyHQ/Mention#952) are the one case that
   * grows the static strip rather than trimming it — a job's employer must be
   * one of these two kinds, so only they get the tab, unconditionally (no
   * `disclosesWriters`-style runtime gate — see `ORGANIZATION_ONLY_TAB_NAMES`'s
   * docblock for why an empty jobs tab is not a privacy concern the way an
   * empty writers tab would be).
   */
  it.each(['organization', 'project'] as const)(
    'appends the jobs tab, and only the jobs tab, for kind %s',
    (kind) => {
      expect(profileTabsForAccountKind(kind)).toEqual([...TAB_NAMES, 'jobs']);
    },
  );

  it('never gives a channel, a person, or a bot a jobs tab', () => {
    for (const kind of ['channel', 'personal', 'bot', undefined] as const) {
      expect(profileTabsForAccountKind(kind)).not.toContain('jobs');
    }
  });

  it('still splices a channel’s lanes directly after posts', () => {
    const descriptors = buildProfileTabDescriptors(
      LABELS,
      [{ id: 'lane-a', name: 'dev' }],
      'channel',
    );

    expect(descriptors.map((d) => d.key)).toEqual([
      'posts',
      laneTabKey('lane-a'),
      'watch',
      'clips',
      'playlists',
      'media',
      'reposts',
      'mentions',
    ]);
  });

  /**
   * The writers tab is the one tab whose presence the account KIND cannot
   * decide: every channel could have one, only a channel that NAMES its writers
   * gets one. Both directions are asserted here — a fixture that only ever
   * disclosed could not tell "tab when disclosing" from "tab always".
   */
  it('adds the writers tab to a channel that discloses, and only then', () => {
    const disclosing = buildProfileTabDescriptors(LABELS, [], 'channel', true);
    const notDisclosing = buildProfileTabDescriptors(LABELS, [], 'channel', false);

    expect(disclosing.map((d) => d.key)).toEqual([
      'posts',
      'watch',
      'clips',
      'playlists',
      'media',
      'reposts',
      'mentions',
      'writers',
    ]);
    expect(notDisclosing.map((d) => d.key)).toEqual([
      'posts',
      'watch',
      'clips',
      'playlists',
      'media',
      'reposts',
      'mentions',
    ]);
    // The two must actually differ; if they ever stop differing, the tab has
    // become unconditional and every assertion above still passes.
    expect(disclosing.map((d) => d.key)).not.toEqual(notDisclosing.map((d) => d.key));
  });

  it('defaults the writers tab to ABSENT, so a missing answer names nobody', () => {
    const descriptors = buildProfileTabDescriptors(LABELS, [], 'channel');
    expect(descriptors.map((d) => d.key)).not.toContain('writers');
  });

  it('never gives a person a writers tab, however the disclosure flag is set', () => {
    for (const disclosed of [true, false]) {
      const descriptors = buildProfileTabDescriptors(LABELS, [], 'personal', disclosed);
      expect(descriptors.map((d) => d.key)).toEqual([...TAB_NAMES, 'experience']);
    }
  });

  it('lands a channel on posts for a tab its strip no longer has', () => {
    const descriptors = buildProfileTabDescriptors(LABELS, [], 'channel');

    // What a stale deep link or the stats row asks for; `profileTabIndex`'s
    // fallback is what keeps it from resolving to -1 and rendering nothing.
    expect(profileTabIndex(descriptors, 'likes')).toBe(0);
    expect(profileTabIndex(descriptors, 'lists')).toBe(0);
    expect(profileTabIndex(descriptors, 'reposts')).toBe(5);
  });

  it('falls back to the first tab for a key the strip does not have', () => {
    const descriptors = buildProfileTabDescriptors(LABELS, [{ id: 'lane-a', name: 'dev' }]);

    // A lane deep link before the lane list has loaded…
    expect(profileTabIndex(buildProfileTabDescriptors(LABELS), laneTabKey('lane-a'))).toBe(0);
    // …and a lane that has since been deleted or dropped its tab.
    expect(profileTabIndex(descriptors, laneTabKey('gone'))).toBe(0);
    // …resolve to `posts`, never to -1.
    expect(profileTabIndex(descriptors, laneTabKey('lane-a'))).toBe(1);
  });
});

it.each(['personal', undefined] as const)('adds experience to personal kind %s', (kind) => {
  expect(profileTabsForAccountKind(kind)).toEqual([...TAB_NAMES, 'experience']);
});
it.each(['organization', 'project', 'channel', 'bot'] as const)(
  'does not add experience to %s',
  (kind) => {
    expect(profileTabsForAccountKind(kind)).not.toContain('experience');
  },
);

it('joins a community and follows every other account', () => {
  expect(followVerbForAccountKind('community')).toBe('join');
  for (const kind of [
    'personal',
    'organization',
    'project',
    'bot',
    'channel',
    undefined,
  ] as const) {
    expect(followVerbForAccountKind(kind)).toBe('follow');
  }
});
