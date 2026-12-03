import type React from 'react';
import { Text } from 'react-native';
import TestRenderer, { act } from 'react-test-renderer';
import type { PostOriginPerson, PostUser } from '@mention/shared-types';
import { catalogText } from '@/test-support/catalog';
import { EngagementList } from '../EngagementList.bloom';
import { toElement } from '@oxy.so/bloom-language';

/**
 * The likes and reposts of a post from another network: the accounts Mention
 * holds, then whoever that network lists, as one list with nobody twice. A list
 * the network does not publish says it is incomplete, one with nobody it can show
 * never says nobody did it, and nobody is resolved (so no account is created)
 * until the reader opens or follows them. Following them is the app's canonical
 * follow: the Oxy follow edge first, the other network beside it.
 */

jest.mock('@oxy.so/core', () => ({
  getNormalizedUserHandle: (user: { username?: string; instance?: string } | undefined) => {
    if (!user?.username) return null;
    return user.instance && !user.username.includes('@')
      ? `${user.username}@${user.instance}`
      : user.username;
  },
}));
jest.mock('@oxy.so/core/logger', () => {
  const logger = { warn: jest.fn(), error: jest.fn(), info: jest.fn(), debug: jest.fn() };
  return { logger, createLogger: () => logger };
});
jest.mock('react-i18next', () =>
  jest.requireActual('@/test-support/catalog').catalogTranslationMock(),
);

const mockPush = jest.fn();
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  useRouter: () => ({ push: mockPush }),
}));

const mockGetPostLikes = jest.fn();
const mockGetPostOriginPeople = jest.fn();
const mockResolve = jest.fn();
const mockFollow = jest.fn();
const mockUnfollow = jest.fn();
jest.mock('@/services/feedService', () => ({
  feedService: {
    getPostLikes: (...args: unknown[]) => mockGetPostLikes(...args),
    getPostReposts: jest.fn(),
    getPostOriginPeople: (...args: unknown[]) => mockGetPostOriginPeople(...args),
    resolveExternalActor: (...args: unknown[]) => mockResolve(...args),
    followFederatedActor: (...args: unknown[]) => mockFollow(...args),
    unfollowFederatedActor: (...args: unknown[]) => mockUnfollow(...args),
  },
}));

const mockOxyFollow = jest.fn();
const mockSetFollowStatus = jest.fn();
/** The canonical (SDK) follow buttons drawn, by the account they follow. */
const mockCanonical = new Map<string, (following: boolean) => void>();
jest.mock('@oxy.so/services/ui/client', () => ({
  useAuth: () => ({
    canUsePrivateApi: true,
    user: { id: 'viewer' },
    oxyServices: { follows: { follow: (...args: unknown[]) => mockOxyFollow(...args) } },
  }),
  useFollow: () => ({ setFollowStatusForUser: mockSetFollowStatus }),
  FollowButton: ({
    userId,
    onFollowChange,
  }: {
    userId: string;
    onFollowChange: (following: boolean) => void;
  }) => {
    mockCanonical.set(userId, onFollowChange);
    return null;
  },
}));
let mockAccount = 'viewer';
jest.mock('@/lib/accountScope', () => ({ currentAccountId: () => mockAccount }));
const mockRankingChanged = jest.fn();
jest.mock('@/stores/feedRankingInvalidation', () => ({
  notifyFeedRankingChanged: (...args: unknown[]) => mockRankingChanged(...args),
}));
interface UnfollowedButton {
  onFollowChange: () => void;
  loading: boolean;
}
let mockFollowButtons: UnfollowedButton[] = [];
jest.mock('@oxy.so/bloom/media-header', () => ({
  ...jest.requireActual('@oxy.so/bloom/media-header'),
  FollowButton: (props: UnfollowedButton) => {
    mockFollowButtons.push(props);
    return null;
  },
}));
const mockToast = jest.fn();
jest.mock('@oxy.so/bloom/toast', () => ({
  ...jest.requireActual('@oxy.so/bloom/toast'),
  toast: (...args: unknown[]) => mockToast(...args),
}));
jest.mock('@oxy.so/bloom/loading', () => ({
  ...jest.requireActual('@oxy.so/bloom/loading'),
  Loading: () => null,
}));
jest.mock('@oxy.so/bloom/typography', () => {
  const { Text: RNText } = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    ...jest.requireActual('@oxy.so/bloom/typography'),
    Text: RNText,
  };
});
jest.mock('@oxy.so/bloom/screen', () => ({
  ...jest.requireActual('@oxy.so/bloom/screen'),
  Screen: ({ children }: { children: React.ReactNode }) => children,
}));
let mockEndReached: () => void = () => {};
let mockRenderItem: (info: { item: unknown }) => React.ReactElement;
let mockData: unknown[] = [];
jest.mock('@oxy.so/bloom/list', () => {
  const { Fragment } = jest.requireActual<typeof import('react')>('react');
  return {
    ...jest.requireActual('@oxy.so/bloom/list'),
    VirtualList: ({
      data,
      renderItem,
      keyExtractor,
      onEndReached,
      ListEmptyComponent,
      ListFooterComponent,
    }: {
      data: unknown[];
      renderItem: (info: { item: unknown }) => React.ReactNode;
      keyExtractor: (item: unknown) => string;
      onEndReached: () => void;
      ListEmptyComponent: React.ReactNode;
      ListFooterComponent: React.ReactNode;
    }) => {
      mockEndReached = onEndReached;
      mockRenderItem = renderItem as typeof mockRenderItem;
      mockData = data;
      return (
        <>
          {data.length
            ? data.map((item) => (
                <Fragment key={keyExtractor(item)}>{renderItem({ item })}</Fragment>
              ))
            : ListEmptyComponent}
          {ListFooterComponent}
        </>
      );
    },
  };
});
jest.mock('@oxy.so/bloom/page-header', () => ({
  ...jest.requireActual('@oxy.so/bloom/page-header'),
  PageHeader: () => null,
}));
let mockRetry: (() => void) | undefined;
jest.mock('@oxy.so/bloom/button', () => ({
  ...jest.requireActual('@oxy.so/bloom/button'),
  Button: ({ children, onPress }: { children?: React.ReactNode; onPress: () => void }) => {
    if (children) mockRetry = onPress;
    return null;
  },
}));
jest.mock('@oxy.so/bloom/icons/RiCloseLine', () => ({
  ...jest.requireActual('@oxy.so/bloom/icons/RiCloseLine'),
  RiCloseLine: () => null,
}));
jest.mock('@/components/loading/ContentSkeleton.bloom', () => {
  // `ListSkeleton`: the migrated module's view(s); each mocked component is drawn as the view's node.
  // The language is read when a view is drawn, not here: a factory runs mid-import.
  const mod = (() => ({ ListSkeleton: () => null }))() as Record<string, unknown>;
  // Each mocked view is its own element type: the view a TS importer imports is what it finds
  // drawn (`findByType(X)`, `element.type === X`). Called by a view, it is that element; drawn
  // by React (the marker prop), it draws the mock, whose hooks run in that draw. A node the mock
  // gives (a mock that was a view already) is drawn as that node.
  const drawing = '__bloomMockDrawn';
  const asView = (c: unknown) => {
    if (
      !(
        typeof c === 'function' ||
        typeof c === 'string' ||
        (typeof c === 'object' && c !== null && '$$typeof' in c)
      )
    )
      return c;
    const component =
      typeof c !== 'function' ||
      Boolean((c as { prototype?: { isReactComponent?: unknown } }).prototype?.isReactComponent);
    const View = (props?: Record<string, unknown>): unknown => {
      // The language's core entry: the root's source pulls in every family (454 modules under
      // jest-expo, seconds on a cold cache); these three are the core's.
      const { Embed, isNode, toElement } = jest.requireActual<
        typeof import('@oxy.so/bloom-language/core')
      >('@oxy.so/bloom-language/core');
      const { createElement, isValidElement } = jest.requireActual<typeof import('react')>('react');
      const given: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(props ?? {})) {
        // A node handed in a prop (the view's children) is the element the TS component took.
        if (k !== drawing)
          given[k] = isNode(v)
            ? toElement(v)
            : Array.isArray(v)
              ? v.map((x, i) => (isNode(x) ? toElement(x, i) : x))
              : v;
      }
      if (props?.[drawing] !== true)
        return Embed(createElement(View as never, { ...given, [drawing]: true }));
      if (component) return createElement(c as never, given);
      const out = (c as (props: object) => unknown)(given);
      return isValidElement(out) || out == null || typeof out === 'string'
        ? out
        : toElement(out as never);
    };
    return Object.assign(View, {
      displayName:
        (c as { displayName?: string; name?: string }).displayName ?? (c as { name?: string }).name,
    });
  };
  return { ...mod, ListSkeleton: asView(mod.ListSkeleton) };
});
const mockEmptyState = jest.fn();
jest.mock('@/components/common/EmptyState.bloom', () => ({
  EmptyState: (props: unknown) => {
    mockEmptyState(props);
    return null;
  },
}));

interface Row {
  profile: { id: string; username?: string; isFederated?: boolean; instance?: string };
  showFollowButton?: boolean;
  onPress: () => void;
}
let mockRows = new Map<string, Row>();
jest.mock('@/components/ProfileCard', () => {
  const { Text: RNText } = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    ProfileCard: (props: Row & { accessory?: React.ReactNode }) => {
      mockRows.set(props.profile.id, props);
      return (
        <>
          <RNText>{`row:${props.profile.username}`}</RNText>
          {props.accessory}
        </>
      );
    },
    ProfileCardSkeletonList: () => null,
  };
});

const user = (id: string, username: string): PostUser => ({ id, username, name: {} });
const listed = (handle: string, extra: Partial<PostOriginPerson> = {}): PostOriginPerson => ({
  key: `https://${handle.split('@')[1]}/users/${handle.split('@')[0]}`,
  handle,
  resolve: handle,
  ...extra,
});
const ok = (people: PostOriginPerson[], nextCursor?: string) => ({
  status: 'ok' as const,
  people,
  nextCursor,
});
const local = (users: PostUser[], extra: Record<string, unknown> = {}) => ({
  users,
  hasMore: false,
  totalCount: users.length,
  ...extra,
});

async function flush(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

const mounted: TestRenderer.ReactTestRenderer[] = [];
const onClose = jest.fn();
const onNavigate = jest.fn();

async function open(): Promise<TestRenderer.ReactTestRenderer> {
  let renderer!: TestRenderer.ReactTestRenderer;
  await act(async () => {
    renderer = TestRenderer.create(
      toElement(EngagementList({ postId: 'post-1', type: 'likes', onClose, onNavigate })),
    );
  });
  await flush();
  mounted.push(renderer);
  return renderer;
}

const texts = (renderer: TestRenderer.ReactTestRenderer): string[] =>
  renderer.root
    .findAllByType(Text)
    .map((node) => node.props.children)
    .filter((child): child is string => typeof child === 'string');
const rows = (renderer: TestRenderer.ReactTestRenderer) =>
  texts(renderer)
    .filter((text) => text.startsWith('row:'))
    .map((text) => text.slice('row:'.length));
const emptyState = () => mockEmptyState.mock.calls.at(-1)?.[0];

beforeEach(() => {
  jest.clearAllMocks();
  mockRows = new Map();
  mockFollowButtons = [];
  mockCanonical.clear();
  mockAccount = 'viewer';
  mockRetry = undefined;
  mockFollow.mockResolvedValue({ success: true, pending: false });
  mockUnfollow.mockResolvedValue({ success: true });
  mockOxyFollow.mockResolvedValue({});
});

afterEach(async () => {
  for (const renderer of mounted.splice(0)) await act(async () => renderer.unmount());
});

it('asks the origin nothing for a list that offers nothing', async () => {
  mockGetPostLikes.mockResolvedValue(local([user('1', 'ada')]));
  const renderer = await open();
  await act(async () => mockEndReached());

  expect(rows(renderer)).toEqual(['ada']);
  expect(mockGetPostOriginPeople).not.toHaveBeenCalled();
});

it('follows the local list with the origin one, nobody twice, drawn like anybody', async () => {
  mockGetPostLikes.mockResolvedValue(
    local([user('1', 'ada'), user('2', 'grace@one.example')], { origin: true }),
  );
  mockGetPostOriginPeople.mockResolvedValue(
    ok([
      listed('grace@one.example'),
      listed('other@one.example', { user: user('1', 'other@one.example') }),
      listed('known@two.example', { user: user('3', 'known@two.example') }),
      listed('new@three.example', { displayName: 'New Person' }),
    ]),
  );

  const renderer = await open();

  expect(mockGetPostOriginPeople).toHaveBeenCalledWith('post-1', 'likes', undefined);
  expect(rows(renderer)).toEqual([
    'ada',
    'grace@one.example',
    'known@two.example',
    'new@three.example',
  ]);
  // A known account is a native row; an unknown one is a federated row.
  expect(mockRows.get('3')?.showFollowButton).toBe(true);
  expect(mockRows.get('https://three.example/users/new')?.profile).toMatchObject({
    isFederated: true,
    instance: 'three.example',
  });
  // Showing somebody resolves nobody.
  expect(mockResolve).not.toHaveBeenCalled();
});

it('asks the origin only once the local list is complete', async () => {
  mockGetPostLikes
    .mockResolvedValueOnce(
      local([user('1', 'ada')], { origin: true, hasMore: true, nextCursor: 'local-2' }),
    )
    .mockResolvedValueOnce(local([user('2', 'grace')], { origin: true }));
  mockGetPostOriginPeople.mockResolvedValue(ok([]));

  await open();
  expect(mockGetPostOriginPeople).not.toHaveBeenCalled();

  await act(async () => mockEndReached());
  await flush();
  expect(mockGetPostLikes).toHaveBeenLastCalledWith('post-1', 'local-2');
  expect(mockGetPostOriginPeople).toHaveBeenCalledTimes(1);
});

it('reads the next page at the end of the list, and skips past a page that adds nobody', async () => {
  mockGetPostLikes.mockResolvedValue(local([], { origin: true }));
  mockGetPostOriginPeople
    .mockResolvedValueOnce(ok([], 'p1'))
    .mockResolvedValueOnce(ok([listed('a@x.example')], 'p2'))
    .mockResolvedValueOnce(ok([listed('b@x.example')]));

  const renderer = await open();
  expect(rows(renderer)).toEqual(['a@x.example']);
  expect(mockGetPostOriginPeople).toHaveBeenCalledTimes(2);

  await act(async () => mockEndReached());
  await flush();
  expect(mockGetPostOriginPeople).toHaveBeenLastCalledWith('post-1', 'likes', 'p2');
  expect(rows(renderer)).toEqual(['a@x.example', 'b@x.example']);

  await act(async () => mockEndReached());
  expect(mockGetPostOriginPeople).toHaveBeenCalledTimes(3);
});

it('goes on past a page of people it already shows, without waiting to be scrolled', async () => {
  mockGetPostLikes.mockResolvedValue(local([user('1', 'grace@one.example')], { origin: true }));
  mockGetPostOriginPeople
    .mockResolvedValueOnce(
      ok(
        [
          listed('Grace@one.example'),
          listed('other@one.example', { user: user('1', 'other@one.example') }),
        ],
        'p1',
      ),
    )
    .mockResolvedValueOnce(ok([listed('a@x.example')], 'p2'))
    .mockResolvedValueOnce(ok([listed('a@x.example')], 'p3'))
    .mockResolvedValueOnce(ok([listed('b@x.example')]));

  const renderer = await open();
  expect(mockGetPostOriginPeople).toHaveBeenCalledTimes(2);

  // A repeat of an earlier page adds nobody either.
  await act(async () => mockEndReached());
  await flush();
  expect(mockGetPostOriginPeople).toHaveBeenCalledTimes(4);
  expect(rows(renderer)).toEqual(['grace@one.example', 'a@x.example', 'b@x.example']);
});

it.each([
  ['withheld from this reader', { partial: true }, 'post.engagement.originFiltered'],
  ['beyond what is read', { truncated: true }, 'post.engagement.originTruncated'],
])('never says "no likes" when everybody listed is %s', async (_, flag, message) => {
  mockGetPostLikes.mockResolvedValue(local([], { origin: true }));
  mockGetPostOriginPeople.mockResolvedValue({ ...ok([]), ...flag });

  await open();

  expect(emptyState()).toMatchObject({
    title: catalogText('post.engagement.originNoneShown'),
    subtitle: catalogText(message),
  });
});

it('says a list its network does not publish is incomplete', async () => {
  mockGetPostLikes.mockResolvedValue(local([user('1', 'ada')], { origin: true }));
  mockGetPostOriginPeople.mockResolvedValue({ status: 'not-exposed', people: [] });

  const renderer = await open();

  expect(texts(renderer)).toContain(catalogText('post.engagement.originPartial'));
  expect(mockRetry).toBeUndefined();
});

it('never says "no likes" when the network just does not say who', async () => {
  mockGetPostLikes.mockResolvedValue(local([], { origin: true }));
  mockGetPostOriginPeople.mockResolvedValue({ status: 'not-exposed', people: [] });

  await open();

  expect(emptyState()).toMatchObject({
    title: catalogText('post.engagement.originNotShared'),
    subtitle: catalogText('post.engagement.originPartial'),
  });
});

it('says nobody liked it only when both lists are empty', async () => {
  mockGetPostLikes.mockResolvedValue(local([], { origin: true }));
  mockGetPostOriginPeople.mockResolvedValue(ok([]));

  await open();

  expect(emptyState()).toMatchObject({ title: catalogText('post.engagement.noLikes') });
});

it('says a list that goes further than it is read is not whole', async () => {
  mockGetPostLikes.mockResolvedValue(local([], { origin: true }));
  mockGetPostOriginPeople.mockResolvedValue({ ...ok([listed('a@x.example')]), truncated: true });

  const renderer = await open();

  expect(texts(renderer)).toContain(catalogText('post.engagement.originTruncated'));
});

it('retries the page that could not be read', async () => {
  mockGetPostLikes.mockResolvedValue(local([user('1', 'ada')], { origin: true }));
  mockGetPostOriginPeople
    .mockResolvedValueOnce(ok([listed('a@x.example')], 'p1'))
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce(ok([listed('b@x.example')]));

  const renderer = await open();
  await act(async () => mockEndReached());
  await flush();
  expect(texts(renderer)).toContain(catalogText('post.engagement.originUnavailable'));
  // Scrolling does not hammer a read that failed.
  await act(async () => mockEndReached());
  expect(mockGetPostOriginPeople).toHaveBeenCalledTimes(2);

  await act(async () => mockRetry?.());
  await flush();
  expect(mockGetPostOriginPeople).toHaveBeenLastCalledWith('post-1', 'likes', 'p1');
  expect(rows(renderer)).toEqual(['ada', 'a@x.example', 'b@x.example']);
});

it('offers a retry, not an empty list, when nothing could be read', async () => {
  mockGetPostLikes.mockResolvedValue(local([], { origin: true }));
  mockGetPostOriginPeople.mockResolvedValue({ status: 'unavailable', people: [] });

  await open();

  expect(emptyState()).toMatchObject({
    error: {
      message: catalogText('post.engagement.originUnavailable'),
      onRetry: expect.any(Function),
    },
  });
});

describe('opening somebody Oxy has never seen', () => {
  beforeEach(() => {
    mockGetPostLikes.mockResolvedValue(local([], { origin: true }));
    mockGetPostOriginPeople.mockResolvedValue(
      ok([listed('new@three.example', { key: 'did:plc:new', resolve: 'did:plc:new' })]),
    );
  });

  it('resolves them then, once, and opens their profile', async () => {
    mockResolve.mockResolvedValue({ handle: 'new@bsky.social', oxyUserId: '9' });
    await open();

    await act(async () => {
      mockRows.get('did:plc:new')?.onPress();
      mockRows.get('did:plc:new')?.onPress();
    });
    await flush();

    expect(mockResolve).toHaveBeenCalledTimes(1);
    expect(mockResolve).toHaveBeenCalledWith('did:plc:new');
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onNavigate).toHaveBeenCalledWith('/@new@bsky.social');
  });

  it.each([
    ['nobody answers to them', () => mockResolve.mockResolvedValue(null)],
    ['the lookup fails', () => mockResolve.mockRejectedValue(new Error('offline'))],
  ])('keeps the list open and says so when %s', async (_, arrange) => {
    arrange();
    await open();

    await act(async () => mockRows.get('did:plc:new')?.onPress());
    await flush();

    expect(onClose).not.toHaveBeenCalled();
    expect(mockToast).toHaveBeenCalledWith(catalogText('post.engagement.openFailed'), {
      type: 'error',
    });
  });

  const account = { externalId: 'did:plc:new', handle: 'new@bsky.social', oxyUserId: '9' };
  const press = async () => {
    await act(async () => mockFollowButtons.at(-1)?.onFollowChange());
    await flush();
  };

  it('follows them as any account: the Oxy edge, then their network', async () => {
    mockResolve.mockResolvedValue(account);
    await open();
    expect(mockResolve).not.toHaveBeenCalled();

    await press();

    expect(mockResolve).toHaveBeenCalledWith('did:plc:new');
    expect(mockOxyFollow).toHaveBeenCalledWith('9');
    expect(mockSetFollowStatus).toHaveBeenCalledWith('9', true);
    expect(mockRankingChanged).toHaveBeenCalledWith('viewer');
    expect(mockFollow).toHaveBeenCalledWith('did:plc:new');
    expect(mockOxyFollow.mock.invocationCallOrder[0]).toBeLessThan(
      mockFollow.mock.invocationCallOrder[0],
    );
    expect(onClose).not.toHaveBeenCalled();

    // The row now carries the canonical button, whose unfollow reaches both.
    await act(async () => mockCanonical.get('9')?.(false));
    expect(mockUnfollow).toHaveBeenCalledWith('did:plc:new');
  });

  it.each([
    ['Oxy refuses', () => mockOxyFollow.mockRejectedValue(new Error('refused'))],
    ['nobody answers to them', () => mockResolve.mockResolvedValue(null)],
  ])('follows nothing on their network, and says so, when %s', async (_, arrange) => {
    mockResolve.mockResolvedValue(account);
    arrange();
    await open();

    await press();

    expect(mockFollow).not.toHaveBeenCalled();
    expect(mockCanonical.size).toBe(0);
    expect(mockToast).toHaveBeenCalledWith(catalogText('search.external.followFailed'), {
      type: 'error',
    });
  });

  it('follows nobody for an account the reader has since switched to', async () => {
    mockResolve.mockImplementation(async () => {
      mockAccount = 'another';
      return account;
    });
    await open();

    await press();

    expect(mockOxyFollow).not.toHaveBeenCalled();
    expect(mockFollow).not.toHaveBeenCalled();
  });
});

describe('a recycled row', () => {
  beforeEach(() => {
    mockGetPostLikes.mockResolvedValue(local([user('1', 'ada')], { origin: true }));
    mockGetPostOriginPeople.mockResolvedValue(
      ok([listed('first@x.example'), listed('second@x.example')]),
    );
  });

  it('is keyed by the person it draws, native or listed', async () => {
    await open();

    const keys = mockData.map((item) => mockRenderItem({ item }).key);

    expect(keys).toEqual(['1', listed('first@x.example').key, listed('second@x.example').key]);
  });

  it('never carries one person’s follow in flight to the next', async () => {
    mockResolve.mockReturnValue(new Promise(() => {}));
    await open();
    const [, first, second] = mockData;
    // One cell, handed another item, as a native list recycles it.
    const cell = (item: unknown) => <>{[mockRenderItem({ item })]}</>;
    let recycled!: TestRenderer.ReactTestRenderer;
    await act(async () => {
      recycled = TestRenderer.create(cell(first));
    });
    mounted.push(recycled);
    await act(async () => mockFollowButtons.at(-1)?.onFollowChange());
    expect(mockFollowButtons.at(-1)?.loading).toBe(true);

    await act(async () => recycled.update(cell(second)));

    expect(mockFollowButtons.at(-1)?.loading).toBe(false);
  });
});
