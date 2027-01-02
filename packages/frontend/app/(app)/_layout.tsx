import { webUrl } from '@/utils/webUrl';
import { useWindowWidthClass } from '@oxy.so/bloom/hooks';
import { useBottomPromoFits } from '@oxy.so/bloom/bottom-promo';
import { GetTheAppQR, useGetTheAppRoom } from '@oxy.so/bloom/get-the-app';
import { PostReplyNavigationContext } from '@/components/Post/PostReplyNavigationContext';
import { DeckHomeEntry } from '@/components/deck/DeckHomeEntry';
import { useDeckSync } from '@/components/deck/useDeckSync';
import { DeckAddPanel } from '@/components/deck/DeckAddPanel';
import { useDeckSettings, deckRouteForSource } from '@/components/deck/deckSettings';
import { isDefaultLeadingDeckPanel } from '@/components/deck/deckEntry';
import { useLayoutEffect } from 'react';
import { Platform, StyleSheet, View } from 'react-native';
import { ExperimentalStack, Slot, usePathname } from 'expo-router';
import { useTranslation } from 'react-i18next';

import { useCanPost } from '@/hooks/useCanPost';
import { useAuth } from '@oxy.so/services/ui/client';
import { ConnectionStatusToasts } from '@oxy.so/bloom/connection-status';
import {
  AppShell,
  type AppShellPanelDefinition,
  type PanelNavigationState,
} from '@oxy.so/bloom/app-shell';
import { RiQuillPenLine } from '@oxy.so/bloom/icons/RiQuillPenLine';
import { useTabPager } from '@oxy.so/bloom/tab-pager';
import { DeckColumn, DeckColumnHeaderActions } from '@/components/deck/DeckColumn';
import { useDeckAvailable } from '@/components/deck/useDeckAvailable';
import { registerPanelSurface } from '@/components/shell/panelSurface';
import { bottomBarContent } from '@/components/shell/bottomBarRoutes';
import { CompactTabsContext } from '@/components/shell/CompactTabsContext';

import { stackSceneLayout } from '@oxy.so/bloom/panel-routing/expo-router';
import KeyboardShortcutsModal from '@/components/KeyboardShortcutsModal';
import RegisterPush from '@/components/RegisterPushToken';
import { PushNotificationOpener } from '@/components/PushNotificationOpener';
import { AppIconBadge } from '@/components/AppIconBadge';
import { RealtimePostsBridge } from '@/components/RealtimePostsBridge';
import { RealtimeNotificationsBridge } from '@/components/RealtimeNotificationsBridge';
import { PublicRealtimeBridge } from '@/components/PublicRealtimeBridge';
import { RightBar } from '@/components/RightBar';
import { VideoSuggestions } from '@/components/videos/VideoSuggestions';
import { WatchBrowseRail, WatchPlaybackProvider } from '@/components/videos/WatchPlayerSurface';
import { WATCH_RAIL_FROM, watchRoute, watchShell } from '@/components/watch/watchRoutes';
import { useWatchPlayerHasRail } from '@/components/watch/watchFilmIds';
import { useMentionSidebar } from '@/components/navigation/useMentionSidebar';
import { SignInBanner } from '@/components/SignInBanner';
import { WelcomeRedirectGate } from '@/components/WelcomeRedirectGate';
import { isWelcomePath } from '@/components/welcome/welcomeRoute';
import { feedColumns, useContextColumnAvailable } from '@/components/shell/feedColumns';
import { WELCOME_PANEL, welcomePanels } from '@/components/welcome/welcomePanels';
import { BootMilestone } from '@/components/BootMilestone';
import { reportBoundaryError } from '@/components/AppRootErrorBoundary';
import { usePostEngagementPanels } from '@/components/Post/postEngagementPanels';
import { postEngagementGroup } from '@/components/Post/postEngagementGroup';

import { useKeyboardShortcuts } from '@/hooks/useKeyboardShortcuts';

const IS_WEB = Platform.OS === 'web';

function KeyboardShortcutsHost() {
  const { showHelpModal, setShowHelpModal } = useKeyboardShortcuts();
  return <KeyboardShortcutsModal visible={showHelpModal} onClose={() => setShowHelpModal(false)} />;
}

/** From this window width the corner clears the context panel: one threshold, `useWindowWidthClass`. */
const QR_BESIDE_RAIL = [1640];

export default function AppLayout() {
  const { t } = useTranslation();
  useDeckSync();
  const sidebar = useMentionSidebar();
  const { selectTab } = useTabPager();
  const activeDeckPanel = useDeckSettings((state) => state.activePanel);
  const deckRevealPanel = useDeckSettings((state) => state.revealPanel);
  const deckViewer = useDeckSettings((state) => state.viewer);
  const deckRestorationEpoch = useDeckSettings((state) => state.restorationEpoch);
  const deckOrder = useDeckSettings((state) => state.order);
  const deckPanels = useDeckSettings((state) => state.panels);
  const updateDeckPanel = useDeckSettings((state) => state.updatePanel);
  const deckEnabled = useDeckSettings((state) => state.deckEnabled);
  const hasDefaultLeadingPanel = useDeckSettings(isDefaultLeadingDeckPanel);
  const canPost = useCanPost();
  const { user, isAuthenticated, isAuthResolved } = useAuth();
  const pathname = usePathname();
  const deckAvailable = useDeckAvailable();
  const webWelcome = IS_WEB && isWelcomePath(pathname);
  const contextAvailable = useContextColumnAvailable();
  const splitWelcome = webWelcome && contextAvailable;
  const engagementViewer = user?.id ? `user:${user.id}` : 'anonymous';
  const engagementState = usePostEngagementPanels();
  useLayoutEffect(() => {
    if (isAuthResolved) usePostEngagementPanels.getState().activate(engagementViewer);
  }, [engagementViewer, isAuthResolved]);
  useLayoutEffect(() => {
    if (isAuthResolved) {
      usePostEngagementPanels
        .getState()
        .retainHosts(engagementViewer, engagementState.generation, [
          'main',
          ...deckOrder.filter((id) => deckPanels[id]),
        ]);
    }
  }, [engagementViewer, engagementState.generation, isAuthResolved, deckOrder, deckPanels]);
  useLayoutEffect(
    () => () => {
      usePostEngagementPanels
        .getState()
        .retainHosts(engagementViewer, engagementState.generation, []);
    },
    [engagementViewer, engagementState.generation],
  );
  const withEngagement = (
    host: AppShellPanelDefinition,
    documentWhenAlone = false,
    videoRoute = false,
  ) => {
    const entry =
      isAuthResolved && engagementState.viewer === engagementViewer
        ? engagementState.panels[host.id]
        : undefined;
    return postEngagementGroup(
      host,
      entry,
      () =>
        usePostEngagementPanels
          .getState()
          .close(engagementViewer, engagementState.generation, host.id),
      () =>
        entry &&
        usePostEngagementPanels
          .getState()
          .dismissFloating(
            engagementViewer,
            engagementState.generation,
            host.id,
            entry.destination,
          ),
      () => {
        if (entry) {
          usePostEngagementPanels
            .getState()
            .completeClose(
              engagementViewer,
              engagementState.generation,
              host.id,
              entry.destination,
            );
        }
      },
      videoRoute || entry?.destination.kind === 'replies'
        ? t('videos.replies')
        : entry?.destination.kind === 'insights'
          ? t('insights.post.title')
          : entry?.destination.kind === 'reposts'
            ? t('post.repostsTitle', { defaultValue: 'Reposts' })
            : t('post.likesTitle', { defaultValue: 'Likes' }),
      reportBoundaryError,
      documentWhenAlone,
      videoRoute,
    );
  };
  const watch = watchRoute(pathname);
  const onVideosRoute = pathname === '/clips' || watch === 'clips';
  const onWatchRoute = watch === 'detail';
  const watchHasRail = useWatchPlayerHasRail(pathname);
  const mainEngagement =
    isAuthResolved && engagementState.viewer === engagementViewer
      ? engagementState.panels.main
      : undefined;
  const videoEngagementOpen =
    onVideosRoute && mainEngagement?.destination.route === '/clips' && mainEngagement.isOpen;
  const deckOpen = !webWelcome && (pathname === '/deck' || deckEnabled) && deckAvailable;
  // Catalogues and films take every track. A posted video fills the same
  // window but keeps the suggestions column when there is room for it.
  const watchLayout = watchShell(watch, watchHasRail, deckOpen);
  const wideWatch = Boolean(watchLayout);
  const expandedWatch = wideWatch && !watchHasRail;
  const firstDeckId = deckOrder[0];
  const onInsightsRoute =
    pathname === '/insights' ||
    pathname === '/insights/weekly_recap' ||
    /^\/c\/[^/]+\/insights$/.test(pathname);

  // Same center content on both platforms; only the host differs. WEB uses <Slot/>
  // so the route flows in document scroll (the BODY is the scroller) and sticky
  // works — a <Stack>'s viewport-clamped scene would break document scroll + sticky.
  // NATIVE uses Expo Router's predictive-back-aware stack. The standard Stack
  // cannot consume Android's predictive callback and lets the Activity close;
  // all native stacks must use ExperimentalStack together on Android.
  const centerContent = (
    <>
      {IS_WEB ? (
        <DeckHomeEntry>
          <Slot />
        </DeckHomeEntry>
      ) : (
        <ExperimentalStack screenOptions={{ headerShown: false }} screenLayout={stackSceneLayout}>
          {/* The five root tabs, as ONE stack screen. Everything else in this
              group is pushed over them, which is what keeps the tabs alive
              underneath a post or a settings page and what makes Back return to
              the tab the reader came from.

              This entry replaces the one `videos` used to have. That entry
              existed so the reels screen would mount OVER the feed rather than
              replacing it: a flying video is one surface handed from origin to
              destination, so the destination must exist while the origin is
              still there, and a screen swap would unmount the feed first and
              leave the flight nothing to hand over from. Inside the tabs both
              screens are simply mounted at once, permanently — the property is
              now structural instead of a stack-attachment detail. */}
          <ExperimentalStack.Screen name="(tabs)" />
          <ExperimentalStack.Screen name="compose" />
          <ExperimentalStack.Screen name="chat/index" />
          <ExperimentalStack.Screen name="chat/[id]" />
          <ExperimentalStack.Screen name="chat/ch/[handle]" />
          <ExperimentalStack.Screen name="watch/index" />
          <ExperimentalStack.Screen name="watch/films" />
          <ExperimentalStack.Screen name="watch/documentaries" />
          <ExperimentalStack.Screen name="watch/series" />
          <ExperimentalStack.Screen name="watch/videos" />
          <ExperimentalStack.Screen name="watch/clips" />
          <ExperimentalStack.Screen name="watch/peliculas" />
          <ExperimentalStack.Screen name="watch/documentales" />
          <ExperimentalStack.Screen name="watch/[id]" />
          <ExperimentalStack.Screen name="watch/[id]/[mediaIndex]" />
          <ExperimentalStack.Screen name="playlist/[id]" />
          <ExperimentalStack.Screen name="video-upload" />
          <ExperimentalStack.Screen name="p/[id]/reposts" />
          <ExperimentalStack.Screen name="p/[id]/boost" />
        </ExperimentalStack>
      )}
    </>
  );

  // The shell draws its navigation from Mention's destinations
  // (`MentionNavigation`); the anonymous invitation belongs to the main panel's
  // Bloom footer. Which of them shows follows the route and the session; Bloom hides
  // both under the keyboard.
  const promoFits = useBottomPromoFits();
  const bottomContent = bottomBarContent({ pathname, isAuthenticated, isAuthResolved, promoFits });
  const appRoom = useGetTheAppRoom(true);
  const showDownload =
    appRoom > 0 && bottomContent === 'sign-in' && !wideWatch && !deckOpen && !onInsightsRoute;
  // Bloom floats the code in the window's corner. Only a window with a margin
  // beside the context panel has room for it there; in a narrower one it covered
  // the panel's own names, so it takes its place at the panel's end instead.
  const downloadFloats = useWindowWidthClass(QR_BESIDE_RAIL) > 0;
  const download = (
    <GetTheAppQR
      link={webUrl('/app')}
      label={t('getTheApp.scan')}
      title={t('getTheApp.title')}
      wideOnly
    />
  );
  const ownsMainReplyNavigation =
    isAuthenticated && canPost && !deckOpen && /^\/p\/[^/]+$/.test(pathname);
  const compactTabs = bottomContent === 'tabs' && !ownsMainReplyNavigation;

  const page: AppShellPanelDefinition = {
    id: 'main',
    role: 'main',
    visible: true,
    // A screen that throws fails inside its panel, never the whole app;
    // navigating to another route recovers it.
    errorBoundary: { resetKey: pathname, onError: reportBoundaryError },
    // The Expo child navigator keeps the same host across every layout mode,
    // including the Deck entry link that opens the home route.
    keepMounted: true,
    bottomBar: bottomContent === 'sign-in' ? <SignInBanner /> : undefined,
    bottomBarPlacement: 'overlay',
    width: wideWatch ? undefined : deckOpen ? 390 : videoEngagementOpen ? 978 : 620,
    minWidth: deckOpen ? 390 : 0,
    maxWidth: deckOpen ? 390 : undefined,
    resizable: false,
    content: (
      <>
        <View style={StyleSheet.absoluteFill} pointerEvents="box-none" ref={registerPanelSurface} />
        <CompactTabsContext.Provider value={compactTabs}>
          {centerContent}
        </CompactTabsContext.Provider>
      </>
    ),
  };
  const mediaRail = onWatchRoute || onVideosRoute;
  const rail: AppShellPanelDefinition = {
    id: 'context',
    role: 'context',
    visible: !deckOpen && !videoEngagementOpen,
    keepMounted: onVideosRoute,
    errorBoundary: { onError: reportBoundaryError },
    sticky: true,
    width: mediaRail ? feedColumns.mediaWidth : feedColumns.width,
    hideBelow: WATCH_RAIL_FROM,
    appearance: 'plain',
    chrome: 'none',
    scroll: 'content',
    content: mediaRail ? (
      <VideoSuggestions watch={onWatchRoute} />
    ) : (
      <WatchBrowseRail>
        <RightBar footer={showDownload && !downloadFloats ? download : undefined} />
      </WatchBrowseRail>
    ),
  };

  const pagePanels = webWelcome
    ? welcomePanels(page, splitWelcome, withEngagement)
    : [withEngagement(page, IS_WEB && !deckOpen, onVideosRoute), rail];

  // The app-shell contexts this subtree reads (video playback,
  // navigation) are mounted by <AppShellProviders>
  // up in `components/providers/AppProviders.tsx`. They CANNOT live here: bottom
  // sheets and bloom's native portal outlet render their content above this
  // route, so anything mounted at this depth is invisible to them.
  return (
    <WatchPlaybackProvider pathname={pathname}>
      {/* Connection loss shows as a Bloom toast — see @oxy.so/bloom/connection-status.
          It replaced an app-local banner that pushed the whole screen down. */}
      <ConnectionStatusToasts />
      <RealtimePostsBridge />
      <RealtimeNotificationsBridge />
      {/* Ungated on purpose: the public socket is what makes trending realtime
          for signed-out visitors, who cannot connect to the two above at all. */}
      <PublicRealtimeBridge />
      <PostReplyNavigationContext.Provider value={ownsMainReplyNavigation}>
        <AppShell
          testID="mention-shell"
          layout={deckOpen ? 'deck' : 'feed'}
          {...watchLayout}
          presentation="framed"
          drawer="reveal"
          drawerPreload
          sidebar={wideWatch ? { ...sidebar, selected: 'watch' } : sidebar}
          corner={
            showDownload && downloadFloats ? { reserve: appRoom, content: download } : undefined
          }
          // The sidebar's compose row and the bar's FAB: the composer page.
          primaryAction={
            canPost
              ? {
                  icon: RiQuillPenLine,
                  accessibilityLabel: t('sidebar.compose'),
                  onPress: () => selectTab('write'),
                }
              : undefined
          }
          header={null}
          gutter={feedColumns.gutter}
          bottomBar={compactTabs ? undefined : null}
          bottomBarVisibility="compact"
          // Native content scrolls under the floating bar (Bloom's scrollers pad
          // their end clear of it); the web document reserves it, except under
          // the full-bleed camera.
          reserveBottomBarSpace={
            IS_WEB && !webWelcome && pathname !== '/camera' && !ownsMainReplyNavigation
          }
          panelLayout={{
            flow: webWelcome ? 'bounded' : undefined,
            onPanelOrderChange: deckOpen
              ? (order) => {
                  const current = useDeckSettings.getState();
                  if (
                    current.viewer === deckViewer &&
                    current.restorationEpoch === deckRestorationEpoch
                  )
                    current.reorderPanels(order);
                }
              : undefined,
            revealPanel: deckOpen ? deckRevealPanel : undefined,
            trailingAction: deckOpen ? <DeckAddPanel /> : undefined,
            widths: Object.fromEntries(
              Object.entries(deckPanels).map(([id, panel]) => [id, panel.width]),
            ),
            // The media suggestions use an edge-to-edge rail.
            gap: !deckOpen && mediaRail ? 0 : undefined,
            activePanel: webWelcome
              ? WELCOME_PANEL
              : deckOpen &&
                  activeDeckPanel &&
                  !(hasDefaultLeadingPanel && activeDeckPanel === firstDeckId)
                ? activeDeckPanel
                : 'main',
            expandedPanel: !deckOpen && (onInsightsRoute || expandedWatch) ? 'main' : undefined,
            panels: [
              ...pagePanels,
              ...deckOrder
                .filter((id) => deckPanels[id])
                .map((id) => {
                  const panel = deckPanels[id];
                  return withEngagement(
                    {
                      id,
                      role: 'main',
                      visible: deckOpen && !(hasDefaultLeadingPanel && id === firstDeckId),
                      errorBoundary: { onError: reportBoundaryError },
                      width: panel.width,
                      appearance: panel.appearance,
                      colorPreset: panel.colorPreset,
                      minWidth: 300,
                      maxWidth: 620,
                      resizable: panel.resizable,
                      onWidthChange: (width) => {
                        const current = useDeckSettings.getState();
                        if (
                          current.viewer === deckViewer &&
                          current.restorationEpoch === deckRestorationEpoch
                        )
                          updateDeckPanel(id, { width });
                      },
                      reorderable: true,
                      reorderLabel: t(`deck.sources.${panel.source}`),
                      scroll: 'content' as const,
                      headerActions: <DeckColumnHeaderActions panelId={id} />,
                      navigation: {
                        initialEntries: [{ key: 'root', ...deckRouteForSource(panel.source) }],
                        state: panel.navigation ?? {
                          entries: [{ key: 'root', ...deckRouteForSource(panel.source) }],
                          index: 0,
                        },
                        scrollRestoration: {
                          scopeKey: `${deckViewer}:${deckRestorationEpoch}`,
                          initialSnapshot: panel.scrollOffsets,
                          onSnapshotChange: (scrollOffsets: Readonly<Record<string, number>>) => {
                            const current = useDeckSettings.getState();
                            if (
                              current.viewer === deckViewer &&
                              current.restorationEpoch === deckRestorationEpoch
                            )
                              updateDeckPanel(id, { scrollOffsets: { ...scrollOffsets } });
                          },
                        },
                        onNavigationChange: (navigation: PanelNavigationState) => {
                          const current = useDeckSettings.getState();
                          if (
                            current.viewer === deckViewer &&
                            current.restorationEpoch === deckRestorationEpoch
                          )
                            updateDeckPanel(id, { navigation });
                        },
                        render: () => <DeckColumn panelId={id} />,
                      },
                    },
                    false,
                    (
                      panel.navigation?.entries[panel.navigation.index]?.name ??
                      deckRouteForSource(panel.source).name
                    ).split(/[?#]/)[0] === '/clips',
                  );
                }),
            ],
          }}
        />
      </PostReplyNavigationContext.Provider>
      <RegisterPush />
      <PushNotificationOpener />
      <AppIconBadge />
      <BootMilestone name="route-mounted" />
      <WelcomeRedirectGate />
      {Platform.OS === 'web' && <KeyboardShortcutsHost />}
    </WatchPlaybackProvider>
  );
}
