import type React from 'react';
import { Activity, lazy, Suspense, useCallback, useId, useState, useMemo } from 'react';
import { useSharedValue } from 'react-native-reanimated';
import { Platform, View } from 'react-native';
import { Screen } from '@oxy.so/bloom/screen';
import { HeaderDockProvider, StickySection } from '@oxy.so/bloom/layout';
import { Collapsible } from '@oxy.so/bloom/collapsible';
import { MentionHomeHeader } from '@/components/navigation/MentionHomeHeader';
import { useTranslation } from 'react-i18next';
import { useRouter } from '@/lib/navigation/router';
import Feed from '@/components/Feed/Feed';
import { FeedHeader } from '@/components/Feed/FeedHeader';
import { useQueryClient } from '@tanstack/react-query';
import { viewerQueryKeys } from '@/lib/viewerQueryKeys';
import { useFeedPreferences } from '@/hooks/useFeedPreferences';
import { toggleHomeFeedTabs, useHomeFeedTabsOpen } from '@/stores/homeFeedTabs';
import { useCanPost } from '@/hooks/useCanPost';
import { PRESET_FEEDS } from '@mention/shared-types/mtn/presetFeeds';
import { parseFeedDescriptor } from '@mention/shared-types/mtn/feedDescriptor';
import type { FeedType } from '@mention/shared-types/feed';
import { Tabs, TabsTrigger } from '@oxy.so/bloom/tabs';
import { SEO } from '@/components/SEO';
import { siteStructuredData } from '@mention/shared-types/seo';
import { INSTANCE_LOGO_URL, INSTANCE_NAME, WEB_BASE_URL } from '@/config';
import { useAuth } from '@oxy.so/services/ui/client';

/**
 * The site's own identity (site name and logo in search results). The
 * backend's homepage carries the same; this head replaces it once it loads.
 */
const SITE_STRUCTURED_DATA = siteStructuredData({
  origin: WEB_BASE_URL.replace(/\/$/, ''),
  name: INSTANCE_NAME,
  logoUrl: INSTANCE_LOGO_URL || undefined,
});

const IS_WEB = Platform.OS === 'web';
const HomeStories = lazy(() => import('@/components/Stories/HomeStories'));

type HomeTab = string;

/**
 * A resolved home tab derived from a pinned {@link SavedFeed}. `descriptor` tabs
 * render an inline `<Feed>`; `custom` tabs render the engine timeline.
 *
 * `custom` cannot be folded into `descriptor`: `FeedType` and
 * `FeedDescriptorSource` are two overlapping unions, and the `source as FeedType`
 * cast below type-checks for a source that is not a feed type at all — producing
 * a tab that fetches nothing, at runtime, with no error. A custom feed is scoped
 * by a FILTER, so it takes its own shape.
 */
type HomeTabModel =
  | { key: string; label: string; kind: 'descriptor'; type: FeedType }
  | { key: string; label: string; kind: 'custom'; feedId: string };

/** What the home screen shows before a signed-in layout has loaded. */
const FOR_YOU_TAB: HomeTabModel = {
  key: 'for_you',
  label: '',
  kind: 'descriptor',
  type: 'for_you',
};

const HomeScreen: React.FC = () => {
  const router = useRouter();
  const { t } = useTranslation();
  const { isAuthResolved, canUsePrivateApi, user } = useAuth();
  const canPost = useCanPost();
  const [requestedTab, setActiveTab] = useState<HomeTab>('for_you');
  const tabsOpen = useHomeFeedTabsOpen();
  const [storiesHeight, setStoriesHeight] = useState(0);
  const tabsId = useId();
  // The home tabs ARE the viewer's server-persisted pinned feeds (server order),
  // so pinning in the feeds screen updates the tab bar cross-device. Anonymous
  // viewers get the read-only default (For You).
  // Pinned custom feeds carry only a descriptor; their titles ride along on
  // the same preferences response.
  const { pinnedFeeds, customFeedTitles } = useFeedPreferences();

  const presetById = useMemo(() => new Map(PRESET_FEEDS.map((p) => [p.id, p])), []);

  const homeTabs = useMemo<HomeTabModel[]>(() => {
    return pinnedFeeds
      .filter((sf) => {
        // Belt-and-suspenders: hide viewer-relative presets + custom feeds
        // for anonymous viewers (the hook's anon default already excludes them).
        if (canUsePrivateApi) return true;
        const preset = presetById.get(sf.key);
        return preset ? !preset.requiresAuth : false;
      })
      .map((sf): HomeTabModel => {
        const { source, params } = parseFeedDescriptor(sf.descriptor);
        if (source === 'custom') {
          const feedId = params[0] ?? '';
          return {
            key: sf.key,
            kind: 'custom',
            feedId,
            label: customFeedTitles[feedId] || t('feeds.untitled', { defaultValue: 'Feed' }),
          };
        }
        const preset = presetById.get(sf.key);
        return {
          key: sf.key,
          kind: 'descriptor',
          type: source as FeedType,
          label: preset ? t(preset.labelKey) : sf.descriptor,
        };
      });
  }, [pinnedFeeds, canUsePrivateApi, presetById, customFeedTitles, t]);

  // The strip and the feed must agree on the very first paint after unpinning.
  // Keep a restoring session's selection while the list is still loading.
  const currentTab = homeTabs.find((tab) => tab.key === requestedTab) ?? homeTabs[0] ?? FOR_YOU_TAB;
  const activeTab = currentTab.key;
  if (isAuthResolved && homeTabs.length > 0 && requestedTab !== activeTab) {
    setActiveTab(activeTab);
  }

  // Reselecting the screen at its top reloads the tab in front only: a retained
  // tab does not reload behind the reader, or again when it is shown.
  const progress = useSharedValue(0);
  const [refreshing, setRefreshing] = useState(false);
  const refreshIndicator = useMemo(
    () => ({ progress, onLoadingChange: setRefreshing }),
    [progress],
  );
  const [reloadKeys, setReloadKeys] = useState<Readonly<Record<string, number>>>({});
  const client = useQueryClient();
  const reader = canUsePrivateApi ? user?.id : undefined;
  const refreshStories = useCallback(async () => {
    if (reader) {
      await client.refetchQueries(
        { queryKey: viewerQueryKeys.storyTray(reader), type: 'active' },
        { cancelRefetch: false },
      );
    }
  }, [client, reader]);
  const reloadCurrentTab = () => {
    setReloadKeys((keys) => ({ ...keys, [currentTab.key]: (keys[currentTab.key] ?? 0) + 1 }));
    void refreshStories();
  };
  const reloadKeyFor = (key: string) => reloadKeys[key] ?? 0;

  // Every tab the reader has opened stays mounted, hidden and frozen behind
  // `<Activity>` (its effects — scroll listeners, live updates, observers —
  // are torn down while hidden), so switching back shows its rows and scroll
  // position at once instead of rebuilding the whole list.
  const [visitedTabs, setVisitedTabs] = useState<readonly string[]>([currentTab.key]);
  if (!visitedTabs.includes(currentTab.key)) {
    setVisitedTabs([...visitedTabs, currentTab.key]);
  }
  const mountedTabs = visitedTabs
    .map((key) => (key === currentTab.key ? currentTab : homeTabs.find((x) => x.key === key)))
    .filter((tab): tab is HomeTabModel => Boolean(tab));

  // Feeds that render in both the anon and authed branches (for_you, …) must
  // remount when the auth identity flips so their mount-time fetch re-runs
  // against the now-ready token. Without an identity-scoped key, React
  // reconciles the same element across the anon→authed transition and the feed
  // stays stuck on anonymous (or empty) content. This is the belt-and-suspenders
  // guarantee alongside the auth-keyed initial-fetch effect inside useFeedState.
  const feedIdentity = canUsePrivateApi && user?.id ? user.id : 'anon';
  const composeProps =
    canUsePrivateApi && canPost
      ? { showComposeButton: true, onComposePress: () => router.push('/compose') }
      : {};

  const feedStrip = (inFront: boolean) => (
    <Collapsible
      open={tabsOpen}
      nativeID={inFront ? tabsId : undefined}
      testID={inFront ? 'mention-home-feed-tabs' : undefined}
    >
      <Tabs
        value={activeTab}
        onValueChange={setActiveTab}
        pressOpenTab="reselect"
        variant="underline"
        style={{ height: 38 }}
      >
        {homeTabs.map((tab) => (
          <TabsTrigger
            key={tab.key}
            value={tab.key}
            label={tab.label}
            style={{
              height: 38,
              minWidth: 76,
              paddingLeft: 12,
              paddingRight: 12,
              paddingTop: 0,
              paddingBottom: 0,
            }}
            textStyle={{
              fontSize: 15,
              lineHeight: 18,
              fontWeight: activeTab === tab.key ? '700' : '500',
            }}
          />
        ))}
      </Tabs>
    </Collapsible>
  );

  const stories = reader ? (
    <Suspense fallback={null}>
      <HomeStories key={reader} viewer={reader} />
    </Suspense>
  ) : null;

  // Web sticks to the document, beyond the virtual list header's bounds.
  // Native delegates the measured top inset to the list, even while signed out.
  // A sibling of the list would start underneath the floating page header.
  const homeHeader = (inFront: boolean) => ({
    onRefresh: reader ? refreshStories : undefined,
    ...(!IS_WEB && {
      listHeaderComponent: stories ? (
        <View onLayout={({ nativeEvent }) => setStoriesHeight(nativeEvent.layout.height)}>
          {stories}
        </View>
      ) : undefined,
      listStickyHeaderComponent: (
        <StickySection offset={reader ? storiesHeight : 0}>{feedStrip(inFront)}</StickySection>
      ),
      listLeadingComponent: composeProps.showComposeButton ? (
        <FeedHeader {...composeProps} />
      ) : undefined,
    }),
  });

  const renderTabFeed = (tab: HomeTabModel) =>
    tab.kind === 'custom' ? (
      <Feed
        key={`custom-${tab.feedId}-${feedIdentity}`}
        type="custom"
        filters={{ customFeedId: tab.feedId }}
        reloadKey={reloadKeyFor(tab.key)}
        refreshIndicator={tab.key === currentTab.key ? refreshIndicator : undefined}
        {...composeProps}
        {...homeHeader(tab.key === currentTab.key)}
      />
    ) : (
      <Feed
        key={`${tab.type}-${feedIdentity}`}
        type={tab.type}
        reloadKey={reloadKeyFor(tab.key)}
        refreshIndicator={tab.key === currentTab.key ? refreshIndicator : undefined}
        {...composeProps}
        {...homeHeader(tab.key === currentTab.key)}
      />
    );

  return (
    <>
      <SEO
        robots="index,follow"
        title={t('seo.home.title')}
        description={t('seo.home.description')}
        jsonLd={SITE_STRUCTURED_DATA}
      />
      <HeaderDockProvider>
        <Screen
          reselect={{ refresh: reloadCurrentTab }}
          scroll="auto"
          scrollRestorationKey={IS_WEB ? `home:${feedIdentity}:${activeTab}` : undefined}
          header={
            <MentionHomeHeader
              refreshing={refreshing}
              progress={progress}
              tabsId={tabsId}
              tabsOpen={tabsOpen}
              onToggleTabs={toggleHomeFeedTabs}
              onRefresh={reloadCurrentTab}
            />
          }
        >
          {IS_WEB && stories}
          {IS_WEB && <StickySection>{feedStrip(true)}</StickySection>}
          {mountedTabs.map((tab) => (
            <Activity key={tab.key} mode={tab.key === currentTab.key ? 'visible' : 'hidden'}>
              {renderTabFeed(tab)}
            </Activity>
          ))}
        </Screen>
      </HeaderDockProvider>
    </>
  );
};

export default HomeScreen;
