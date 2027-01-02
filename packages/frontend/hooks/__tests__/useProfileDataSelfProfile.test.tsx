import TestRenderer, { act } from 'react-test-renderer';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { User } from '@oxy.so/core';

/**
 * The viewer's OWN profile paints from the session, not from a network race.
 *
 * `/you` is the tab a reader returns to constantly, and its whole page is gated
 * on one react-query entry: `ProfileShell` renders the full-page skeleton —
 * avatar placeholder, grey name bars, an empty tab strip — for exactly
 * `useProfileData`'s `loading`, which used to be the query's `isPending`, i.e.
 * "this key holds nothing yet". That entry is scoped by BOTH viewer and handle,
 * so it holds nothing on a fresh process, after an account switch (which clears
 * the whole client) and once the 30-minute `gcTime` has collected it — and in
 * every one of those cases the reader was shown placeholders for an account the
 * app was already holding a whole `User` for.
 *
 * A warm entry was never the problem and is not what these pin: react-query
 * serves cached data on the first render after a remount, so a mounted-and-
 * remounted screen never flashed. What these pin is the case where the entry is
 * EMPTY, which is the only way the skeleton can appear at all.
 */

const mockSupervision = { ready: true, supervised: false, isError: false };
jest.mock('@/hooks/useSupervisionState', () => ({ useSupervisionState: () => mockSupervision }));
// A federated profile is read through Mention's backend (`GET /profile/by-handle`),
// never from the browser against Oxy's discovery: the double answers as that
// route does, `{ profile }`, from what the test scripts on `mockResolveProfile`.
const mockBackendGet = jest.fn(
  async (endpoint: string, config?: { params?: { handle?: string } }) => {
    if (endpoint !== '/profile/by-handle') throw new Error(`unexpected ${endpoint}`);
    return { data: { profile: (await mockResolveProfile(config?.params?.handle)) ?? null } };
  },
);
jest.mock('@/utils/api', () => ({
  authenticatedClient: {
    get: (endpoint: string, config?: { params?: { handle?: string } }) =>
      mockBackendGet(endpoint, config),
  },
}));

const mockViewer: { current: User | null } = { current: null };
const mockFetchProfile = jest.fn<Promise<User | null>, [string | null]>();
const mockLoadAppearance = jest.fn();
const mockResolveProfile = jest.fn();
const mockByUsername = jest.fn();
beforeEach(() => {
  mockByUsername.mockReset();
  mockByUsername.mockResolvedValue(null);
});
const mockPeople = jest.fn();
const mockDocumentProfile = jest.fn<User | null, [string]>(() => null);

jest.mock('@/lib/documentBootstrap', () => ({
  bootstrapProfileFor: (handle: string) => mockDocumentProfile(handle),
}));

jest.mock('@oxy.so/services/ui/client', () => {
  const { useQuery } =
    jest.requireActual<typeof import('@tanstack/react-query')>('@tanstack/react-query');
  const byUsername = (username: string, viewerId: string) => [
    'users',
    'detail',
    'username',
    username.trim().toLowerCase(),
    'viewer',
    viewerId,
  ];
  return {
    useAuth: () => ({
      user: mockViewer.current,
      canUsePrivateApi: !!mockViewer.current,
      oxyServices: {
        users: { byUsername: mockByUsername },
        safety: { people: mockPeople },
        assets: { renderUrl: (ref: string) => `https://cloud.oxy.so/${ref}` },
      },
    }),
    // The SDK read's own freshness, verbatim — a 5-minute staleness, a
    // 30-minute retention, a re-read on mount and the viewer in the key — run on
    // a real react-query and presented as the Services 15 `RecordView` the hook
    // reads (`value`, `status`, `refresh`). The point of running a real cache
    // here rather than a stub is that "nothing to show yet" has to mean what it
    // means in the app: this key holds nothing.
    useUserByUsername: (username: string | null) => {
      const query = useQuery({
        queryKey: byUsername(username ?? '', mockViewer.current?.id ?? ''),
        queryFn: () => mockFetchProfile(username),
        enabled: Boolean(username),
        staleTime: 5 * 60 * 1000,
        gcTime: 30 * 60 * 1000,
        refetchOnMount: true,
      });
      const fetching = query.fetchStatus === 'fetching';
      return {
        // The SDK's `username` index: an answer under another name is not found.
        value:
          query.data?.username?.toLowerCase() === username?.trim().toLowerCase()
            ? query.data
            : undefined,
        status: query.status === 'pending' ? (fetching ? 'loading' : 'idle') : query.status,
        fetchStatus: query.fetchStatus,
        error: query.error,
        failureCount: query.failureCount,
        updatedAt: query.dataUpdatedAt,
        origin: query.data === undefined ? undefined : 'network',
        isLoading: query.isLoading,
        isFetching: fetching,
        refresh: async () => {
          await query.refetch();
        },
      };
    },
  };
});

jest.mock('@/stores/appearanceStore', () => ({
  useAppearanceStore: (selector: (state: unknown) => unknown) =>
    selector({ loadForUser: mockLoadAppearance }),
}));

jest.mock('@oxy.so/bloom/theme', () => ({
  APP_COLOR_PRESETS: { blue: {} },
  HEX_TO_APP_COLOR: {},
}));

jest.mock('@mention/shared-types/post', () => ({ MEDIA_VARIANT_BANNER: 'banner' }));

import { useProfileData } from '@/hooks/useProfileData';

function user(id: string, username: string, displayName: string): User {
  return {
    id,
    username,
    name: { displayName },
  } as unknown as User;
}

interface Snapshot {
  loading: boolean;
  displayName: string | null;
}

function Probe({ handle, sink }: { handle: string; sink: Snapshot[] }) {
  const { data, loading } = useProfileData(handle);
  sink.push({ loading, displayName: data?.design.displayName ?? null });
  return null;
}

function RefreshTrigger(_props: { onRefresh: () => Promise<void> }) {
  return null;
}

/**
 * Lets react-query's batched notifications reach the tree.
 *
 * SEVERAL TICKS, not one. Resolving the fetch, react-query writing the result
 * into the cache and the batched notification reaching this tree are separate
 * turns of the loop, and a single `setTimeout(0)` sometimes landed in the
 * middle: the sink still held the session seed, and "the authoritative profile
 * replaces the seed" failed 5 times in 30 runs on `main` — only sometimes,
 * which is the worst way for a suite to be wrong. 0 in 30 with the loop.
 */
async function settle() {
  for (let tick = 0; tick < 5; tick += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

function mountProbe(handle: string, sink: Snapshot[]) {
  const client = new QueryClient();
  let renderer: TestRenderer.ReactTestRenderer | undefined;
  act(() => {
    renderer = TestRenderer.create(
      <QueryClientProvider client={client}>
        <Probe handle={handle} sink={sink} />
      </QueryClientProvider>,
    );
  });
  return renderer as TestRenderer.ReactTestRenderer;
}

describe('useProfileData — the viewer’s own profile', () => {
  beforeEach(() => {
    mockFetchProfile.mockReset();
    mockLoadAppearance.mockReset();
    mockLoadAppearance.mockResolvedValue(null);
    mockViewer.current = null;
  });

  it('paints the session account on the FIRST render, with an empty cache', async () => {
    mockViewer.current = user('viewer-1', 'nate', 'Nate Isern');
    mockFetchProfile.mockResolvedValue(user('viewer-1', 'nate', 'Nate Isern'));

    const sink: Snapshot[] = [];
    const renderer = mountProbe('nate', sink);

    // Before the fetch has answered: no skeleton, and the reader's own name.
    expect(sink[0]).toEqual({ loading: false, displayName: 'Nate Isern' });

    await settle();
    expect(mockLoadAppearance).toHaveBeenCalledWith('viewer-1', true);
    act(() => renderer.unmount());
  });

  it('shows every saved place as its location', async () => {
    const places = jest.fn();
    function Place() {
      places(useProfileData('fixture').data?.locationsLabel);
      return null;
    }
    for (const [locations, expected] of [
      [
        [
          { id: 'a', name: ' Barcelona ' },
          { id: 'b', name: 'Madrid, Spain' },
          { id: 'c', name: 'Barcelona' },
        ],
        'Barcelona · Madrid, Spain',
      ],
      [[], undefined],
      [[{ id: 'a' }, { id: 'b', name: 'Madrid' }], 'Madrid'],
      [[{ id: 'a' }], undefined],
    ]) {
      mockViewer.current = { ...user('owner', 'fixture', 'Fixture'), locations } as User;
      mockFetchProfile.mockResolvedValue(mockViewer.current);
      let renderer!: TestRenderer.ReactTestRenderer;
      act(() => {
        renderer = TestRenderer.create(
          <QueryClientProvider client={new QueryClient()}>
            <Place />
          </QueryClientProvider>,
        );
      });
      await settle();
      expect(places).toHaveBeenLastCalledWith(expected);
      act(() => renderer.unmount());
    }
  });

  it('reads the private hasStories hint only in the owner’s design request', async () => {
    mockViewer.current = user('owner', 'fixture', 'Fixture');
    mockFetchProfile.mockResolvedValue(mockViewer.current);
    mockLoadAppearance.mockResolvedValue({ hasStories: true, highlightsCount: 2 });
    const client = new QueryClient();
    const view = jest.fn();
    function Stories() {
      const { data } = useProfileData('fixture');
      view(data?.hasStories, data?.highlightsCount);
      return null;
    }
    let renderer!: TestRenderer.ReactTestRenderer;
    await act(async () => {
      renderer = TestRenderer.create(
        <QueryClientProvider client={client}>
          <Stories />
        </QueryClientProvider>,
      );
    });
    await settle();
    expect(mockLoadAppearance).toHaveBeenCalledWith('owner', true);
    expect(view).toHaveBeenLastCalledWith(true, 2);
    act(() => renderer.unmount());
    client.clear();

    mockViewer.current = user('other', 'visitor', 'Visitor');
    mockLoadAppearance.mockResolvedValue({ highlightsCount: 1 });
    const other = mountProbe('fixture', []);
    await settle();
    expect(mockLoadAppearance).toHaveBeenLastCalledWith('owner');
    act(() => other.unmount());
  });

  it('still fetches, and the authoritative profile replaces the seed', async () => {
    mockViewer.current = user('viewer-1', 'nate', 'Nate');
    mockFetchProfile.mockResolvedValue(user('viewer-1', 'nate', 'Nate Isern'));

    const sink: Snapshot[] = [];
    const renderer = mountProbe('nate', sink);
    await settle();

    expect(mockFetchProfile).toHaveBeenCalledWith('nate');
    expect(sink[sink.length - 1]).toEqual({ loading: false, displayName: 'Nate Isern' });
    // Never a skeleton at any point, including while the fetch was in flight.
    expect(sink.every((snapshot) => snapshot.loading === false)).toBe(true);
    act(() => renderer.unmount());
  });

  it('matches the handle case-insensitively, the way the query key does', () => {
    mockViewer.current = user('viewer-1', 'Nate', 'Nate Isern');
    mockFetchProfile.mockResolvedValue(null);

    const sink: Snapshot[] = [];
    const renderer = mountProbe('nate', sink);

    expect(sink[0]).toEqual({ loading: false, displayName: 'Nate Isern' });
    act(() => renderer.unmount());
  });

  it('invents nothing for SOMEBODY ELSE’s profile — that one still loads', () => {
    mockViewer.current = user('viewer-1', 'nate', 'Nate Isern');
    mockFetchProfile.mockResolvedValue(user('other-1', 'ada', 'Ada'));

    const sink: Snapshot[] = [];
    const renderer = mountProbe('ada', sink);

    expect(sink[0]).toEqual({ loading: true, displayName: null });
    act(() => renderer.unmount());
  });

  it('invents nothing while the session is unresolved', () => {
    mockViewer.current = null;
    mockFetchProfile.mockResolvedValue(user('viewer-1', 'nate', 'Nate Isern'));

    const sink: Snapshot[] = [];
    const renderer = mountProbe('nate', sink);

    expect(sink[0]).toEqual({ loading: true, displayName: null });
    act(() => renderer.unmount());
  });

  it('shows a profile Oxy answers under another username', async () => {
    const merged = user('other-1', 'ada-lovelace', 'Ada');
    mockFetchProfile.mockResolvedValue(merged);
    mockByUsername.mockResolvedValue(merged);

    const sink: Snapshot[] = [];
    const renderer = mountProbe('ada', sink);
    await settle();

    expect(mockByUsername).toHaveBeenCalledWith('ada');
    expect(sink.at(-1)).toEqual({ loading: false, displayName: 'Ada' });
    act(() => renderer.unmount());
  });

  it('refreshes identity and appearance together for profile pull-to-refresh', async () => {
    mockViewer.current = user('viewer-1', 'nate', 'Nate');
    mockFetchProfile
      .mockResolvedValueOnce(user('viewer-1', 'nate', 'Nate'))
      .mockResolvedValueOnce(user('viewer-1', 'nate', 'Nate refreshed'));
    mockLoadAppearance
      .mockResolvedValueOnce({
        oxyUserId: 'viewer-1',
        postsCount: 1,
        profileHeaderImage: 'old-banner',
      })
      .mockResolvedValueOnce({
        oxyUserId: 'viewer-1',
        postsCount: 2,
        profileHeaderImage: 'new-banner',
        profileHeaderImageDark: 'dark-banner',
      });

    const snapshots: {
      bannerUrl?: string;
      bannerDarkUrl?: string;
      displayName: string | null;
      postsCount?: number;
    }[] = [];
    function RefreshProbe() {
      const result = useProfileData('nate');
      snapshots.push({
        bannerUrl: result.data?.design.bannerUrl,
        bannerDarkUrl: result.data?.design.bannerDarkUrl,
        displayName: result.data?.design.displayName ?? null,
        postsCount: result.data?.postsCount,
      });
      return <RefreshTrigger onRefresh={result.refresh} />;
    }

    const client = new QueryClient();
    let renderer: TestRenderer.ReactTestRenderer | undefined;
    act(() => {
      renderer = TestRenderer.create(
        <QueryClientProvider client={client}>
          <RefreshProbe />
        </QueryClientProvider>,
      );
    });
    await settle();

    await act(async () => {
      await renderer?.root.findByType(RefreshTrigger).props.onRefresh();
    });
    await settle();

    expect(mockFetchProfile).toHaveBeenCalledTimes(2);
    expect(mockLoadAppearance).toHaveBeenCalledTimes(2);
    expect(snapshots[snapshots.length - 1]).toEqual({
      bannerUrl: 'https://cloud.oxy.so/new-banner',
      bannerDarkUrl: 'https://cloud.oxy.so/dark-banner',
      displayName: 'Nate refreshed',
      postsCount: 2,
    });
    act(() => renderer?.unmount());
  });
});

describe('useProfileData — Oxy-proven public aliases', () => {
  beforeEach(() => {
    mockViewer.current = null;
    mockResolveProfile.mockReset();
    mockLoadAppearance.mockResolvedValue(null);
  });
  const canonical = {
    ...user('fresh-person', 'freshperson@instagram.com', 'Fresh Person'),
    externalIdentities: [
      {
        canonicalAcct: 'freshperson@threads.net',
        network: 'threads.net',
        protocol: 'activitypub',
        actorUri: 'https://threads.net/ap/users/freshperson',
        transportAcct: 'freshperson@threads.net',
        sourceUserId: 'threads-source',
      },
      {
        canonicalAcct: 'freshperson@instagram.com',
        network: 'instagram.com',
        protocol: 'activitypub',
        actorUri: 'https://bridge.example/users/freshperson',
        transportAcct: 'freshperson@bridge.example',
        sourceUserId: 'instagram-source',
      },
    ],
  };
  it.each([
    ['freshperson@threads.net', canonical, 'Fresh Person'],
    ['freshperson@bridge.example', canonical, null],
    ['freshperson@threads.net', { ...canonical, externalIdentities: [] }, null],
  ])(
    'gates first uncached route %s by the resolved Oxy aliases',
    async (handle, response, displayName) => {
      mockResolveProfile.mockResolvedValue(response);
      const sink: Snapshot[] = [];
      const renderer = mountProbe(handle, sink);
      await settle();
      expect(mockResolveProfile).toHaveBeenCalledWith(handle);
      expect(mockBackendGet).toHaveBeenCalledWith('/profile/by-handle', { params: { handle } });
      expect(sink.at(-1)).toMatchObject({ loading: false, displayName });
      act(() => renderer.unmount());
    },
  );
});

/**
 * A federated profile's account facts come from its origin (`remote` on the
 * design DTO): the metadata table, locked/memorial, and the origin's post total
 * in place of the count of posts Mention imported — when the origin reports one.
 */
describe('useProfileData — a federated profile’s origin facts', () => {
  const federated = {
    ...user('fed-1', 'alice@mastodon.example', 'Alice'),
    isFederated: true,
    externalIdentities: [
      {
        canonicalAcct: 'alice@mastodon.example',
        network: 'mastodon.example',
        protocol: 'activitypub',
        actorUri: 'https://mastodon.example/users/alice',
        transportAcct: 'alice@mastodon.example',
        sourceUserId: 'alice-source',
      },
    ],
  };
  const fields = [{ name: 'Site', value: 'https://alice.example/' }];

  beforeEach(() => {
    mockViewer.current = null;
    mockResolveProfile.mockReset().mockResolvedValue(federated);
    mockLoadAppearance.mockReset();
  });

  it.each([
    [
      'states what the origin reports',
      { postsCount: 4096, fields, locked: true, memorial: true },
      { postsCount: 4096, fields, locked: true, memorial: true },
    ],
    [
      'falls back to the imported count when the origin reports none',
      {},
      { postsCount: 3, fields: undefined, locked: false, memorial: false },
    ],
  ])('%s', async (_case, remote, expected) => {
    mockLoadAppearance.mockResolvedValue({ oxyUserId: 'fed-1', postsCount: 3, remote });
    const seen: Record<string, unknown>[] = [];
    function FactsProbe() {
      const { data } = useProfileData('alice@mastodon.example');
      if (data)
        seen.push({
          postsCount: data.postsCount,
          fields: data.fields,
          locked: data.locked,
          memorial: data.memorial,
        });
      return null;
    }
    let renderer: TestRenderer.ReactTestRenderer | undefined;
    act(() => {
      renderer = TestRenderer.create(
        <QueryClientProvider client={new QueryClient()}>
          <FactsProbe />
        </QueryClientProvider>,
      );
    });
    await settle();
    expect(seen.at(-1)).toEqual(expected);
    act(() => renderer?.unmount());
  });
});

/**
 * "No such profile" and "the lookup failed" are different answers: the first
 * ends in "Profile not found", the second in a retry (OxyHQ/Mention#1124 — the
 * connections screen needs to tell them apart, and could not).
 */
describe('useProfileData — a profile that cannot be shown', () => {
  interface Outcome {
    loading: boolean;
    error: boolean;
    notFound: boolean;
  }

  function OutcomeProbe({ handle, sink }: { handle: string; sink: Outcome[] }) {
    const { loading, error, notFound } = useProfileData(handle);
    sink.push({ loading, error, notFound });
    return null;
  }

  async function outcomeFor(handle: string): Promise<Outcome> {
    const sink: Outcome[] = [];
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    let renderer: TestRenderer.ReactTestRenderer | undefined;
    act(() => {
      renderer = TestRenderer.create(
        <QueryClientProvider client={client}>
          <OutcomeProbe handle={handle} sink={sink} />
        </QueryClientProvider>,
      );
    });
    await settle();
    act(() => renderer?.unmount());
    return sink[sink.length - 1];
  }

  beforeEach(() => {
    mockViewer.current = null;
    mockFetchProfile.mockReset();
  });

  it('reports a 404 as not found', async () => {
    mockFetchProfile.mockRejectedValue(Object.assign(new Error('Not found'), { status: 404 }));
    expect(await outcomeFor('qa_missing')).toEqual({ loading: false, error: true, notFound: true });
  });

  it('reports a lookup that resolved with no profile as not found', async () => {
    mockFetchProfile.mockResolvedValue(null);
    expect(await outcomeFor('qa_missing')).toEqual({ loading: false, error: true, notFound: true });
  });

  it('reports a failed lookup as an error, not as not found', async () => {
    mockFetchProfile.mockRejectedValue(Object.assign(new Error('Bad gateway'), { status: 502 }));
    expect(await outcomeFor('someone')).toEqual({ loading: false, error: true, notFound: false });
  });
});

describe('useProfileData — the profile the document was served for', () => {
  beforeEach(() => {
    mockFetchProfile.mockReset();
    mockLoadAppearance.mockReset();
    mockLoadAppearance.mockResolvedValue(null);
    mockDocumentProfile.mockReset();
    mockDocumentProfile.mockReturnValue(null);
    mockViewer.current = null;
  });

  it('paints it on the first render and starts the design read before Oxy answers', async () => {
    mockDocumentProfile.mockImplementation((handle) =>
      handle === 'ada' ? user('ada-1', 'ada', 'Ada') : null,
    );
    let answer: (value: User) => void = () => undefined;
    mockFetchProfile.mockReturnValue(
      new Promise<User>((resolve) => {
        answer = resolve;
      }),
    );

    const sink: Snapshot[] = [];
    const renderer = mountProbe('ada', sink);
    await settle();

    expect(sink[0]).toEqual({ loading: false, displayName: 'Ada' });
    // The Oxy lookup is still in flight; the id-keyed read did not wait for it.
    expect(mockLoadAppearance).toHaveBeenCalledWith('ada-1');

    await act(async () => answer(user('ada-1', 'ada', 'Ada Lovelace')));
    await settle();
    expect(sink[sink.length - 1]).toEqual({ loading: false, displayName: 'Ada Lovelace' });
    act(() => renderer.unmount());
  });

  it('is not consulted without a handle', () => {
    const sink: Snapshot[] = [];
    const renderer = mountProbe('', sink);

    expect(mockDocumentProfile).not.toHaveBeenCalled();
    expect(sink[0]).toEqual({ loading: false, displayName: null });
    act(() => renderer.unmount());
  });

  it('is never used for another handle', () => {
    mockDocumentProfile.mockImplementation((handle) =>
      handle === 'ada' ? user('ada-1', 'ada', 'Ada') : null,
    );
    mockFetchProfile.mockResolvedValue(user('bob-1', 'bob', 'Bob'));

    const sink: Snapshot[] = [];
    const renderer = mountProbe('bob', sink);

    expect(sink[0]).toEqual({ loading: true, displayName: null });
    act(() => renderer.unmount());
  });
});

describe('supervised minimal profile identity', () => {
  beforeEach(() => {
    mockSupervision.ready = true;
    mockSupervision.supervised = true;
    mockViewer.current = user('child-1', 'child', 'Child');
    mockFetchProfile.mockReset();
    mockLoadAppearance.mockReset();
    mockPeople.mockReset();
    mockDocumentProfile.mockReturnValue({
      ...user('ada-1', 'ada', 'Ada'),
      bio: 'Unrated biography',
    });
  });
  afterEach(() => {
    mockSupervision.supervised = false;
  });

  it('gets a minimal identity from the canonical safety API without fetching full profile text', async () => {
    mockPeople.mockResolvedValue({
      items: [{ accountId: 'ada-1', username: 'ada', displayName: 'Ada' }],
    });
    const sink: Snapshot[] = [];
    const renderer = mountProbe('ada', sink);
    await settle();
    expect(mockPeople).toHaveBeenCalledWith({ query: 'ada' });
    expect(mockFetchProfile).not.toHaveBeenCalled();
    expect(mockLoadAppearance).not.toHaveBeenCalled();
    expect(sink.at(-1)).toEqual({ loading: false, displayName: 'Ada' });
    act(() => renderer.unmount());
  });

  it('shows its own session identity and refreshes another person only through the safety API', async () => {
    mockPeople.mockResolvedValue({
      items: [{ accountId: 'ada-1', username: 'ada', displayName: 'Ada' }],
    });
    const own: Snapshot[] = [];
    const ownRenderer = mountProbe('child', own);
    await settle();
    expect(own.at(-1)).toEqual({ loading: false, displayName: 'Child' });
    expect(mockPeople).not.toHaveBeenCalled();
    act(() => ownRenderer.unmount());

    function RefreshProbe() {
      return <RefreshTrigger onRefresh={useProfileData('ada').refresh} />;
    }
    let renderer: TestRenderer.ReactTestRenderer | undefined;
    act(() => {
      renderer = TestRenderer.create(
        <QueryClientProvider client={new QueryClient()}>
          <RefreshProbe />
        </QueryClientProvider>,
      );
    });
    await settle();
    await act(async () => {
      await renderer?.root.findByType(RefreshTrigger).props.onRefresh();
    });
    expect(mockPeople).toHaveBeenCalledTimes(2);
    expect(mockFetchProfile).not.toHaveBeenCalled();
    act(() => renderer?.unmount());
  });

  it('does not fall back to a full document identity when the safety API is unavailable', async () => {
    mockPeople.mockRejectedValue(new Error('authority unavailable'));
    const sink: Snapshot[] = [];
    const renderer = mountProbe('ada', sink);
    await settle();
    expect(sink.at(-1)).toEqual({ loading: false, displayName: null });
    expect(mockFetchProfile).not.toHaveBeenCalled();
    expect(mockLoadAppearance).not.toHaveBeenCalled();
    act(() => renderer.unmount());
  });
});

describe('useProfileData — a federated profile on pull-to-refresh', () => {
  it('asks the backend for a fresh read on refresh only, never on an ordinary open', async () => {
    mockViewer.current = null;
    const federated = {
      ...user('fed-2', 'bob@mastodon.example', 'Bob'),
      isFederated: true,
      externalIdentities: [
        {
          canonicalAcct: 'bob@mastodon.example',
          network: 'mastodon.example',
          protocol: 'activitypub',
          actorUri: 'https://mastodon.example/users/bob',
          transportAcct: 'bob@mastodon.example',
          sourceUserId: 'bob-source',
        },
      ],
    };
    mockResolveProfile.mockReset().mockResolvedValue(federated);
    mockBackendGet.mockClear();
    function FederatedRefreshProbe() {
      const result = useProfileData('bob@mastodon.example');
      return <RefreshTrigger onRefresh={result.refresh} />;
    }
    const client = new QueryClient();
    let renderer: TestRenderer.ReactTestRenderer | undefined;
    act(() => {
      renderer = TestRenderer.create(
        <QueryClientProvider client={client}>
          <FederatedRefreshProbe />
        </QueryClientProvider>,
      );
    });
    await settle();
    expect(mockBackendGet).toHaveBeenCalledWith('/profile/by-handle', {
      params: { handle: 'bob@mastodon.example' },
    });

    await act(async () => {
      await renderer?.root.findByType(RefreshTrigger).props.onRefresh();
    });
    await settle();
    expect(mockBackendGet).toHaveBeenLastCalledWith('/profile/by-handle', {
      params: { handle: 'bob@mastodon.example', fresh: '1' },
    });
    act(() => renderer?.unmount());
  });
});
