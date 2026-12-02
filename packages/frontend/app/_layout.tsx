// Import Reanimated early so it initializes before other modules.
import 'react-native-reanimated';
import { enableFreeze } from 'react-native-screens';
import { registerChunkErrorRecovery } from '@/lib/chunkReload';
import NetInfo from '@react-native-community/netinfo';
import { focusManager, onlineManager } from '@tanstack/react-query';
import { preventNativeSplashAutoHide } from '@oxy.so/expo-splash';
import { type ComponentType, type ReactNode, useEffect, useState } from 'react';
import { AppState, Platform, type AppStateStatus } from 'react-native';
import { BloomProvider } from '@oxy.so/bloom/provider';
import { BloomNativeWindTheme } from '@/components/BloomNativeWindTheme';
import { AVATAR_RUNTIME_REVISION } from '@oxy.so/bloom-avatar-native/runtime-revision';
import { expoRouterScrollAdapter } from '@oxy.so/bloom/scroll/expo-router';
import { useBackWithFallback } from '@oxy.so/bloom/panel-routing/expo-router';
import { APP_DEFAULT_COLOR_PRESET } from '@/lib/colorEntitlement';

// Components
import AppSplashScreen from '@/components/AppSplashScreen';
import { NativeSplashRelease } from '@/components/NativeSplashRelease';
import { NotificationPermissionGate } from '@oxy.so/bloom/notifications';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { notificationPermission } from '@/utils/notifications';
import { STORAGE_KEYS } from '@/lib/constants';
import { SEOHandoff } from '@/components/SEOHandoff';
import { PwaHead } from '@/components/PwaHead';
import { AppProviders } from '@/components/providers/AppProviders';
import { MentionAskProvider, useMentionAskBridge } from '@/context/MentionAskProvider';
import { MentionSettingsProvider } from '@/components/settings/MentionSettingsProvider';
import { AuthRouter } from '@/components/providers/AuthRouter.bloom';
import { OverlayInertBoundary, PortalOutlet, PortalProvider } from '@oxy.so/bloom/portal';
import { MediaFlightLayer } from '@oxy.so/bloom/media-flight';

// Hooks
import { useAppLanguage } from '@/hooks/useAppLanguage';
import { useRouteThemeMode } from '@/components/navigation/useRouteThemeMode';

// Services & Utils
import { oxyServices } from '@/lib/oxyServices';
import { queryClient } from '@/lib/queryClient';
import { MEDIA_VARIANT_AVATAR } from '@mention/shared-types/post';
import { AppInitializer } from '@/lib/appInitializer';
import { logger } from '@oxy.so/core/logger';
import { configureAppLogging } from '@/lib/logging';
import {
  BLOOM_THEME_PERSIST_KEY,
  BLOOM_THEME_STORAGE,
  THEME_PREPAINT,
} from '@/lib/themePersistence';
import { registerSocketBfcacheRelease } from '@/lib/socketBfcache';
import { initializeWebTelemetry } from '@/lib/webTelemetry';
import { registerPendingDocuments } from '@/stores/pendingDocuments';
import { installTrafficTransport } from '@/lib/trafficTransport';
import { startHomeFeedBootRead } from '@/lib/bootFeedRead';
import { SMOKE_SCREEN } from '@/config';

// Styles
import '../global.css';
import { toElement } from '@oxy.so/bloom-language/core';

// Install the app's level + scrubbing sink on the shared SDK logger before any
// route can emit a line.
configureAppLogging();

// The home feed's first page leaves now, not once the whole cold boot has
// rendered down to the feed; the feed takes it only for the viewer it was read
// as (see the module).
startHomeFeedBootRead();

// Freeze blurred screens so their state and scroll position survive navigation,
// and register web chunk recovery before the first route can lazy-load.
enableFreeze(true);
registerChunkErrorRecovery();

// Anonymous traffic reports (#2371) reach the API through this; each one still
// waits on the device's analytics consent (`lib/analyticsConsent.ts`).
installTrafficTransport();

// A store smoke screen (`components/bench/Bd12p2479SmokeEntry`). The flag is compared inline so a build
// without it folds the `require` away, and its screen with it. The screen holds the app's routes
// (`children`) until it is dismissed, so the feed's avatars are not presence readers during the run.
const SmokeEntry: ComponentType<{ children?: ReactNode }> | null =
  process.env.EXPO_PUBLIC_SMOKE === 'bd12p2479'
    ? require('../components/bench/Bd12p2479SmokeEntry').Bd12p2479SmokeEntry
    : null;

// NATIVE ONLY: hold the OS splash until the route tree has laid out — released by
// <NativeSplashRelease> below, its only owner — making the held OS splash the single
// native splash; the custom <AppSplashScreen> overlay is web-only. No-op on web.
preventNativeSplashAutoHide();

// Resolve file IDs → download URLs for Bloom's useImageResolver(). Honors the
// rendition `variant` a caller forwards. This resolver is AVATAR-ONLY in practice
// — its only consumers are Bloom's <Avatar>/<AvatarGroup> and <ZoomableAvatar>
// (post media, banners and link previews resolve through their own dedicated
// SDK paths). When a caller omits `variant`, default to the 128px
// square `avatar` crop (MEDIA_VARIANT_AVATAR) so bare-id avatars stay light.
// Larger avatars (profile header, settings) request an explicit heavier variant
// at their call site rather than relying on this default, so they are never
// shrunk here. NOTE: Bloom's <Avatar> supplies its own `variant` default, so most
// small avatars must ALSO pass an explicit variant={MEDIA_VARIANT_AVATAR} — this
// default only covers direct useImageResolver callers that omit it.
function resolveImageSource(fileId: string, variant?: string): string | undefined {
  return fileId ? oxyServices.assets.renderUrl(fileId, variant ?? MEDIA_VARIANT_AVATAR) : undefined;
}

export default function RootLayout() {
  const { askRef: aliaRef, openAlia } = useMentionAskBridge();
  // State
  const [appIsReady, setAppIsReady] = useState(false);
  // Every route screen's header offers Back: through the history, or Home when
  // a deep link left none.
  const back = useBackWithFallback('/');
  // Bloom's own strings and dates (pickers, chevrons, …) follow the app's
  // language, not the device's.
  const language = useAppLanguage();
  const modeOverride = useRouteThemeMode();

  useEffect(() => initializeWebTelemetry(), []);

  // Release the realtime sockets while the browser holds this document in its
  // back/forward cache — an open WebSocket makes the page ineligible, which is
  // what turns a cross-document Back into a full app reload.
  useEffect(() => registerSocketBfcacheRelease(), []);
  // Link cards Clarity had not finished when a post was read arrive on their own.
  useEffect(() => registerPendingDocuments(), []);

  // React Query managers - setup once on mount
  useEffect(() => {
    // Online means "has a network", never NetInfo's reachability probe. On
    // native that probe fetches a Google URL; where it is blocked, slow or
    // behind a captive portal it reports unreachable, and React Query's
    // `networkMode: 'online'` would pause every query — feed modules and
    // who-to-follow stay on skeletons forever while Mention's own API is
    // perfectly reachable. A request that really cannot get through fails and
    // retries on its own. `null` (not yet known) counts as connected.
    const unsubscribeNetInfo = NetInfo.addEventListener((state) => {
      onlineManager.setOnline(state.isConnected !== false);
    });

    const onAppStateChange = (status: AppStateStatus) => {
      focusManager.setFocused(status === 'active');
    };
    const appStateSub = AppState.addEventListener('change', onAppStateChange);

    return () => {
      unsubscribeNetInfo();
      appStateSub.remove();
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    void AppInitializer.initializeApp(true).then((result) => {
      if (!result.success) {
        logger.error('App initialization failed', result.error);
      }
      if (!cancelled) setAppIsReady(true);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  // Housekeeping nobody waits on starts only after the route tree is released. The
  // native splash is NOT hidden here: readiness of the startup tasks says nothing
  // about whether anything has been drawn (see <NativeSplashRelease>).
  useEffect(() => {
    if (!appIsReady) return;
    AppInitializer.runDeferredMaintenance();
  }, [appIsReady]);

  return (
    <>
      {/* WEB-only: inject the PWA manifest <link> + apple/theme metas into
          document.head at runtime (installability + Web Share Target). Mounted at
          the root so it is present on every page; renders nothing. No-op on native.
          Sits OUTSIDE <BloomProvider> on purpose: the theme provider gates its
          children while fonts load, and the manifest must not wait for that. */}
      <PwaHead />
      <SEOHandoff />
      {/* The single Bloom root — theme + haptics + image resolution + scroll
          restoration + tab-bar minimize progress. Everything Bloom renders must be
          under it: on web `useScrollRestoration()` throws outside its provider, so
          a scrollable mounted beside it (a right rail, an overlay) crashes. */}
      <BloomProvider
        characterRuntimeUrl={
          Platform.OS === 'web'
            ? undefined
            : `https://alia.onl/bloom-character/releases/${AVATAR_RUNTIME_REVISION}/runtime.mjs`
        }
        scrollAdapter={expoRouterScrollAdapter}
        back={back}
        imageResolver={resolveImageSource}
        locale={language}
        defaultMode="system"
        modeOverride={modeOverride}
        defaultColorPreset={APP_DEFAULT_COLOR_PRESET}
        persistKey={BLOOM_THEME_PERSIST_KEY}
        storage={BLOOM_THEME_STORAGE}
        // The document painted this theme before any JavaScript ran
        // (`scripts/web-theme-prepaint.mjs`); the provider adopts that paint.
        prepaintTheme={THEME_PREPAINT}
        // WEB shows the custom splash while fonts load; NATIVE shows nothing here
        // because the held OS splash is already covering the screen.
        onFontsLoading={Platform.OS === 'web' ? <AppSplashScreen /> : null}
      >
        {/* Bloom styles without NativeWind; Mention's own classes still read its
            tokens. On native this publishes them (and each colour scope's) to
            NativeWind. The web reads the CSS variables Bloom writes. */}
        <BloomNativeWindTheme>
          <AppProviders oxyServices={oxyServices} queryClient={queryClient} onAskAlia={openAlia}>
            {appIsReady ? (
              <>
                {/* The smoke screen asks nothing of the device: no permission prompt. */}
                {Platform.OS !== 'web' && !SMOKE_SCREEN && (
                  <NotificationPermissionGate
                    permission={notificationPermission}
                    storage={AsyncStorage}
                    // The key the pre-Bloom gate wrote, so people who already saw it are not asked again.
                    storageKey={STORAGE_KEYS.NOTIFICATION_EDUCATION_SHOWN}
                  />
                )}
                <PortalProvider>
                  {/* Wraps the OUTLET too: the Settings modal is portalled into
                    the outlet, so its pages render there, not where the
                    modal is declared. With the outlet outside, every page that
                    reads the settings context crashed on native (#1126). */}
                  <MentionSettingsProvider>
                    {/* The app's own screens, and ONLY them: while a modal Bloom
                      surface (settings, a dialog, the media viewer) is open,
                      the boundary hides this subtree from TalkBack/VoiceOver
                      and makes it inert on web. The surfaces render at the
                      outlet below, so wrapping the outlet would hide them
                      too (#1126). */}
                    {/* Alia's one sheet for the whole app, loaded on first use. It
                      sits beside the inert boundary, not in it, and portals into
                      the outlet below. */}
                    <MentionAskProvider askRef={aliaRef}>
                      <OverlayInertBoundary>
                        {SmokeEntry ? (
                          <SmokeEntry>{toElement(AuthRouter())}</SmokeEntry>
                        ) : (
                          toElement(AuthRouter())
                        )}
                      </OverlayInertBoundary>
                    </MentionAskProvider>
                    <PortalOutlet />
                    {/* The shared media surface that carries a playing video across a
                      route change. Renders null whenever nothing is in flight, so it
                      costs nothing here and never competes with the portal outlet
                      above it. It must sit at the ROOT: a flight outlives the screen
                      that started it, which is the entire point. */}
                    <MediaFlightLayer />
                    {/* Last, so it lays out in the same commit as the first screen. */}
                    {Platform.OS !== 'web' && <NativeSplashRelease />}
                  </MentionSettingsProvider>
                </PortalProvider>
              </>
            ) : Platform.OS === 'web' ? (
              // WEB: the static splash covers initialization and unmounts the moment
              // it completes; no animation stands between readiness and the route
              // tree. Identity and cache ownership are gated below this point, by
              // `AccountSwitchReset` and `AuthRouter`. NATIVE renders null here —
              // the held OS splash is on top, so nothing underneath needs to paint.
              <AppSplashScreen />
            ) : null}
          </AppProviders>
        </BloomNativeWindTheme>
      </BloomProvider>
    </>
  );
}
