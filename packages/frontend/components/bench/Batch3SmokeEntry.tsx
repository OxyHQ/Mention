/**
 * The batch 3 smoke screen (`EXPO_PUBLIC_SMOKE=batch3`, mounted by `app/_layout.tsx`): all 26 of
 * Mention's batch 3 `.bloom` views (`docs/bloom-shipped.txt`, 10 routes and 16 components) in one
 * scrollable column over the app, so a native tester can check a release Hermes build for crashes
 * without signing in. Batch 1's screen (`Batch1SmokeEntry`) is the pattern; its pieces are shared
 * (`smokeKit`, `batch1SmokeFixture`).
 *
 * - Each view comes from the module path the app imports it by, so the bundle compiles the real
 *   `.bloom` modules. A route is drawn from the `.bloom` its `.tsx` re-exports, inside
 *   `SmokeRoute` (its params, a no-op router, a placeholder child for a layout).
 * - The views draw as a signed-in viewer that exists only on this screen (`SmokeSignedIn`); the
 *   app itself stays signed out. `signup` and one `SignInRequired` draw signed out, which is
 *   where their content is.
 * - Every query they read is answered from `batch3SmokeFixture`, in this screen's own React Query
 *   client, which never reads a seeded query again; the SDK reads they make are answered in
 *   place (`SmokeOxy`); what they read outside both is stood in for while the screen is up
 *   (`installBatch3StandIns`). The screen reads no network.
 * - The plural strings draw both forms: NewPostsPill and WeeklyRecapContent at count 1 and 3.
 * - A view that throws draws `smoke:FAIL <Name> <message>` in its place and logs the error; the
 *   rest still draw. Each view has a `smoke:<Name>` caption; the last line is
 *   `smoke:done <drawn>/26`.
 *
 * Smoke only; never merged.
 */
import { type ReactElement, useCallback, useEffect, useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { QueryClientProvider } from '@tanstack/react-query';
import { useStore } from '@oxy.so/bloom-data';
import { Screen } from '@oxy.so/bloom/screen';
import { useTheme } from '@oxy.so/bloom/theme';
import { Text } from '@oxy.so/bloom/typography';
import { toElement } from '@oxy.so/bloom-language/core';
import { FollowButton } from '@/components/FollowButton';
import UserName from '@/components/UserName';
import {
  LiveRoomControllerProvider,
  createLiveRoomRuntimeController,
  useLiveRoom,
} from '@/context/LiveRoomContext';
import type {
  CheckoutCustomerMode,
  CheckoutScenario,
  PreviewOutcome,
} from '@/lib/payments/checkoutPreview';
import type { InstallmentPreviewDecision } from '@/lib/payments/merchantInstallmentPreview';

// The 10 routes, each the `.bloom` its route file re-exports.
import ChannelShopRoute from '@/app/(app)/c/[username]/shop.bloom';
import ExploreLayout from '@/app/(app)/explore/_layout.bloom';
import PresetFeedViewScreen from '@/app/(app)/feeds/view.bloom';
// `insights.tsx` is a component that draws this view (`toElement`), not a re-export.
import { InsightsScreen } from '@/app/(app)/insights.bloom';
import LiveRoomRedirect from '@/app/(app)/live-rooms/live/[id].bloom';
import PrivateMentionsScreen from '@/app/(app)/notifications/private-mentions.bloom';
import PostQuotesScreen from '@/app/(app)/p/[id]/quotes.bloom';
import SignupRoute from '@/app/(app)/signup.bloom';
import StarterPacksScreen from '@/app/(app)/starter-packs/index.bloom';
import AuthLayout from '@/app/(auth)/_layout.bloom';

// The 16 components.
import { ComposeLanguageSheet } from '@/components/Compose/ComposeLanguageSheet.bloom';
import { ComposeMentionSummary } from '@/components/Compose/ComposeMentionSummary.bloom';
import { FeedEmptyState } from '@/components/Feed/FeedEmptyState.bloom';
import { NewPostsPill } from '@/components/Feed/NewPostsPill.bloom';
import { TrendingTopicsInterstitial } from '@/components/Feed/interstitials/TrendingTopicsInterstitial.bloom';
// Two files, two views: the one the app resolves (`NotificationsList.native.bloom` in a native
// bundle), and the web one by name, so its module runs under Hermes too.
import { NotificationsList } from '@/components/NotificationsList';
import { NotificationsList as WebNotificationsList } from '@/components/NotificationsList.web.bloom';
import { RestrictedPostNotice } from '@/components/Post/RestrictedPostNotice.bloom';
import { ChannelActions, ChannelHeader } from '@/components/Profile/ChannelHeader.bloom';
import { SignInRequired } from '@/components/common/SignInRequired.bloom';
import { WeeklyRecapContent } from '@/components/insights/WeeklyRecapContent.bloom';
import { CheckoutPreviewBadge } from '@/components/payments/CheckoutPreviewBadge.bloom';
import { CheckoutPreviewControls } from '@/components/payments/CheckoutPreviewControls.bloom';
import { FediverseSettingsScreen } from '@/components/settings/pages/fediverse/index.bloom';
import { SuggestedUserCard } from '@/components/suggestions/SuggestedUserCard.bloom';
import { BaseWidget } from '@/components/widgets/BaseWidget.bloom';

import {
  BATCH3_OXY_ANSWERS,
  SMOKE_FEDIVERSE_VIEWER,
  SMOKE_MENTIONS,
  SMOKE_MENTION_TEXTS,
  SMOKE_NOTIFICATIONS,
  SMOKE_QUOTED_POST_ID,
  SMOKE_RECAP_ONE_DAY,
  SMOKE_RECAP_STREAK,
  SMOKE_RECAP_TOP_POSTS,
  SMOKE_SHOP_CHANNEL,
  SMOKE_SUGGESTED_USER,
  SMOKE_TREND_DESCRIPTOR,
  SMOKE_VIEWER,
  createBatch3SmokeQueryClient,
  installBatch3StandIns,
} from './batch3SmokeFixture';
import {
  Section,
  SignInProbe,
  SmokeOxy,
  SmokeSignedIn,
  SmokeSignedOut,
  Variant,
  failedView,
  smokeStyles,
} from './smokeKit';
import { SmokeRoute } from './smokeRoute';

export const SMOKE_VIEW_COUNT = 26;

/** A route's box: its screen fills its parent, which a scroll column has not. */
const ROUTE_HEIGHT = 560;

const noop = () => undefined;
const noopAsync = async () => undefined;

/** What a layout's `<Slot/>` draws here. */
function ChildPlaceholder({ name }: { name: string }) {
  return (
    <View style={styles.placeholder}>
      <Text style={smokeStyles.variantLabel}>{`${name} child route`}</Text>
    </View>
  );
}

/** Says which room `live-rooms/live/[id]` asked to join (this screen's own controller). */
function JoinedRoom() {
  const { activeRoomId } = useLiveRoom();
  return (
    <Text style={smokeStyles.variantLabel}>{`joinLiveRoom: ${activeRoomId ?? '(none yet)'}`}</Text>
  );
}

/** A notification row, as the list's `renderRow` draws one (the real row is not batch 3's). */
function notificationRow(item: (typeof SMOKE_NOTIFICATIONS)[number]): ReactElement {
  if (item.kind === 'header') return <Text style={styles.listHeader}>{item.label}</Text>;
  const names = item.actors.map((actor) => actor.name ?? actor.username).join(', ');
  return <Text style={styles.listRow}>{`${names} · ${item.type}`}</Text>;
}

/** The checkout preview controls with the state their host page keeps. */
function CheckoutControls() {
  const [decision, setDecision] = useState<InstallmentPreviewDecision>('available');
  const [incomingFunds, setIncomingFunds] = useState(true);
  const [soundEnabled, setSoundEnabled] = useState(false);
  const [customerMode, setCustomerMode] = useState<CheckoutCustomerMode>('automatic');
  const [scenario, setScenario] = useState<CheckoutScenario>('subscription');
  const [outcome, setOutcome] = useState<PreviewOutcome>('success');
  return toElement(
    CheckoutPreviewControls({
      installmentDecision: decision,
      onInstallmentDecision: setDecision,
      incomingFunds,
      onIncomingFunds: setIncomingFunds,
      soundEnabled,
      onSoundEnabled: setSoundEnabled,
      customerMode,
      onCustomerMode: setCustomerMode,
      scenario,
      outcome,
      onScenario: setScenario,
      onOutcome: setOutcome,
    }),
  );
}

/** The composer's language sheet, open, with the state the composer keeps. */
function LanguageSheet({ variants }: { variants: string[] }) {
  const [active, setActive] = useState(variants[0] ?? 'en');
  return toElement(
    ComposeLanguageSheet({
      primaryTag: 'en',
      variantTags: variants,
      activeTag: variants.length > 0 ? active : 'en',
      canAdd: variants.length < 2,
      onSelect: setActive,
      onEdit: noop,
      onAdd: noop,
      onClose: noop,
    }),
  );
}

// ---------------------------------------------------------------------------------------------
// The screen.

export function Batch3SmokeEntry() {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const store = useStore();
  const [client] = useState(createBatch3SmokeQueryClient);
  // Installed during the first draw, before any view reads what it stands in for.
  const [restore] = useState(() => installBatch3StandIns(store));
  useEffect(() => restore, [restore]);
  const [liveRooms] = useState(createLiveRoomRuntimeController);
  const [failed, setFailed] = useState<ReadonlySet<string>>(() => new Set());

  // A view counts as failed once, however many of its variants throw.
  const onFail = useCallback((name: string) => {
    const view = failedView(name);
    setFailed((previous) => (previous.has(view) ? previous : new Set(previous).add(view)));
  }, []);

  return (
    <View
      testID="batch3-smoke"
      style={[StyleSheet.absoluteFill, { backgroundColor: theme.colors.background }]}
    >
      <QueryClientProvider client={client}>
        <SmokeSignedIn viewer={SMOKE_VIEWER}>
          <SmokeOxy answers={BATCH3_OXY_ANSWERS}>
            {/* Every view sits on a route of its own: no press here moves the app. */}
            <SmokeRoute pathname="/smoke">
              <ScrollView
                contentContainerStyle={{
                  paddingTop: insets.top + 8,
                  paddingBottom: insets.bottom + 48,
                }}
              >
                <Text style={smokeStyles.title}>Bloom batch 3 smoke</Text>
                <SignInProbe viewer={SMOKE_VIEWER} />

                {/* ---------------------------------------------------------------- routes */}

                <Section name="c/[username]/shop" onFail={onFail} height={ROUTE_HEIGHT}>
                  <SmokeRoute
                    pathname={`/c/${SMOKE_SHOP_CHANNEL.username}/shop`}
                    params={{ username: SMOKE_SHOP_CHANNEL.username ?? '' }}
                  >
                    <ChannelShopRoute />
                  </SmokeRoute>
                </Section>

                <Section name="explore/_layout" onFail={onFail} height={ROUTE_HEIGHT}>
                  <SmokeRoute
                    pathname="/explore/trending"
                    slot={<ChildPlaceholder name="explore/trending" />}
                  >
                    <ExploreLayout />
                  </SmokeRoute>
                </Section>

                <Section name="feeds/view" onFail={onFail}>
                  <Variant
                    name="feeds/view"
                    label="trend descriptor"
                    onFail={onFail}
                    height={ROUTE_HEIGHT}
                  >
                    <SmokeRoute
                      pathname="/feeds/view"
                      params={{ descriptor: SMOKE_TREND_DESCRIPTOR, title: '#smokefixture' }}
                    >
                      <PresetFeedViewScreen />
                    </SmokeRoute>
                  </Variant>
                  <Variant
                    name="feeds/view"
                    label="unknown descriptor"
                    onFail={onFail}
                    height={320}
                  >
                    <SmokeRoute
                      pathname="/feeds/view"
                      params={{ descriptor: 'smoke-no-such-feed' }}
                    >
                      <PresetFeedViewScreen />
                    </SmokeRoute>
                  </Variant>
                </Section>

                <Section name="insights" onFail={onFail} height={ROUTE_HEIGHT}>
                  <SmokeRoute pathname="/insights">{toElement(InsightsScreen())}</SmokeRoute>
                </Section>

                <Section name="live-rooms/live/[id]" onFail={onFail}>
                  <LiveRoomControllerProvider controller={liveRooms}>
                    <SmokeRoute
                      pathname="/live-rooms/live/smoke-room"
                      params={{ id: 'smoke-room' }}
                    >
                      <LiveRoomRedirect />
                    </SmokeRoute>
                    <JoinedRoom />
                  </LiveRoomControllerProvider>
                </Section>

                <Section
                  name="notifications/private-mentions"
                  onFail={onFail}
                  height={ROUTE_HEIGHT}
                >
                  <SmokeRoute pathname="/notifications/private-mentions">
                    <PrivateMentionsScreen />
                  </SmokeRoute>
                </Section>

                <Section name="p/[id]/quotes" onFail={onFail} height={ROUTE_HEIGHT}>
                  <SmokeRoute
                    pathname={`/p/${SMOKE_QUOTED_POST_ID}/quotes`}
                    params={{ id: SMOKE_QUOTED_POST_ID }}
                  >
                    <PostQuotesScreen />
                  </SmokeRoute>
                </Section>

                <Section name="signup" onFail={onFail} height={ROUTE_HEIGHT}>
                  {/* Signed out, which is the page; the account dialog it opens stays shut. */}
                  <SmokeSignedOut>
                    <SmokeOxy quiet>
                      <SmokeRoute
                        pathname="/signup"
                        params={{ utm_source: 'smoke', utm_campaign: 'batch3' }}
                      >
                        <SignupRoute />
                      </SmokeRoute>
                    </SmokeOxy>
                  </SmokeSignedOut>
                </Section>

                <Section name="starter-packs/index" onFail={onFail} height={ROUTE_HEIGHT}>
                  <SmokeRoute pathname="/starter-packs">
                    <StarterPacksScreen />
                  </SmokeRoute>
                </Section>

                <Section name="(auth)/_layout" onFail={onFail} height={200}>
                  <SmokeRoute pathname="/" slot={<ChildPlaceholder name="(auth)" />}>
                    <AuthLayout />
                  </SmokeRoute>
                </Section>

                {/* ------------------------------------------------------------ components */}

                <Section name="ComposeLanguageSheet" onFail={onFail}>
                  <Variant name="ComposeLanguageSheet" label="three languages" onFail={onFail}>
                    <LanguageSheet variants={['es', 'fr']} />
                  </Variant>
                  <Variant name="ComposeLanguageSheet" label="one language" onFail={onFail}>
                    <LanguageSheet variants={[]} />
                  </Variant>
                </Section>

                <Section name="ComposeMentionSummary" onFail={onFail}>
                  <Variant name="ComposeMentionSummary" label="public" onFail={onFail}>
                    {toElement(
                      ComposeMentionSummary({
                        texts: SMOKE_MENTION_TEXTS,
                        mentions: SMOKE_MENTIONS,
                      }),
                    )}
                  </Variant>
                  <Variant name="ComposeMentionSummary" label="private" onFail={onFail}>
                    {toElement(
                      ComposeMentionSummary({
                        texts: SMOKE_MENTION_TEXTS,
                        mentions: SMOKE_MENTIONS,
                        isPrivate: true,
                      }),
                    )}
                  </Variant>
                </Section>

                <Section name="FeedEmptyState" onFail={onFail}>
                  <Variant name="FeedEmptyState" label="empty For you" onFail={onFail}>
                    {toElement(
                      FeedEmptyState({
                        isLoading: false,
                        error: null,
                        hasItems: false,
                        type: 'for_you',
                      }),
                    )}
                  </Variant>
                  <Variant name="FeedEmptyState" label="thread replies" onFail={onFail}>
                    {toElement(
                      FeedEmptyState({
                        isLoading: false,
                        error: null,
                        hasItems: false,
                        type: 'replies',
                        isThread: true,
                      }),
                    )}
                  </Variant>
                  <Variant name="FeedEmptyState" label="offline" onFail={onFail}>
                    {toElement(
                      FeedEmptyState({
                        isLoading: false,
                        error: 'Network request failed',
                        errorKind: 'offline',
                        hasItems: false,
                        type: 'following',
                        onRetry: noopAsync,
                      }),
                    )}
                  </Variant>
                </Section>

                <Section name="NewPostsPill" onFail={onFail}>
                  <Variant name="NewPostsPill" label="count 1" onFail={onFail}>
                    {toElement(NewPostsPill({ count: 1, overflow: false, onPress: noop }))}
                  </Variant>
                  <Variant name="NewPostsPill" label="count 3" onFail={onFail}>
                    {toElement(NewPostsPill({ count: 3, overflow: false, onPress: noop }))}
                  </Variant>
                  <Variant name="NewPostsPill" label="overflow count 1" onFail={onFail}>
                    {toElement(NewPostsPill({ count: 1, overflow: true, onPress: noop }))}
                  </Variant>
                  <Variant name="NewPostsPill" label="overflow count 99" onFail={onFail}>
                    {toElement(NewPostsPill({ count: 99, overflow: true, onPress: noop }))}
                  </Variant>
                </Section>

                <Section name="TrendingTopicsInterstitial" onFail={onFail}>
                  {toElement(
                    TrendingTopicsInterstitial({
                      ordinal: 0,
                      slotKey: 'smoke-trends',
                      feedDescriptor: 'for_you',
                    }),
                  )}
                </Section>

                <Section name="NotificationsList.native" onFail={onFail} height={320}>
                  {toElement(
                    NotificationsList({
                      restorationKey: 'smoke-notifications',
                      items: SMOKE_NOTIFICATIONS,
                      renderRow: notificationRow,
                      header: null,
                      emptyState: <Text>No notifications</Text>,
                      tabKey: 'all',
                      refreshing: false,
                      onRefresh: noop,
                      onEndReached: noop,
                      hasMore: false,
                      isFetchingMore: true,
                    }),
                  )}
                </Section>

                <Section name="NotificationsList.web" onFail={onFail} height={320}>
                  {toElement(
                    WebNotificationsList({
                      restorationKey: 'smoke-notifications-web',
                      items: SMOKE_NOTIFICATIONS,
                      renderRow: notificationRow,
                      header: null,
                      emptyState: <Text>No notifications</Text>,
                      tabKey: 'all',
                      refreshing: false,
                      onRefresh: noop,
                      onEndReached: noop,
                      hasMore: false,
                      isFetchingMore: true,
                    }),
                  )}
                </Section>

                <Section name="RestrictedPostNotice" onFail={onFail}>
                  {toElement(RestrictedPostNotice({ status: 'restricted' }))}
                </Section>

                <Section name="ChannelHeader" onFail={onFail}>
                  {toElement(
                    ChannelHeader({
                      username: SMOKE_SHOP_CHANNEL.username,
                      displayName: 'Smoke Shop',
                      profileId: SMOKE_SHOP_CHANNEL.id,
                      isPrivate: true,
                      privacySettings: { profileVisibility: 'followers_only' } as never,
                      accountCategories: undefined,
                      UserNameComponent: UserName,
                    }),
                  )}
                  {toElement(
                    ChannelActions({
                      profileId: SMOKE_SHOP_CHANNEL.id,
                      isFollowing: false,
                      username: SMOKE_SHOP_CHANNEL.username,
                      FollowButtonComponent: FollowButton,
                    }),
                  )}
                </Section>

                <Section name="SignInRequired" onFail={onFail}>
                  <Variant name="SignInRequired" label="signed in" onFail={onFail}>
                    {toElement(
                      SignInRequired({
                        label: 'Sign in to use starter packs',
                        children: <Text>The signed-in content.</Text>,
                      }),
                    )}
                  </Variant>
                  <Variant name="SignInRequired" label="signed out" onFail={onFail} height={360}>
                    <SmokeSignedOut>
                      <SmokeOxy quiet>
                        {/* Signed out, SignInRequired draws a ScreenScrollView: as on every app
                            page (communities/[id]/bans), it sits in a Screen. */}
                        <Screen>
                          {toElement(
                            SignInRequired({
                              label: 'Sign in to create a list',
                              description: 'Lists collect the accounts you read together.',
                            }),
                          )}
                        </Screen>
                      </SmokeOxy>
                    </SmokeSignedOut>
                  </Variant>
                </Section>

                <Section name="WeeklyRecapContent" onFail={onFail}>
                  <Variant name="WeeklyRecapContent" label="count 1" onFail={onFail}>
                    {toElement(
                      WeeklyRecapContent({
                        stats: SMOKE_RECAP_ONE_DAY,
                        summary: 'A quiet week: one day of posts, read well.',
                        topPosts: [],
                      }),
                    )}
                  </Variant>
                  <Variant name="WeeklyRecapContent" label="count 3" onFail={onFail}>
                    {toElement(
                      WeeklyRecapContent({
                        stats: SMOKE_RECAP_STREAK,
                        summary: 'Three days in a row and one more.',
                        topPosts: SMOKE_RECAP_TOP_POSTS,
                      }),
                    )}
                  </Variant>
                </Section>

                <Section name="CheckoutPreviewBadge" onFail={onFail}>
                  {/* It portals to the app's overlay root, top right of the window. */}
                  {toElement(CheckoutPreviewBadge({ providerTest: true }))}
                  <Text style={smokeStyles.variantLabel}>drawn at the top right of the window</Text>
                </Section>

                <Section name="CheckoutPreviewControls" onFail={onFail}>
                  <CheckoutControls />
                </Section>

                <Section name="fediverse" onFail={onFail}>
                  <SmokeSignedIn viewer={SMOKE_FEDIVERSE_VIEWER}>
                    {toElement(FediverseSettingsScreen())}
                  </SmokeSignedIn>
                </Section>

                <Section name="SuggestedUserCard" onFail={onFail}>
                  {toElement(SuggestedUserCard({ user: SMOKE_SUGGESTED_USER, onDismiss: noop }))}
                </Section>

                <Section name="BaseWidget" onFail={onFail}>
                  {toElement(
                    BaseWidget({
                      title: 'Trending',
                      divider: true,
                      children: <Text>A widget's body, under its title.</Text>,
                    }),
                  )}
                </Section>

                <Text testID="smoke-done" style={smokeStyles.caption}>
                  {`smoke:done ${SMOKE_VIEW_COUNT - failed.size}/${SMOKE_VIEW_COUNT}`}
                </Text>
              </ScrollView>
            </SmokeRoute>
          </SmokeOxy>
        </SmokeSignedIn>
      </QueryClientProvider>
    </View>
  );
}

const styles = StyleSheet.create({
  placeholder: {
    minHeight: 80,
    margin: 16,
    borderWidth: StyleSheet.hairlineWidth,
    borderStyle: 'dashed',
    justifyContent: 'center',
  },
  listHeader: { fontSize: 13, fontWeight: '600', paddingHorizontal: 12, paddingTop: 12 },
  listRow: { fontSize: 15, paddingHorizontal: 12, paddingVertical: 10 },
});
