jest.mock('@oxy.so/bloom/agent-avatar', () => ({
  ...jest.requireActual('@oxy.so/bloom/agent-avatar'),
  parseAvatarCharacter: jest.requireActual(
    require('node:path').join(
      require.resolve('@oxy.so/bloom/package.json'),
      '../src/agent-avatar/character.ts',
    ),
  ).parseAvatarCharacter,
  avatarCharacterInColor: jest.requireActual(
    require('node:path').join(
      require.resolve('@oxy.so/bloom/package.json'),
      '../src/agent-avatar/character.ts',
    ),
  ).avatarCharacterInColor,
  useAvatarRendererCapabilities: () => ({ sharedLiveRendering: true }),
}));
import type React from 'react';
import { ScrollView, TouchableOpacity } from 'react-native';
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type {
  FeedInterstitialEventInput,
  FeedInterstitialKind,
  FeedInterstitialSlot,
  TrendEventInput,
} from '@mention/shared-types';
import type { User } from '@oxy.so/core';
import type { Trend } from '@/interfaces/Trend';
import type { ProfileData } from '@/lib/recommendations';
import type { MarketplaceFeed } from '@/services/customFeedsService';
import type { StarterPackSummary } from '@/services/starterPacksService';
import enMessages from '@/locales/en.json';

import FeedInterstitial from '../FeedInterstitial';
import { SimilarAccountsInterstitial } from '../SimilarAccountsInterstitial';
import { SuggestedFeedsInterstitial } from '../SuggestedFeedsInterstitial';
import { SuggestedStarterPacksInterstitial } from '../SuggestedStarterPacksInterstitial';
import { SuggestedUsersInterstitial } from '../SuggestedUsersInterstitial.bloom';
import { TrendingTopicsInterstitial } from '../TrendingTopicsInterstitial.bloom';
import { resetReaderState } from '@/stores/readerStateStore';
import { openAccountStore, signInAs, signOutForTests } from '@/test-support/accountScope';
import { toElement } from '@oxy.so/bloom-language/core';

/**
 * Render + telemetry tests for the four feed recommendation bands.
 *
 * The contract every band shares — and the one the pure-layout tests
 * (`interstitialLayout.test.ts`) can only prove half of — is that a band with
 * too little to say renders NOTHING: not an empty band, not a lone header, not
 * a stray border. These tests drive the real components through the real
 * `InterstitialShell` and assert on the rendered tree.
 *
 * The second contract is that the bands are MEASURED: every card reports what
 * the viewer did with it, to the card endpoint and never to the post-interaction
 * one. That is asserted at the `feedService` boundary, where the two routes are
 * two different methods.
 *
 * Mocks stop at the module boundary the band talks to: the data hooks/services
 * that fetch suggestions, the responsive hook that decides the layout, and the
 * SDK packages (`@oxy.so/services`, `@oxy.so/bloom`) that ship untranspiled TS
 * source. Everything from the interstitial down to the `SuggestedProfileCard` /
 * `FeedCard` / `StarterPackCard` cards — including the real telemetry module,
 * the dismiss buttons and the carousel — is the component under test.
 */

// ── Module boundaries ───────────────────────────────────────────────────────

type MessageNode =
  | string
  | number
  | boolean
  | null
  | MessageNode[]
  | { [key: string]: MessageNode };

const messages: { [key: string]: MessageNode } = enMessages;

/**
 * `t` resolves against the REAL `en.json`, so the tests assert the copy a user
 * actually sees ("Who to follow") and a band wired to a missing i18n key fails
 * here instead of shipping a raw key to production.
 */
function mockTranslate(key: string, vars?: Record<string, string>): string {
  const value = key
    .split('.')
    .reduce<MessageNode | undefined>(
      (node, part) =>
        typeof node === 'object' && node !== null && !Array.isArray(node) ? node[part] : undefined,
      messages,
    );
  if (typeof value !== 'string') return key;
  if (!vars) return value;
  return value.replace(/\{\{(\w+)\}\}/g, (_match, name: string) => vars[name] ?? '');
}

jest.mock('@oxy.so/bloom/chart-cards/sparkline', () => ({
  ...jest.requireActual('@oxy.so/bloom/chart-cards/sparkline'),
  Sparkline: () => null,
}));

jest.mock('@oxy.so/bloom/media-header', () => {
  const { TouchableOpacity: RNTouchable, Text: RNText } =
    jest.requireActual<typeof import('react-native')>('react-native');
  return {
    ...jest.requireActual('@oxy.so/bloom/media-header'),
    FollowButton: ({
      following,
      onFollowChange,
      label,
      followingLabel,
      disabled,
      loading = false,
    }: {
      following: boolean;
      onFollowChange: (following: boolean) => void;
      label: string;
      followingLabel: string;
      disabled?: boolean;
      loading?: boolean;
    }) => (
      <RNTouchable
        accessibilityRole="button"
        accessibilityState={{ selected: following, busy: loading }}
        disabled={disabled}
        onPress={() => onFollowChange(!following)}
      >
        <RNText>{following ? followingLabel : label}</RNText>
      </RNTouchable>
    ),
  };
});

jest.mock('@oxy.so/bloom/list', () => require('@/test-support/bloomPersonList'));
jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: mockTranslate }),
}));

jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  router: { push: jest.fn() },
  useRouter: () => ({ push: jest.fn() }),
}));

/** The similar-accounts band resolves its suggestions through the SDK client. */
const mockGetSimilarProfiles = jest.fn();
const mockGetUsersByIds = jest.fn();

/** The band asks for the viewer + private-API readiness; nothing else. */
const mockAuth = {
  user: { id: 'viewer-1' },
  canUsePrivateApi: true,
  isPrivateApiPending: false,
  oxyServices: {
    users: {
      similar: (...args: unknown[]) => mockGetSimilarProfiles(...args),
      getMany: (...args: unknown[]) => mockGetUsersByIds(...args),
    },
  },
};

interface FollowButtonProps {
  /** Multi-user mode (starter packs): "follow all these accounts". */
  userIds?: string[];
  /** Single-user mode (the profile row). */
  userId?: string;
  followAllLabel?: string;
  onBulkFollow?: (result: { followedCount: number; results: unknown[] }) => void;
  onFollowChange?: (isFollowing: boolean) => void;
}

/** The accessible name of the single-user follow control in the mocked SDK. */
const FOLLOW_LABEL = 'Follow';

jest.mock('@oxy.so/services/ui/client', () => {
  const { Text, TouchableOpacity } =
    jest.requireActual<typeof import('react-native')>('react-native');
  return {
    // The real `User` and `storeUsers`: the bands prime the account's actor
    // cache with the suggestions they fetch, and the avatar backfill
    // (`utils/userEnrichment`) skips ids `User` already holds. These tests
    // assert what a band RENDERS and REPORTS, not cache contents.
    ...require('@/test-support/oxyUsers').oxyUsers,
    useAuth: () => mockAuth,
    // Faithful to the two modes the real button has, including the one behavior
    // the starter-pack band depends on: in multi-user mode with nobody left to
    // follow it renders NOTHING, so a pack the viewer already followed through
    // shows no dead call-to-action. Both modes report through their callback —
    // the button owns the follow state, so that callback is the only way a band
    // can learn a suggestion was acted on.
    FollowButton: ({
      userIds,
      followAllLabel,
      onBulkFollow,
      onFollowChange,
    }: FollowButtonProps) => {
      if (userIds === undefined) {
        return (
          <TouchableOpacity
            accessibilityRole="button"
            accessibilityLabel={FOLLOW_LABEL}
            onPress={() => onFollowChange?.(true)}
          >
            <Text>{FOLLOW_LABEL}</Text>
          </TouchableOpacity>
        );
      }
      if (userIds.length === 0) return null;
      return (
        <TouchableOpacity
          accessibilityRole="button"
          accessibilityLabel={followAllLabel}
          onPress={() => onBulkFollow?.({ followedCount: userIds.length, results: [] })}
        >
          <Text>{followAllLabel}</Text>
        </TouchableOpacity>
      );
    },
  };
});

/**
 * The telemetry transport. The REAL `utils/feedTelemetry` runs on top of it, so
 * these two spies are exactly the two routes the app can reach: card events must
 * land on `sendInterstitialEvent` and NEVER on `sendFeedInteractions`, which
 * carries a `postUri` and feeds post ranking.
 */
const mockSendInterstitialEvent = jest.fn();
const mockSendFeedInteractions = jest.fn();
jest.mock('@/services/feedService', () => ({
  feedService: {
    sendInterstitialEvent: (...args: unknown[]) => mockSendInterstitialEvent(...args),
    sendFeedInteractions: (...args: unknown[]) => mockSendFeedInteractions(...args),
  },
}));

/** The subject of the similar-accounts band, read from the shared actor cache. */
let mockSubject: User | undefined;
jest.mock('@/hooks/useCachedUser', () => ({
  useUserById: () => mockSubject,
  useCachedUserSnapshot: () => undefined,
}));

/**
 * The app's singleton actor cache, which the bands prime with the profiles they
 * fetch. Swapped for a throwaway client: priming the REAL one arms its
 * 30-minute garbage-collection timer, which outlives the test run and holds
 * jest's worker open.
 */
jest.mock('@/lib/queryClient', () => {
  const { QueryClient } =
    jest.requireActual<typeof import('@tanstack/react-query')>('@tanstack/react-query');
  return { queryClient: new QueryClient({ defaultOptions: { queries: { gcTime: 0 } } }) };
});

/**
 * `@oxy.so/core` resolves to its ESM build under jest. Only one runtime export
 * reaches these components — the app-wide handle rule — so it is ported here
 * verbatim (username, qualified with the instance for a federated actor, null
 * when there is no username: the ghost-handle rule).
 */
interface HandleUser {
  username?: string | null;
  handle?: string | null;
  isFederated?: boolean;
  type?: string;
  instance?: string | null;
  federation?: { domain?: string | null };
}

jest.mock('@oxy.so/core', () => ({
  getNormalizedUserHandle: (user?: HandleUser | null): string | null => {
    const username = (user?.username ?? user?.handle ?? '').trim().replace(/^@/, '');
    if (username.length === 0) return null;
    const isFederated = user?.isFederated === true || user?.type === 'federated';
    const instance = (user?.instance ?? user?.federation?.domain ?? '').trim().replace(/^@/, '');
    if (isFederated && instance.length > 0 && !username.includes('@')) {
      return `${username}@${instance}`;
    }
    return username;
  },
}));
jest.mock('@/hooks/useReputationCheck', () => ({ useReputationCheck: () => ({}) }));

jest.mock('@oxy.so/bloom/avatar', () => {
  const { View } = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    ...jest.requireActual('@oxy.so/bloom/avatar'),
    Avatar: () => <View testID="avatar" />,
  };
});

jest.mock('@oxy.so/bloom/avatar-group', () => {
  const { View } = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    ...jest.requireActual('@oxy.so/bloom/avatar-group'),
    AvatarGroup: () => <View testID="avatar-group" />,
  };
});

jest.mock('@oxy.so/bloom/skeleton', () => {
  const { View } = jest.requireActual<typeof import('react-native')>('react-native');
  const Box = ({ children }: { children?: React.ReactNode }) => (
    <View testID="skeleton">{children}</View>
  );
  return {
    ...jest.requireActual('@oxy.so/bloom/skeleton'),
    Row: Box,
    Col: Box,
    Text: Box,
    Circle: Box,
    Pill: Box,
    Box,
  };
});

// Bloom's carousel, reduced to what the band hands it: the header row (title,
// link, arrows when asked for) over ONE horizontal scroller of slides.

jest.mock('@oxy.so/bloom/carousel', () => {
  const { ScrollView, View } = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    ...jest.requireActual('@oxy.so/bloom/carousel'),
    Carousel: ({
      children,
      header,
      showArrows = true,
      renderControls,
      previousLabel,
      nextLabel,
    }: {
      children?: React.ReactNode;
      header?: React.ReactNode;
      showArrows?: boolean;
      renderControls?: (controls: {
        previous: { accessibilityLabel?: string; disabled: boolean; onPress: () => void };
        next: { accessibilityLabel?: string; disabled: boolean; onPress: () => void };
      }) => React.ReactNode;
      previousLabel?: string;
      nextLabel?: string;
    }) => (
      <View>
        <View>
          {header}
          {showArrows
            ? renderControls?.({
                previous: { accessibilityLabel: previousLabel, disabled: true, onPress: jest.fn() },
                next: { accessibilityLabel: nextLabel, disabled: false, onPress: jest.fn() },
              })
            : null}
        </View>
        <ScrollView horizontal>{children}</ScrollView>
      </View>
    ),
    CarouselItem: ({ children, width }: { children?: React.ReactNode; width?: number }) => (
      <View testID="carousel-item" style={{ width }}>
        {children}
      </View>
    ),
  };
});

jest.mock('@oxy.so/bloom/pressable-scale', () => {
  const { TouchableOpacity } = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    ...jest.requireActual('@oxy.so/bloom/pressable-scale'),
    PressableScale: TouchableOpacity,
  };
});

// StarterPackCard's surface and pack-mark disc.
jest.mock('@oxy.so/bloom/card', () => {
  const { View } = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    ...jest.requireActual('@oxy.so/bloom/card'),
    Card: ({ children }: { children?: React.ReactNode }) => <View>{children}</View>,
  };
});

jest.mock('@oxy.so/bloom/icon-circle', () => ({
  ...jest.requireActual('@oxy.so/bloom/icon-circle'),
  IconCircle: () => null,
}));

jest.mock('@oxy.so/bloom/theme', () => ({
  ...jest.requireActual('@oxy.so/bloom/theme'),
  ...require('@/test-support/bloomTokenStyles'),
  useTheme: () => ({ colors: { primary: '#0000ff' } }),
}));

jest.mock('@oxy.so/bloom/loading', () => {
  const { View } = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    ...jest.requireActual('@oxy.so/bloom/loading'),
    SpinnerIcon: () => <View testID="spinner" />,
  };
});

jest.mock('@oxy.so/bloom/typography', () => {
  const { Text } = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    ...jest.requireActual('@oxy.so/bloom/typography'),
    Text,
  };
});

jest.mock('@oxy.so/bloom/toast', () => ({
  ...jest.requireActual('@oxy.so/bloom/toast'),
  toast: jest.fn(),
}));

jest.mock('@oxy.so/bloom/typography', () => {
  const { Text } = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    ...jest.requireActual('@oxy.so/bloom/typography'),
    Text,
  };
});

jest.mock('@oxy.so/bloom/button', () => {
  const { TouchableOpacity } = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    ...jest.requireActual('@oxy.so/bloom/button'),
    Button: Object.assign(TouchableOpacity, {
      Group: ({ children }: { children?: React.ReactNode }) => {
        const React = require('react');
        return React.Children.map(children, (child: React.ReactElement) =>
          React.cloneElement(child, { testID: 'carousel-control' }),
        );
      },
    }),
  };
});

/** The breakpoint the band renders for. Flipped per test. */
let mockIsDesktop = true;
jest.mock('@/hooks/useOptimizedMediaQuery', () => ({
  useIsScreenNotMobile: () => mockIsDesktop,
}));

/** The users band reads the shared single-page recommendations cache. */
let mockRecommendations: ProfileData[] = [];
let mockRecommendationsLoading = false;
jest.mock('@/hooks/useRecommendations', () => ({
  useRecommendations: () => ({
    recommendations: mockRecommendations,
    isLoading: mockRecommendationsLoading,
    isFetching: false,
    isError: false,
    error: null,
    refetch: jest.fn(),
  }),
}));

const mockGetMarketplace = jest.fn();
const mockLikeFeed = jest.fn();
jest.mock('@/services/customFeedsService', () => ({
  customFeedsService: {
    getMarketplace: (...args: unknown[]) => mockGetMarketplace(...args),
    likeFeed: (...args: unknown[]) => mockLikeFeed(...args),
  },
}));

const mockListStarterPacks = jest.fn();
const mockUseStarterPack = jest.fn();
jest.mock('@/services/starterPacksService', () => ({
  starterPacksService: {
    list: (...args: unknown[]) => mockListStarterPacks(...args),
    use: (...args: unknown[]) => mockUseStarterPack(...args),
  },
}));

/**
 * The trends band's SECOND transport. Trend events go to `POST /trending/events`
 * and card events to `POST /feed/mtn/interstitial-events` — two endpoints with
 * two different denominators — so a trend pressed inside the card must reach
 * BOTH spies, and neither may reach `sendFeedInteractions`.
 */
const mockSendTrendEvent = jest.fn();
jest.mock('@/services/trendingService', () => ({
  trendingService: {
    sendTrendEvent: (...args: unknown[]) => mockSendTrendEvent(...args),
  },
}));

/** The ⋯ menu on a trend row: a boundary of its own (a global bottom sheet). */
jest.mock('@/hooks/useTrendItemMenu', () => ({
  useTrendItemMenu: () => jest.fn(),
}));

/**
 * The global trends store the band reads instead of fetching. Only the slice the
 * band touches is modelled; `startPolling` returns a lease id the band gives
 * back on unmount.
 */
interface TrendsStoreSlice {
  trends: Trend[];
  hiddenTrendIds: string[];
  isLoading: boolean;
  hasFetched: boolean;
  startPolling: () => number;
  stopPolling: (subscriptionId: number) => void;
}

let mockTrends: Trend[] = [];
let mockHiddenTrendIds: string[] = [];
let mockTrendsLoading = false;
let mockTrendsFetched = true;
const mockStartPolling = jest.fn(() => 1);
const mockStopPolling = jest.fn();
jest.mock('@/stores/trendsStore', () => ({
  useTrendsStore: (select: (state: TrendsStoreSlice) => unknown) =>
    select({
      trends: mockTrends,
      hiddenTrendIds: mockHiddenTrendIds,
      isLoading: mockTrendsLoading,
      hasFetched: mockTrendsFetched,
      startPolling: mockStartPolling,
      stopPolling: mockStopPolling,
    }),
}));

// ── Fixtures ────────────────────────────────────────────────────────────────

/** The slot the bands under test were planned for, and the feed they sit in. */
const SLOT_KEY = 'slot-1';
const FEED_DESCRIPTOR = 'for_you';

/** What the dispatcher hands a band about the slot it occupies. */
const inFeed = { slotKey: SLOT_KEY, feedDescriptor: FEED_DESCRIPTOR };

/** The profile a similar-accounts band is ABOUT. */
const SUBJECT_ID = 'subject-1';

/** `count` suggested accounts: Person 1, Person 2, … (`u1`, `u2`, …). */
function users(count: number): ProfileData[] {
  return Array.from({ length: count }, (_, index) => ({
    id: `u${index + 1}`,
    username: `person${index + 1}`,
    name: { displayName: `Person ${index + 1}` },
  }));
}

/** `count` marketplace feeds: Feed 1, Feed 2, … (`f1`, `f2`, …). */
function feeds(count: number): MarketplaceFeed[] {
  return Array.from({ length: count }, (_, index) => ({
    id: `f${index + 1}`,
    ownerOxyUserId: 'owner-1',
    title: `Feed ${index + 1}`,
    description: `About feed ${index + 1}`,
    isPublic: true,
    memberOxyUserIds: [],
    memberCount: 10,
    topicCount: 2,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  }));
}

/** `count` accounts similar to the subject: Similar 1, … (`s1`, `s2`, …). */
function similarAccounts(count: number): User[] {
  return Array.from({ length: count }, (_, index) => ({
    id: `s${index + 1}`,
    publicKey: `key-${index + 1}`,
    username: `similar${index + 1}`,
    name: { displayName: `Similar ${index + 1}` },
    avatar: `avatar-${index + 1}`,
  }));
}

/** The batch token `GET /trending` hands the client, echoed back on every press. */
const TREND_REC_ID = 'm3rkq9x2';

/**
 * `count` trends labelled "Topic 1", "Topic 2", … over terms `topic1`, `topic2`
 * (`t1`, `t2`, …). The label and the term differ on purpose: a row paints the
 * label, so a test asserting the term would pass on a row that renders neither.
 *
 * `rank` deliberately starts at 11 — it is the rank across the WHOLE unfiltered
 * batch, which is exactly what a row must NOT paint, so a row that leaked it
 * would show "11" where the tests expect "1". `volume` is 0 so the label stays a
 * bare "Trending" and no formatted count can collide with an ordinal.
 */
function trendItems(count: number): Trend[] {
  return Array.from({ length: count }, (_, index) => ({
    id: `t${index + 1}`,
    type: 'hashtag' as const,
    text: `topic${index + 1}`,
    displayName: `Topic ${index + 1}`,
    hashtag: `#topic${index + 1}`,
    description: '',
    score: 100 - index,
    volume: 0,
    momentum: 0.5,
    rank: 11 + index,
    created_at: '2026-01-01T00:00:00.000Z',
    direction: 'up' as const,
    recId: TREND_REC_ID,
  }));
}

/** `count` starter packs: Pack 1, Pack 2, … (`p1`, `p2`, …). */
function packs(count: number): StarterPackSummary[] {
  return Array.from({ length: count }, (_, index) => ({
    id: `p${index + 1}`,
    name: `Pack ${index + 1}`,
    description: `About pack ${index + 1}`,
    memberOxyUserIds: ['m1', 'm2'],
    memberCount: 2,
    useCount: 5,
    memberAvatars: [],
  }));
}

// ── Rendering ───────────────────────────────────────────────────────────────

const renderers: TestRenderer.ReactTestRenderer[] = [];
const clients: QueryClient[] = [];

/**
 * Let React Query settle: it starts a query/mutation a tick after the render or
 * the press that triggers it, so an assertion made straight afterwards would
 * only ever see the state the band opened in.
 */
async function flush(): Promise<void> {
  await act(async () => {
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 0);
    });
  });
}

/** Render a band and let the fetch it kicks off settle. */
async function renderBand(element: React.ReactElement): Promise<TestRenderer.ReactTestRenderer> {
  // `gcTime: 0` on BOTH caches: a mutation's default 5-minute garbage-collection
  // timer would outlive the test and keep jest's event loop open.
  const client = new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: 0 },
      mutations: { retry: false, gcTime: 0 },
    },
  });
  clients.push(client);

  let renderer: TestRenderer.ReactTestRenderer | null = null;
  await act(async () => {
    renderer = TestRenderer.create(
      <QueryClientProvider client={client}>{element}</QueryClientProvider>,
    );
  });
  await flush();

  if (renderer === null) throw new Error('renderer was not created');
  const created: TestRenderer.ReactTestRenderer = renderer;
  renderers.push(created);
  return created;
}

/** Every string the band actually puts on screen. */
function renderedText(renderer: TestRenderer.ReactTestRenderer): string[] {
  const texts: string[] = [];
  const walk = (node: TestRenderer.ReactTestRendererJSON | string): void => {
    if (typeof node === 'string') {
      texts.push(node);
      return;
    }
    node.children?.forEach(walk);
  };

  const tree = renderer.toJSON();
  if (tree === null) return texts;
  (Array.isArray(tree) ? tree : [tree]).forEach(walk);
  return texts;
}

/**
 * Every pressable control in the band. Keying off the component type gives
 * exactly ONE instance per rendered control (matching on props alone also
 * catches the host view each one renders).
 */
function pressables(renderer: TestRenderer.ReactTestRenderer): ReactTestInstance[] {
  // `PressableScale` is a `TouchableOpacity` here (the mock above). A `.bloom` view's pressable
  // chain (`.onPress { … }`) draws React Native's `Pressable` (inside Reanimated's wrapper when
  // it scales on press): it counts once, as its outermost press handler.
  const isBloomPress = (node: ReactTestInstance) =>
    node.type !== TouchableOpacity &&
    typeof node.type !== 'string' &&
    typeof node.props.onPress === 'function' &&
    /Pressable/.test(
      (node.type as { displayName?: string; name?: string }).displayName ??
        (node.type as { name?: string }).name ??
        '',
    );
  const insideBloomPress = (node: ReactTestInstance) => {
    for (let at = node.parent; at; at = at.parent) if (isBloomPress(at)) return true;
    return false;
  };
  return renderer.root.findAll(
    (node) => node.type === TouchableOpacity || (isBloomPress(node) && !insideBloomPress(node)),
  );
}

/** The dismiss control for one suggestion, found by its accessible name. */
function dismissButton(renderer: TestRenderer.ReactTestRenderer, name: string): ReactTestInstance {
  const label = mockTranslate('feed.interstitial.users.dismiss', { name });
  const matches = pressables(renderer).filter((node) => node.props.accessibilityLabel === label);
  if (matches.length !== 1) {
    throw new Error(`expected exactly one "${label}" control, found ${matches.length}`);
  }
  return matches[0];
}

/** Every dismiss control in the band (one per suggestion). */
function dismissButtonCount(renderer: TestRenderer.ReactTestRenderer): number {
  return pressables(renderer).filter(
    (node) =>
      typeof node.props.accessibilityLabel === 'string' &&
      node.props.accessibilityLabel.startsWith('Dismiss '),
  ).length;
}

/** The carousel's scroller is the ONLY horizontal scroller a band renders. */
function horizontalScrollers(renderer: TestRenderer.ReactTestRenderer): ReactTestInstance[] {
  return renderer.root.findAllByType(ScrollView).filter((node) => node.props.horizontal === true);
}

/** The carousel's slides, in render order — the suggestions, then the "See more" card. */
function carouselItems(renderer: TestRenderer.ReactTestRenderer): ReactTestInstance[] {
  return renderer.root.findAll(
    (node) => typeof node.type === 'string' && node.props.testID === 'carousel-item',
  );
}

/** The width of every suggestion's slide (the trailing "See more" card excluded). */
function suggestionSlideWidths(renderer: TestRenderer.ReactTestRenderer): number[] {
  return carouselItems(renderer)
    .slice(0, -1)
    .map((node) => (node.props.style as { width: number }).width);
}

/** The carousel's previous/next arrows, which only a wide screen gets. */
function carouselArrows(renderer: TestRenderer.ReactTestRenderer): ReactTestInstance[] {
  const labels = [
    mockTranslate('feed.interstitial.previous'),
    mockTranslate('feed.interstitial.next'),
  ];
  return pressables(renderer).filter((node) => labels.includes(node.props.accessibilityLabel));
}

/**
 * The desktop header's "See more" link. Matched by name and its grouped-control slot: a
 * person tile is a `link` too (it opens the profile), and must not count.
 */
function seeMoreHeaderButtons(renderer: TestRenderer.ReactTestRenderer): ReactTestInstance[] {
  const label = mockTranslate('feed.interstitial.seeMore');
  return renderer.root.findAll(
    (node) =>
      typeof node.type === 'string' &&
      node.props.testID === 'carousel-control' &&
      node.props.accessibilityLabel === label,
  );
}

/**
 * The trailing "See more" card — the last slide, on every screen size. A
 * standalone button outside the header group.
 */
function seeMoreCards(renderer: TestRenderer.ReactTestRenderer): ReactTestInstance[] {
  const label = mockTranslate('feed.interstitial.seeMore');
  return pressables(renderer).filter(
    (node) =>
      node.props.testID !== 'carousel-control' &&
      node.props.accessibilityRole === 'button' &&
      node.props.accessibilityLabel === label,
  );
}

/**
 * Every pressable "See more" control — on desktop the header button AND the
 * trailing card, on mobile the card alone. (`seeMoreHeaderButtons` matches the rendered
 * host node, which carries the accessible role but not the press handler.)
 */
function seeMoreButtons(renderer: TestRenderer.ReactTestRenderer): ReactTestInstance[] {
  const label = mockTranslate('feed.interstitial.seeMore');
  return pressables(renderer).filter((node) => node.props.accessibilityLabel === label);
}

/** `FeedSubscribeButton` is the only control in a band reporting selected + busy. */
function isSubscribeState(value: unknown): boolean {
  return (
    typeof value === 'object' &&
    value !== null &&
    'selected' in value &&
    'busy' in value &&
    typeof value.selected === 'boolean' &&
    typeof value.busy === 'boolean'
  );
}

/** The Subscribe pills, in render order (one per suggested feed). */
function subscribeButtons(renderer: TestRenderer.ReactTestRenderer): ReactTestInstance[] {
  return pressables(renderer).filter((node) => isSubscribeState(node.props.accessibilityState));
}

/** The "Follow all" buttons, in render order (one per starter pack). */
function followAllButtons(renderer: TestRenderer.ReactTestRenderer): ReactTestInstance[] {
  const label = mockTranslate('feed.interstitial.starterPacks.followAll');
  return pressables(renderer).filter((node) => node.props.accessibilityLabel === label);
}

/** The per-account follow buttons, in render order (one per profile row). */
function followButtons(renderer: TestRenderer.ReactTestRenderer): ReactTestInstance[] {
  return pressables(renderer).filter((node) => node.props.accessibilityLabel === FOLLOW_LABEL);
}

/**
 * The pressable region of a person tile — the account itself, as opposed to the
 * follow/dismiss controls beside it. It is the only control in a band whose
 * accessible role is a link and which carries no accessible name of its own
 * (the grouped "See more" button is named).
 */
function profileRowPressables(renderer: TestRenderer.ReactTestRenderer): ReactTestInstance[] {
  return pressables(renderer).filter(
    (node) =>
      node.props.accessibilityRole === 'link' && node.props.accessibilityLabel === undefined,
  );
}

function press(node: ReactTestInstance): void {
  const onPress: unknown = node.props.onPress;
  if (typeof onPress !== 'function') throw new Error('node has no onPress');
  act(() => {
    onPress();
  });
}

/** Every card event the bands reported, in order. */
function reportedEvents(): FeedInterstitialEventInput[] {
  return mockSendInterstitialEvent.mock.calls.map(([input]) => input as FeedInterstitialEventInput);
}

/**
 * The reader's actions only. An impression fires on a real timer after mount,
 * so a test about what a press reports must not depend on whether that timer
 * has run yet.
 */
function interactionEvents(): FeedInterstitialEventInput[] {
  return reportedEvents().filter((event) => event.event !== 'impression');
}

/** Every TREND event reported, in order — the other endpoint entirely. */
function reportedTrendEvents(): TrendEventInput[] {
  return mockSendTrendEvent.mock.calls.map(([input]) => input as TrendEventInput);
}

const TITLES: Record<FeedInterstitialKind, string> = {
  suggestedUsers: 'Who to follow',
  suggestedFeeds: 'Suggested feeds',
  suggestedStarterPacks: 'Starter packs for you',
  similarAccounts: 'Similar accounts',
  trendingTopics: 'Trending now',
};

beforeEach(() => {
  // The bands' viewer is the signed-in account, with an empty actor cache.
  openAccountStore();
  signInAs(mockAuth.user.id);
  // Dismissals belong to the session, not the band; every case starts a new one.
  resetReaderState();
  mockIsDesktop = true;
  mockRecommendations = [];
  mockRecommendationsLoading = false;
  mockGetMarketplace.mockReset().mockResolvedValue({ items: [], total: 0 });
  mockLikeFeed.mockReset().mockResolvedValue({ liked: true });
  mockListStarterPacks.mockReset().mockResolvedValue({ items: [], total: 0 });
  mockUseStarterPack.mockReset().mockResolvedValue({ ok: true });
  mockGetSimilarProfiles.mockReset().mockResolvedValue([]);
  mockGetUsersByIds.mockReset().mockResolvedValue([]);
  mockSendInterstitialEvent.mockReset().mockResolvedValue(undefined);
  mockSendFeedInteractions.mockReset().mockResolvedValue(undefined);
  mockSendTrendEvent.mockReset().mockResolvedValue(undefined);
  mockSubject = undefined;
  mockTrends = [];
  mockHiddenTrendIds = [];
  mockTrendsLoading = false;
  mockTrendsFetched = true;
});

afterEach(() => {
  act(() => {
    renderers.forEach((renderer) => renderer.unmount());
  });
  renderers.length = 0;
  clients.forEach((client) => client.clear());
  clients.length = 0;
  signOutForTests();
});

// ── Who to follow ───────────────────────────────────────────────────────────

describe('SuggestedUsersInterstitial', () => {
  it('renders NOTHING — no header, no border — when there are no recommendations', async () => {
    mockRecommendations = [];

    const renderer = await renderBand(
      toElement(SuggestedUsersInterstitial({ ...inFeed, ordinal: 0 })),
    );

    expect(renderer.toJSON()).toBeNull();
  });

  it('renders nothing below the minimum of 4', async () => {
    mockRecommendations = users(3);

    const renderer = await renderBand(
      toElement(SuggestedUsersInterstitial({ ...inFeed, ordinal: 0 })),
    );

    expect(renderer.toJSON()).toBeNull();
  });

  it('holds the same minimum of 4 on every screen size', async () => {
    // One carousel everywhere, so one floor: 3 are too few on desktop as well as
    // on a phone, and 4 suffice on both.
    mockRecommendations = users(3);
    mockIsDesktop = false;
    expect(
      (await renderBand(toElement(SuggestedUsersInterstitial({ ...inFeed, ordinal: 0 })))).toJSON(),
    ).toBeNull();
    mockIsDesktop = true;
    expect(
      (await renderBand(toElement(SuggestedUsersInterstitial({ ...inFeed, ordinal: 0 })))).toJSON(),
    ).toBeNull();

    mockRecommendations = users(4);
    mockIsDesktop = false;
    const mobile = await renderBand(
      toElement(SuggestedUsersInterstitial({ ...inFeed, ordinal: 0 })),
    );
    expect(renderedText(mobile)).toContain(TITLES.suggestedUsers);
    mockIsDesktop = true;
    const desktop = await renderBand(
      toElement(SuggestedUsersInterstitial({ ...inFeed, ordinal: 0 })),
    );
    expect(renderedText(desktop)).toContain(TITLES.suggestedUsers);
  });

  it('holds the band open on placeholders while the recommendations are still loading', async () => {
    mockRecommendations = [];
    mockRecommendationsLoading = true;

    const renderer = await renderBand(
      toElement(SuggestedUsersInterstitial({ ...inFeed, ordinal: 0 })),
    );

    // The header stands on skeletons — the suggestions almost always arrive, and
    // popping the band in afterwards would shift the feed under the reader.
    expect(renderedText(renderer)).toContain(TITLES.suggestedUsers);
    expect(
      renderer.root.findAll((node) => node.props.testID === 'skeleton').length,
    ).toBeGreaterThan(0);
    expect(dismissButtonCount(renderer)).toBe(0);
  });

  it('renders the header and every suggested account once it has enough', async () => {
    mockRecommendations = users(4);

    const renderer = await renderBand(
      toElement(SuggestedUsersInterstitial({ ...inFeed, ordinal: 0 })),
    );
    const text = renderedText(renderer);

    expect(text).toContain(TITLES.suggestedUsers);
    expect(text).toContain('Person 1');
    expect(text).toContain('Person 2');
    expect(text).toContain('Person 3');
    expect(text).toContain('Person 4');
    expect(dismissButtonCount(renderer)).toBe(4);
  });

  it('caps the band at maxItems and offsets the next band past them', async () => {
    mockRecommendations = users(20);

    const first = await renderBand(
      toElement(SuggestedUsersInterstitial({ ...inFeed, ordinal: 0 })),
    );
    // A band shows 8; the 9th account belongs to the next band.
    expect(dismissButtonCount(first)).toBe(8);
    expect(renderedText(first)).toContain('Person 8');
    expect(renderedText(first)).not.toContain('Person 9');

    const second = await renderBand(
      toElement(SuggestedUsersInterstitial({ ...inFeed, ordinal: 1 })),
    );
    expect(renderedText(second)).toContain('Person 9');
    expect(renderedText(second)).not.toContain('Person 8');
  });

  it('renders a carousel on desktop — arrows, a grouped "See more" button and a trailing card', async () => {
    mockIsDesktop = true;
    mockRecommendations = users(5);

    const renderer = await renderBand(
      toElement(SuggestedUsersInterstitial({ ...inFeed, ordinal: 0 })),
    );

    expect(horizontalScrollers(renderer)).toHaveLength(1);
    // A mouse cannot swipe, so a wide screen gets the arrows.
    expect(carouselArrows(renderer).map((node) => node.props.accessibilityLabel)).toEqual([
      mockTranslate('feed.interstitial.previous'),
      mockTranslate('feed.interstitial.next'),
    ]);
    expect(seeMoreHeaderButtons(renderer)).toHaveLength(1);
    expect(seeMoreCards(renderer)).toHaveLength(1);
    // Every suggestion is a fixed-width person tile.
    expect(suggestionSlideWidths(renderer)).toEqual(Array(5).fill(172));
  });

  it('renders a carousel on mobile — no arrows, no header button, a trailing "See more" card', async () => {
    mockIsDesktop = false;
    mockRecommendations = users(5);

    const renderer = await renderBand(
      toElement(SuggestedUsersInterstitial({ ...inFeed, ordinal: 0 })),
    );

    expect(horizontalScrollers(renderer)).toHaveLength(1);
    expect(carouselArrows(renderer)).toHaveLength(0);
    expect(seeMoreHeaderButtons(renderer)).toHaveLength(0);
    expect(seeMoreCards(renderer)).toHaveLength(1);
    expect(suggestionSlideWidths(renderer)).toEqual(Array(5).fill(172));
  });

  it('removes a dismissed account from the band', async () => {
    mockRecommendations = users(5);

    const renderer = await renderBand(
      toElement(SuggestedUsersInterstitial({ ...inFeed, ordinal: 0 })),
    );
    expect(renderedText(renderer)).toContain('Person 2');

    press(dismissButton(renderer, 'Person 2'));

    const text = renderedText(renderer);
    expect(text).not.toContain('Person 2');
    expect(text).toContain('Person 1');
    expect(text).toContain('Person 3');
    expect(text).toContain('Person 5');
    expect(dismissButtonCount(renderer)).toBe(4);
  });

  it('backfills a dismissal from further down the pool instead of shrinking the band', async () => {
    mockRecommendations = users(12);

    const renderer = await renderBand(
      toElement(SuggestedUsersInterstitial({ ...inFeed, ordinal: 0 })),
    );
    expect(renderedText(renderer)).not.toContain('Person 9');

    press(dismissButton(renderer, 'Person 2'));

    const text = renderedText(renderer);
    expect(text).not.toContain('Person 2');
    // The band stays full: the 9th account slides up into the freed slot.
    expect(text).toContain('Person 9');
    expect(dismissButtonCount(renderer)).toBe(8);
  });

  it('disappears entirely once dismissals drain it below the minimum', async () => {
    mockRecommendations = users(5);

    const renderer = await renderBand(
      toElement(SuggestedUsersInterstitial({ ...inFeed, ordinal: 0 })),
    );

    press(dismissButton(renderer, 'Person 1'));
    // 4 left — still at the minimum, so the band stands.
    expect(dismissButtonCount(renderer)).toBe(4);
    expect(renderedText(renderer)).toContain(TITLES.suggestedUsers);

    press(dismissButton(renderer, 'Person 2'));

    // 3 left: below the minimum. Not an empty band, not a lone header — nothing.
    expect(renderer.toJSON()).toBeNull();
  });

  it('dismisses from the mobile carousel too, and closes the band below the minimum', async () => {
    mockIsDesktop = false;
    mockRecommendations = users(4);

    const renderer = await renderBand(
      toElement(SuggestedUsersInterstitial({ ...inFeed, ordinal: 0 })),
    );
    expect(horizontalScrollers(renderer)).toHaveLength(1);
    expect(dismissButtonCount(renderer)).toBe(4);

    press(dismissButton(renderer, 'Person 3'));

    // 3 left — below the minimum of 4 the carousel needs to be worth a swipe.
    expect(renderer.toJSON()).toBeNull();
  });

  it('names a nameless account by @handle, a handle-less one "Unknown user" — and never links the latter', async () => {
    const pool = users(4);
    // Degraded payloads the type does not admit but the wire can deliver.
    pool[0] = { ...pool[0], name: undefined } as unknown as ProfileData;
    pool[1] = { ...pool[1], name: undefined, username: undefined } as unknown as ProfileData;
    mockRecommendations = pool;

    const renderer = await renderBand(
      toElement(SuggestedUsersInterstitial({ ...inFeed, ordinal: 0 })),
    );

    // The X carries the same degraded label the tile shows, never the raw id.
    expect(dismissButton(renderer, '@person1')).toBeDefined();
    expect(dismissButton(renderer, 'Unknown user')).toBeDefined();
    // Four tiles, three links: an account with no handle has nowhere to go.
    expect(profileRowPressables(renderer)).toHaveLength(3);
  });
});

// ── Suggested feeds ─────────────────────────────────────────────────────────

describe('SuggestedFeedsInterstitial', () => {
  it('renders nothing when the marketplace comes back empty', async () => {
    mockGetMarketplace.mockResolvedValue({ items: [], total: 0 });

    const renderer = await renderBand(<SuggestedFeedsInterstitial {...inFeed} ordinal={0} />);

    expect(renderer.toJSON()).toBeNull();
  });

  it('renders nothing below the minimum', async () => {
    mockGetMarketplace.mockResolvedValue({ items: feeds(2), total: 2 });

    const renderer = await renderBand(<SuggestedFeedsInterstitial {...inFeed} ordinal={0} />);

    expect(renderer.toJSON()).toBeNull();
  });

  it('renders the header and every suggested feed once it has enough', async () => {
    mockGetMarketplace.mockResolvedValue({ items: feeds(4), total: 4 });

    const renderer = await renderBand(<SuggestedFeedsInterstitial {...inFeed} ordinal={0} />);
    const text = renderedText(renderer);

    expect(text).toContain(TITLES.suggestedFeeds);
    expect(text).toContain('Feed 1');
    expect(text).toContain('Feed 2');
    expect(text).toContain('Feed 3');
    expect(text).toContain('Feed 4');
    expect(dismissButtonCount(renderer)).toBe(4);
  });

  it('asks the marketplace to exclude what the viewer already subscribes to', async () => {
    mockGetMarketplace.mockResolvedValue({ items: feeds(4), total: 4 });

    await renderBand(<SuggestedFeedsInterstitial {...inFeed} ordinal={0} />);

    expect(mockGetMarketplace).toHaveBeenCalledWith(
      expect.objectContaining({ excludeSubscribed: true }),
    );
  });

  it('renders a carousel on every screen size — arrows and a header button only on desktop', async () => {
    mockGetMarketplace.mockResolvedValue({ items: feeds(6), total: 6 });

    mockIsDesktop = true;
    const desktop = await renderBand(<SuggestedFeedsInterstitial {...inFeed} ordinal={0} />);
    expect(horizontalScrollers(desktop)).toHaveLength(1);
    expect(carouselArrows(desktop)).toHaveLength(2);
    expect(seeMoreHeaderButtons(desktop)).toHaveLength(1);
    expect(seeMoreCards(desktop)).toHaveLength(1);
    expect(suggestionSlideWidths(desktop)).toEqual(Array(6).fill(280));

    mockIsDesktop = false;
    const mobile = await renderBand(<SuggestedFeedsInterstitial {...inFeed} ordinal={0} />);
    expect(horizontalScrollers(mobile)).toHaveLength(1);
    expect(carouselArrows(mobile)).toHaveLength(0);
    expect(seeMoreHeaderButtons(mobile)).toHaveLength(0);
    expect(seeMoreCards(mobile)).toHaveLength(1);
    expect(suggestionSlideWidths(mobile)).toEqual(Array(6).fill(280));
  });

  it('removes a dismissed feed, and closes the band once too few are left', async () => {
    mockGetMarketplace.mockResolvedValue({ items: feeds(7), total: 7 });

    const renderer = await renderBand(<SuggestedFeedsInterstitial {...inFeed} ordinal={0} />);
    // The band shows 6 of the 7 available feeds.
    expect(dismissButtonCount(renderer)).toBe(6);
    expect(renderedText(renderer)).not.toContain('Feed 7');

    press(dismissButton(renderer, 'Feed 1'));

    // The 7th feed backfills the dismissed one — the band is still full.
    const text = renderedText(renderer);
    expect(text).not.toContain('Feed 1');
    expect(text).toContain('Feed 7');
    expect(dismissButtonCount(renderer)).toBe(6);

    press(dismissButton(renderer, 'Feed 2'));
    press(dismissButton(renderer, 'Feed 3'));
    // Nothing left to backfill with, but 4 feeds is still the minimum.
    expect(dismissButtonCount(renderer)).toBe(4);

    press(dismissButton(renderer, 'Feed 4'));

    // 3 feeds, below the minimum of 4. The band disappears rather than shrink to
    // a stub.
    expect(renderer.toJSON()).toBeNull();
  });

  it('subscribes to the feed the viewer pressed — and only that one', async () => {
    mockGetMarketplace.mockResolvedValue({ items: feeds(4), total: 4 });

    const renderer = await renderBand(<SuggestedFeedsInterstitial {...inFeed} ordinal={0} />);
    const buttons = subscribeButtons(renderer);
    expect(buttons).toHaveLength(4);
    expect(renderedText(renderer).filter((text) => text === 'Subscribe')).toHaveLength(4);

    // The SECOND card: a per-item callback that captured the wrong id would
    // subscribe to Feed 1 or Feed 3 here.
    press(buttons[1]);
    await flush();

    expect(mockLikeFeed).toHaveBeenCalledTimes(1);
    expect(mockLikeFeed).toHaveBeenCalledWith('f2');

    const text = renderedText(renderer);
    expect(text.filter((entry) => entry === 'Subscribed')).toHaveLength(1);
    expect(text.filter((entry) => entry === 'Subscribe')).toHaveLength(3);
    // Subscribing is not dismissing: the feed stays in the band.
    expect(text).toContain('Feed 2');
  });

  it('renders nothing for a settled anonymous viewer (the server never plans a band for one)', async () => {
    mockGetMarketplace.mockResolvedValue({ items: feeds(6), total: 6 });
    const previous = { ...mockAuth };
    mockAuth.canUsePrivateApi = false;
    mockAuth.isPrivateApiPending = false;

    try {
      const renderer = await renderBand(<SuggestedFeedsInterstitial {...inFeed} ordinal={0} />);

      expect(renderer.toJSON()).toBeNull();
      expect(mockGetMarketplace).not.toHaveBeenCalled();
    } finally {
      mockAuth.canUsePrivateApi = previous.canUsePrivateApi;
      mockAuth.isPrivateApiPending = previous.isPrivateApiPending;
    }
  });
});

// ── Starter packs ───────────────────────────────────────────────────────────

describe('SuggestedStarterPacksInterstitial', () => {
  it('renders nothing when there are no packs to suggest', async () => {
    mockListStarterPacks.mockResolvedValue({ items: [], total: 0 });

    const renderer = await renderBand(
      <SuggestedStarterPacksInterstitial {...inFeed} ordinal={0} />,
    );

    expect(renderer.toJSON()).toBeNull();
  });

  it('renders nothing below the minimum', async () => {
    mockListStarterPacks.mockResolvedValue({ items: packs(2), total: 2 });

    const renderer = await renderBand(
      <SuggestedStarterPacksInterstitial {...inFeed} ordinal={0} />,
    );

    expect(renderer.toJSON()).toBeNull();
  });

  it('renders the header and every suggested pack once it has enough', async () => {
    mockListStarterPacks.mockResolvedValue({ items: packs(4), total: 4 });

    const renderer = await renderBand(
      <SuggestedStarterPacksInterstitial {...inFeed} ordinal={0} />,
    );
    const text = renderedText(renderer);

    expect(text).toContain(TITLES.suggestedStarterPacks);
    expect(text).toContain('Pack 1');
    expect(text).toContain('Pack 2');
    expect(text).toContain('Pack 3');
    expect(text).toContain('Pack 4');
    expect(dismissButtonCount(renderer)).toBe(4);
  });

  it('asks the API to exclude packs the viewer already used', async () => {
    mockListStarterPacks.mockResolvedValue({ items: packs(4), total: 4 });

    await renderBand(<SuggestedStarterPacksInterstitial {...inFeed} ordinal={0} />);

    expect(mockListStarterPacks).toHaveBeenCalledWith(
      expect.objectContaining({ excludeUsed: true }),
    );
  });

  it('records the pack as used when the viewer follows all of its members', async () => {
    mockListStarterPacks.mockResolvedValue({ items: packs(4), total: 4 });

    const renderer = await renderBand(
      <SuggestedStarterPacksInterstitial {...inFeed} ordinal={0} />,
    );
    const buttons = followAllButtons(renderer);
    expect(buttons).toHaveLength(4);

    // The SECOND pack — a callback closing over the wrong pack would record p1/p3.
    press(buttons[1]);
    await flush();

    expect(mockUseStarterPack).toHaveBeenCalledTimes(1);
    expect(mockUseStarterPack).toHaveBeenCalledWith('p2');
  });

  it('offers no "Follow all" for a pack with no members to follow', async () => {
    mockListStarterPacks.mockResolvedValue({
      items: packs(4).map((pack) => ({ ...pack, memberOxyUserIds: [], memberCount: 0 })),
      total: 4,
    });

    const renderer = await renderBand(
      <SuggestedStarterPacksInterstitial {...inFeed} ordinal={0} />,
    );

    // The packs still render — but with no dead call-to-action under them.
    expect(renderedText(renderer)).toContain('Pack 1');
    expect(followAllButtons(renderer)).toHaveLength(0);
  });

  it('renders a carousel on every screen size — arrows and a header button only on desktop', async () => {
    mockListStarterPacks.mockResolvedValue({ items: packs(6), total: 6 });

    mockIsDesktop = true;
    const desktop = await renderBand(<SuggestedStarterPacksInterstitial {...inFeed} ordinal={0} />);
    expect(horizontalScrollers(desktop)).toHaveLength(1);
    expect(carouselArrows(desktop)).toHaveLength(2);
    expect(seeMoreHeaderButtons(desktop)).toHaveLength(1);
    expect(seeMoreCards(desktop)).toHaveLength(1);
    expect(suggestionSlideWidths(desktop)).toEqual(Array(6).fill(280));

    mockIsDesktop = false;
    const mobile = await renderBand(<SuggestedStarterPacksInterstitial {...inFeed} ordinal={0} />);
    expect(horizontalScrollers(mobile)).toHaveLength(1);
    expect(carouselArrows(mobile)).toHaveLength(0);
    expect(seeMoreHeaderButtons(mobile)).toHaveLength(0);
    expect(seeMoreCards(mobile)).toHaveLength(1);
    expect(suggestionSlideWidths(mobile)).toEqual(Array(6).fill(280));
  });

  it('removes a dismissed pack, and closes the band once too few are left', async () => {
    mockListStarterPacks.mockResolvedValue({ items: packs(7), total: 7 });

    const renderer = await renderBand(
      <SuggestedStarterPacksInterstitial {...inFeed} ordinal={0} />,
    );
    // The band shows 6 of the 7 available packs.
    expect(dismissButtonCount(renderer)).toBe(6);
    expect(renderedText(renderer)).not.toContain('Pack 7');

    press(dismissButton(renderer, 'Pack 1'));

    // The 7th pack backfills the dismissed one — the band is still full.
    const text = renderedText(renderer);
    expect(text).not.toContain('Pack 1');
    expect(text).toContain('Pack 7');
    expect(dismissButtonCount(renderer)).toBe(6);

    press(dismissButton(renderer, 'Pack 2'));
    press(dismissButton(renderer, 'Pack 3'));
    // Nothing left to backfill with, but 4 packs is still the minimum.
    expect(dismissButtonCount(renderer)).toBe(4);

    press(dismissButton(renderer, 'Pack 4'));

    // 3 packs left, below the minimum of 4: the band disappears entirely.
    expect(renderer.toJSON()).toBeNull();
  });
});

// ── Similar accounts ────────────────────────────────────────────────────────

describe('SimilarAccountsInterstitial', () => {
  it('names a nameless account by @handle, a handle-less one "Unknown user" — and never links the latter', async () => {
    const pool = similarAccounts(4);
    pool[0] = { ...pool[0], name: undefined as unknown as User['name'] };
    pool[1] = { ...pool[1], name: undefined as unknown as User['name'], username: '' };
    mockGetSimilarProfiles.mockResolvedValue(pool);

    const renderer = await renderBand(
      <SimilarAccountsInterstitial {...inFeed} ordinal={0} subjectId={SUBJECT_ID} />,
    );

    const labels = pressables(renderer).map((node) => node.props.accessibilityLabel);
    expect(labels).toContain(
      mockTranslate('feed.interstitial.similarAccounts.dismiss', { name: '@similar1' }),
    );
    expect(labels).toContain(
      mockTranslate('feed.interstitial.similarAccounts.dismiss', { name: 'Unknown user' }),
    );
    expect(profileRowPressables(renderer)).toHaveLength(3);
  });

  it('renders nothing when the subject has no similar accounts', async () => {
    mockGetSimilarProfiles.mockResolvedValue([]);

    const renderer = await renderBand(
      <SimilarAccountsInterstitial {...inFeed} ordinal={0} subjectId={SUBJECT_ID} />,
    );

    expect(renderer.toJSON()).toBeNull();
  });

  it('renders nothing below the minimum', async () => {
    mockGetSimilarProfiles.mockResolvedValue(similarAccounts(3));

    const renderer = await renderBand(
      <SimilarAccountsInterstitial {...inFeed} ordinal={0} subjectId={SUBJECT_ID} />,
    );

    expect(renderer.toJSON()).toBeNull();
  });

  it('renders nothing — and asks for nobody — with no subject to be similar to', async () => {
    mockGetSimilarProfiles.mockResolvedValue(similarAccounts(5));

    const renderer = await renderBand(
      <SimilarAccountsInterstitial {...inFeed} ordinal={0} subjectId={undefined} />,
    );

    // A card with no subject must not guess one (e.g. fall back to the viewer's
    // own recommendations): without a subject there is nothing to be similar to.
    expect(renderer.toJSON()).toBeNull();
    expect(mockGetSimilarProfiles).not.toHaveBeenCalled();
  });

  it("renders the header and the SUBJECT's similar accounts", async () => {
    mockGetSimilarProfiles.mockResolvedValue(similarAccounts(4));

    const renderer = await renderBand(
      <SimilarAccountsInterstitial {...inFeed} ordinal={0} subjectId={SUBJECT_ID} />,
    );
    const text = renderedText(renderer);

    expect(mockGetSimilarProfiles).toHaveBeenCalledWith(SUBJECT_ID);
    expect(text).toContain(TITLES.similarAccounts);
    expect(text).toContain('Similar 1');
    expect(text).toContain('Similar 2');
    expect(text).toContain('Similar 3');
    expect(text).toContain('Similar 4');
    expect(dismissButtonCount(renderer)).toBe(4);
  });

  it('never suggests the subject as similar to itself', async () => {
    mockGetSimilarProfiles.mockResolvedValue([
      ...similarAccounts(4),
      { id: SUBJECT_ID, publicKey: 'k', username: 'subject', name: { displayName: 'The Subject' } },
    ]);

    const renderer = await renderBand(
      <SimilarAccountsInterstitial {...inFeed} ordinal={0} subjectId={SUBJECT_ID} />,
    );

    expect(renderedText(renderer)).not.toContain('The Subject');
    expect(dismissButtonCount(renderer)).toBe(4);
  });

  it('renders a carousel on every screen size — arrows and a header button only on desktop', async () => {
    mockGetSimilarProfiles.mockResolvedValue(similarAccounts(6));

    mockIsDesktop = true;
    const desktop = await renderBand(
      <SimilarAccountsInterstitial {...inFeed} ordinal={0} subjectId={SUBJECT_ID} />,
    );
    expect(horizontalScrollers(desktop)).toHaveLength(1);
    expect(carouselArrows(desktop)).toHaveLength(2);
    expect(seeMoreHeaderButtons(desktop)).toHaveLength(1);
    expect(seeMoreCards(desktop)).toHaveLength(1);
    expect(suggestionSlideWidths(desktop)).toEqual(Array(6).fill(172));

    mockIsDesktop = false;
    const mobile = await renderBand(
      <SimilarAccountsInterstitial {...inFeed} ordinal={0} subjectId={SUBJECT_ID} />,
    );
    expect(horizontalScrollers(mobile)).toHaveLength(1);
    expect(carouselArrows(mobile)).toHaveLength(0);
    expect(seeMoreHeaderButtons(mobile)).toHaveLength(0);
    expect(seeMoreCards(mobile)).toHaveLength(1);
    expect(suggestionSlideWidths(mobile)).toEqual(Array(6).fill(172));
  });

  it('removes a dismissed account, and closes the band once too few are left', async () => {
    mockGetSimilarProfiles.mockResolvedValue(similarAccounts(5));

    const renderer = await renderBand(
      <SimilarAccountsInterstitial {...inFeed} ordinal={0} subjectId={SUBJECT_ID} />,
    );
    expect(dismissButtonCount(renderer)).toBe(5);

    press(dismissButton(renderer, 'Similar 2'));

    const text = renderedText(renderer);
    expect(text).not.toContain('Similar 2');
    expect(text).toContain('Similar 1');
    expect(dismissButtonCount(renderer)).toBe(4);

    press(dismissButton(renderer, 'Similar 1'));

    // 3 left, below the minimum of 4: the band disappears entirely.
    expect(renderer.toJSON()).toBeNull();
  });
});

// ── Trending topics ─────────────────────────────────────────────────────────

/**
 * The rows of the trends band: a trend row's pressable carries neither an
 * accessible name (the ⋯ button does) nor a role, so this is the same shape as
 * `profileRowPressables` — the row itself, not the controls beside it.
 */
function trendRowPressables(renderer: TestRenderer.ReactTestRenderer): ReactTestInstance[] {
  return pressables(renderer).filter(
    (node) =>
      node.props.accessibilityLabel === undefined && node.props.accessibilityRole === undefined,
  );
}

describe('TrendingTopicsInterstitial', () => {
  it('renders NOTHING when the store has no trends', async () => {
    mockTrends = [];

    const renderer = await renderBand(
      toElement(TrendingTopicsInterstitial({ ...inFeed, ordinal: 0 })),
    );

    expect(renderer.toJSON()).toBeNull();
  });

  it('renders nothing below the minimum of 4', async () => {
    mockTrends = trendItems(3);

    const renderer = await renderBand(
      toElement(TrendingTopicsInterstitial({ ...inFeed, ordinal: 0 })),
    );

    expect(renderer.toJSON()).toBeNull();
  });

  it('takes a polling lease so a feed-only session still fills the store', async () => {
    // The band never fetches: the store is its source. Without the lease, a
    // session that never opens a surface with the right rail would leave the
    // store empty and the card would silently never render.
    mockTrends = trendItems(4);
    mockStartPolling.mockClear();

    await renderBand(toElement(TrendingTopicsInterstitial({ ...inFeed, ordinal: 0 })));

    expect(mockStartPolling).toHaveBeenCalled();
  });

  it('holds its polling lease while mounted and gives it back on unmount', async () => {
    mockTrends = trendItems(4);
    mockStartPolling.mockClear();
    mockStopPolling.mockClear();

    const renderer = await renderBand(
      toElement(TrendingTopicsInterstitial({ ...inFeed, ordinal: 0 })),
    );
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });

    // The lease is taken once and kept: polling runs as long as the band is on screen.
    expect(mockStartPolling).toHaveBeenCalledTimes(1);
    expect(mockStopPolling).not.toHaveBeenCalled();
    act(() => renderer.unmount());
    renderers.splice(renderers.indexOf(renderer), 1);
    expect(mockStopPolling).toHaveBeenCalledTimes(1);
    expect(mockStopPolling).toHaveBeenCalledWith(1);
  });

  it('paints the position in the RENDERED list, never the batch-wide rank', async () => {
    mockTrends = trendItems(4);

    const renderer = await renderBand(
      toElement(TrendingTopicsInterstitial({ ...inFeed, ordinal: 0 })),
    );
    const text = renderedText(renderer);

    expect(text).toContain(TITLES.trendingTopics);
    // The LABEL, not the term: a row must never paint a raw slug at a reader.
    expect(text).toContain('Topic 1');
    expect(text).not.toContain('#topic1');
    expect(text).toEqual(expect.arrayContaining(['1', '2', '3', '4']));
    // The fixture's ranks are 11–14. A row painting `trend.rank` would put them
    // on screen — which is the bug this replaces, since a hidden trend leaves
    // visible gaps in a raw rank sequence.
    expect(text).not.toContain('11');
    expect(text).not.toContain('12');
    expect(text).not.toContain('13');
    expect(text).not.toContain('14');
  });

  it('lays the trends out as a carousel of trend-width cards', async () => {
    mockTrends = trendItems(4);

    const renderer = await renderBand(
      toElement(TrendingTopicsInterstitial({ ...inFeed, ordinal: 0 })),
    );

    expect(horizontalScrollers(renderer)).toHaveLength(1);
    expect(suggestionSlideWidths(renderer)).toEqual(Array(4).fill(220));
    expect(seeMoreCards(renderer)).toHaveLength(1);
  });

  it('skips the trends the reader hid, backfilling from deeper in the pool', async () => {
    mockTrends = trendItems(6);
    mockHiddenTrendIds = ['t2'];

    const renderer = await renderBand(
      toElement(TrendingTopicsInterstitial({ ...inFeed, ordinal: 0 })),
    );
    const text = renderedText(renderer);

    expect(text).not.toContain('Topic 2');
    // Backfilled, not shrunk: the sixth trend takes the hidden one's place.
    expect(text).toContain('Topic 6');
    expect(trendRowPressables(renderer)).toHaveLength(5);
  });

  it('reports one `seen` per trend when the CARD is seen — not on mere mount', async () => {
    mockTrends = trendItems(4);

    await renderBand(toElement(TrendingTopicsInterstitial({ ...inFeed, ordinal: 0 })));

    // Painted but not yet seen: a card below the fold must not inflate the
    // denominator of the click/seen ratio.
    expect(reportedTrendEvents()).toHaveLength(0);

    await elapseImpressionDelay();

    const seen = reportedTrendEvents().filter((event) => event.event === 'seen');
    expect(seen).toEqual([
      { event: 'seen', type: 'hashtag', surface: 'interstitial', rank: 1, recId: TREND_REC_ID },
      { event: 'seen', type: 'hashtag', surface: 'interstitial', rank: 2, recId: TREND_REC_ID },
      { event: 'seen', type: 'hashtag', surface: 'interstitial', rank: 3, recId: TREND_REC_ID },
      { event: 'seen', type: 'hashtag', surface: 'interstitial', rank: 4, recId: TREND_REC_ID },
    ]);
  });

  it('reports a press to BOTH endpoints, and never to the post-interaction one', async () => {
    mockTrends = trendItems(4);

    const renderer = await renderBand(
      toElement(TrendingTopicsInterstitial({ ...inFeed, ordinal: 0 })),
    );
    press(trendRowPressables(renderer)[1]);

    // The card click compares this card against the other card kinds…
    expect(reportedEvents()).toContainEqual({
      feedDescriptor: FEED_DESCRIPTOR,
      slotKey: SLOT_KEY,
      kind: 'trendingTopics',
      event: 'click',
      position: 1,
    });
    // …the trend click compares this surface against the other places a trend is
    // shown. Different denominators: neither is redundant.
    expect(reportedTrendEvents()).toContainEqual({
      event: 'click',
      type: 'hashtag',
      surface: 'interstitial',
      rank: 2,
      recId: TREND_REC_ID,
    });
    // Post ranking never hears about any of it.
    expect(mockSendFeedInteractions).not.toHaveBeenCalled();
  });
});

// ── Dispatch ────────────────────────────────────────────────────────────────

describe('FeedInterstitial', () => {
  function slot(kind: FeedInterstitialKind, subjectId?: string): FeedInterstitialSlot {
    return { key: `slot-${kind}`, kind, afterSliceKey: 'slice-1', subjectId };
  }

  beforeEach(() => {
    mockRecommendations = users(5);
    mockGetMarketplace.mockResolvedValue({ items: feeds(5), total: 5 });
    mockListStarterPacks.mockResolvedValue({ items: packs(5), total: 5 });
    mockGetSimilarProfiles.mockResolvedValue(similarAccounts(5));
  });

  it('dispatches suggestedUsers to the who-to-follow band', async () => {
    const renderer = await renderBand(
      <FeedInterstitial slot={slot('suggestedUsers')} ordinal={0} />,
    );
    const text = renderedText(renderer);

    expect(text).toContain(TITLES.suggestedUsers);
    expect(text).toContain('Person 1');
    expect(text).not.toContain(TITLES.suggestedFeeds);
    expect(text).not.toContain(TITLES.suggestedStarterPacks);
  });

  it('dispatches suggestedFeeds to the feeds band', async () => {
    const renderer = await renderBand(
      <FeedInterstitial slot={slot('suggestedFeeds')} ordinal={0} />,
    );
    const text = renderedText(renderer);

    expect(text).toContain(TITLES.suggestedFeeds);
    expect(text).toContain('Feed 1');
    expect(text).not.toContain(TITLES.suggestedUsers);
    expect(text).not.toContain(TITLES.suggestedStarterPacks);
  });

  it('dispatches suggestedStarterPacks to the starter-packs band', async () => {
    const renderer = await renderBand(
      <FeedInterstitial slot={slot('suggestedStarterPacks')} ordinal={0} />,
    );
    const text = renderedText(renderer);

    expect(text).toContain(TITLES.suggestedStarterPacks);
    expect(text).toContain('Pack 1');
    expect(text).not.toContain(TITLES.suggestedUsers);
    expect(text).not.toContain(TITLES.suggestedFeeds);
  });

  it('dispatches trendingTopics to the trends band', async () => {
    mockTrends = trendItems(4);

    const renderer = await renderBand(
      <FeedInterstitial slot={slot('trendingTopics')} ordinal={0} />,
    );
    const text = renderedText(renderer);

    expect(text).toContain(TITLES.trendingTopics);
    expect(text).toContain('Topic 1');
    expect(text).not.toContain(TITLES.suggestedUsers);
    expect(text).not.toContain(TITLES.suggestedFeeds);
  });

  it('dispatches similarAccounts to the similar-accounts band, with the slot subject', async () => {
    const renderer = await renderBand(
      <FeedInterstitial slot={slot('similarAccounts', SUBJECT_ID)} ordinal={0} />,
    );
    const text = renderedText(renderer);

    expect(mockGetSimilarProfiles).toHaveBeenCalledWith(SUBJECT_ID);
    expect(text).toContain(TITLES.similarAccounts);
    expect(text).toContain('Similar 1');
    expect(text).not.toContain(TITLES.suggestedUsers);
    expect(text).not.toContain(TITLES.suggestedFeeds);
    expect(text).not.toContain(TITLES.suggestedStarterPacks);
  });

  it('passes the ordinal through, so a second band of the same kind shows different accounts', async () => {
    mockRecommendations = users(20);

    const first = await renderBand(<FeedInterstitial slot={slot('suggestedUsers')} ordinal={0} />);
    const second = await renderBand(<FeedInterstitial slot={slot('suggestedUsers')} ordinal={1} />);

    expect(renderedText(first)).toContain('Person 1');
    expect(renderedText(second)).not.toContain('Person 1');
    expect(renderedText(second)).toContain('Person 9');
  });

  it('threads the feed descriptor into the card, so its events name the feed it interrupted', async () => {
    const renderer = await renderBand(
      <FeedInterstitial
        slot={slot('suggestedUsers')}
        ordinal={0}
        feedDescriptor="author|profile-9"
      />,
    );

    press(dismissButton(renderer, 'Person 1'));

    expect(interactionEvents()).toEqual([
      expect.objectContaining({
        feedDescriptor: 'author|profile-9',
        slotKey: 'slot-suggestedUsers',
        kind: 'suggestedUsers',
        event: 'dismiss',
      }),
    ]);
  });

  it('reports nothing for a card rendered outside a feed (no descriptor to attribute to)', async () => {
    const renderer = await renderBand(
      <FeedInterstitial slot={slot('suggestedUsers')} ordinal={0} />,
    );

    press(dismissButton(renderer, 'Person 1'));

    expect(mockSendInterstitialEvent).not.toHaveBeenCalled();
  });
});

// ── Telemetry ───────────────────────────────────────────────────────────────

/**
 * Longer than the delay after which a mounted, populated band counts as seen
 * (`IMPRESSION_MOUNTED_DELAY_MS`), so the impression has certainly been reported
 * — or certainly has not.
 */
const PAST_IMPRESSION_DELAY_MS = 700;

/** Let the "this card has been seen" delay elapse. */
async function elapseImpressionDelay(): Promise<void> {
  await act(async () => {
    await new Promise<void>((resolve) => {
      setTimeout(resolve, PAST_IMPRESSION_DELAY_MS);
    });
  });
}

describe('interstitial telemetry', () => {
  it('does not count an impression on mere mount — only once the card has been seen', async () => {
    mockRecommendations = users(5);

    const renderer = await renderBand(
      toElement(SuggestedUsersInterstitial({ ...inFeed, ordinal: 0 })),
    );
    expect(renderedText(renderer)).toContain(TITLES.suggestedUsers);

    // Mounted and painted, but not yet seen: reporting here would make every
    // card below the fold an impression and the click-through rate meaningless.
    expect(mockSendInterstitialEvent).not.toHaveBeenCalled();

    await elapseImpressionDelay();

    expect(reportedEvents()).toEqual([
      {
        feedDescriptor: FEED_DESCRIPTOR,
        slotKey: SLOT_KEY,
        kind: 'suggestedUsers',
        event: 'impression',
        position: undefined,
      },
    ]);
  });

  it('counts an impression at most ONCE per mounted card', async () => {
    mockRecommendations = users(5);

    const renderer = await renderBand(
      toElement(SuggestedUsersInterstitial({ ...inFeed, ordinal: 0 })),
    );
    await elapseImpressionDelay();

    // Re-render the band (a dismissal): the card was seen once, not twice.
    press(dismissButton(renderer, 'Person 2'));
    await elapseImpressionDelay();

    const impressions = reportedEvents().filter((event) => event.event === 'impression');
    expect(impressions).toHaveLength(1);
  });

  it('counts no impression for a band the reader never saw — it was unmounted first', async () => {
    mockRecommendations = users(5);

    const renderer = await renderBand(
      toElement(SuggestedUsersInterstitial({ ...inFeed, ordinal: 0 })),
    );
    act(() => {
      renderer.unmount();
    });

    await elapseImpressionDelay();

    expect(mockSendInterstitialEvent).not.toHaveBeenCalled();
  });

  it('counts no impression while the band is still on placeholders', async () => {
    mockRecommendations = [];
    mockRecommendationsLoading = true;

    const renderer = await renderBand(
      toElement(SuggestedUsersInterstitial({ ...inFeed, ordinal: 0 })),
    );
    expect(renderedText(renderer)).toContain(TITLES.suggestedUsers);

    await elapseImpressionDelay();

    // The band is standing on skeletons and may yet collapse to nothing: there
    // are no suggestions on screen, so nothing has been seen.
    expect(mockSendInterstitialEvent).not.toHaveBeenCalled();
  });

  it('reports a click on the account the reader tapped, with its position in the card', async () => {
    mockRecommendations = users(5);

    const renderer = await renderBand(
      toElement(SuggestedUsersInterstitial({ ...inFeed, ordinal: 0 })),
    );

    // The THIRD row: a handler that captured the wrong index would report 0 or 4.
    press(profileRowPressables(renderer)[2]);

    expect(interactionEvents()).toEqual([
      {
        feedDescriptor: FEED_DESCRIPTOR,
        slotKey: SLOT_KEY,
        kind: 'suggestedUsers',
        event: 'click',
        position: 2,
      },
    ]);
  });

  it('reports a follow — and not an unfollow — from the row it happened on', async () => {
    mockRecommendations = users(5);

    const renderer = await renderBand(
      toElement(SuggestedUsersInterstitial({ ...inFeed, ordinal: 0 })),
    );

    press(followButtons(renderer)[1]);

    expect(interactionEvents()).toEqual([
      expect.objectContaining({ kind: 'suggestedUsers', event: 'follow', position: 1 }),
    ]);
  });

  it('reports a dismissal, and a "see more" with no position (the card, not an item)', async () => {
    mockRecommendations = users(5);

    const renderer = await renderBand(
      toElement(SuggestedUsersInterstitial({ ...inFeed, ordinal: 0 })),
    );

    press(dismissButton(renderer, 'Person 2'));
    press(seeMoreButtons(renderer)[0]);

    expect(interactionEvents()).toEqual([
      expect.objectContaining({ event: 'dismiss', position: 1 }),
      {
        feedDescriptor: FEED_DESCRIPTOR,
        slotKey: SLOT_KEY,
        kind: 'suggestedUsers',
        event: 'seeMore',
        position: undefined,
      },
    ]);
  });

  it('reports a feed subscription — once it actually succeeded — as the feeds card', async () => {
    mockGetMarketplace.mockResolvedValue({ items: feeds(4), total: 4 });

    const renderer = await renderBand(<SuggestedFeedsInterstitial {...inFeed} ordinal={0} />);
    press(subscribeButtons(renderer)[1]);
    await flush();

    expect(interactionEvents()).toEqual([
      expect.objectContaining({ kind: 'suggestedFeeds', event: 'subscribe', position: 1 }),
    ]);
  });

  it('reports nothing when a subscription fails — a failed subscribe is not a subscribe', async () => {
    mockGetMarketplace.mockResolvedValue({ items: feeds(4), total: 4 });
    mockLikeFeed.mockRejectedValue(new Error('nope'));

    const renderer = await renderBand(<SuggestedFeedsInterstitial {...inFeed} ordinal={0} />);
    press(subscribeButtons(renderer)[1]);
    await flush();

    expect(interactionEvents().some((event) => event.event === 'subscribe')).toBe(false);
  });

  it('reports a starter pack as USED when the reader follows all of its members', async () => {
    mockListStarterPacks.mockResolvedValue({ items: packs(4), total: 4 });

    const renderer = await renderBand(
      <SuggestedStarterPacksInterstitial {...inFeed} ordinal={0} />,
    );
    press(followAllButtons(renderer)[2]);
    await flush();

    expect(interactionEvents()).toEqual([
      expect.objectContaining({ kind: 'suggestedStarterPacks', event: 'use', position: 2 }),
    ]);
  });

  it('reports the similar-accounts card under its own kind', async () => {
    mockGetSimilarProfiles.mockResolvedValue(similarAccounts(5));

    const renderer = await renderBand(
      <SimilarAccountsInterstitial {...inFeed} ordinal={0} subjectId={SUBJECT_ID} />,
    );

    press(followButtons(renderer)[0]);
    press(dismissButton(renderer, 'Similar 2'));

    expect(interactionEvents()).toEqual([
      expect.objectContaining({ kind: 'similarAccounts', event: 'follow', position: 0 }),
      expect.objectContaining({ kind: 'similarAccounts', event: 'dismiss', position: 1 }),
    ]);
  });

  it('never reports a card event through the POST-interaction route', async () => {
    mockRecommendations = users(5);

    const renderer = await renderBand(
      toElement(SuggestedUsersInterstitial({ ...inFeed, ordinal: 0 })),
    );
    await elapseImpressionDelay();
    press(profileRowPressables(renderer)[0]);
    press(followButtons(renderer)[0]);
    press(dismissButton(renderer, 'Person 2'));
    press(seeMoreButtons(renderer)[0]);

    // `/feed/mtn/interactions` requires a postUri and feeds POST ranking: a card
    // event sent there would credit author/topic affinity with engagement that
    // never touched a post.
    expect(mockSendFeedInteractions).not.toHaveBeenCalled();
    expect(mockSendInterstitialEvent.mock.calls.length).toBeGreaterThan(0);
  });

  it('keeps rendering — and stays interactive — when the telemetry write fails', async () => {
    mockRecommendations = users(5);
    // Both halves of a broken transport: a rejected promise AND a synchronous
    // throw. Neither may reach the reader.
    mockSendInterstitialEvent.mockImplementation(() => {
      throw new Error('telemetry is down');
    });

    const renderer = await renderBand(
      toElement(SuggestedUsersInterstitial({ ...inFeed, ordinal: 0 })),
    );
    await elapseImpressionDelay();

    expect(renderedText(renderer)).toContain('Person 1');

    // The dismissal still happens: the band's own behavior does not depend on
    // the telemetry write that accompanies it.
    press(dismissButton(renderer, 'Person 2'));

    expect(renderedText(renderer)).not.toContain('Person 2');
    expect(renderedText(renderer)).toContain(TITLES.suggestedUsers);
  });
});
