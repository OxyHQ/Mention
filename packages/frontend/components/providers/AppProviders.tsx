/**
 * AppProviders Component
 * Centralizes all provider components for better organization
 * Memoized to prevent unnecessary re-renders
 */

import type React from 'react';
import { memo, useMemo } from 'react';
import { QueryClientProvider, type QueryClient } from '@tanstack/react-query';
import { I18nextProvider } from 'react-i18next';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaProvider, initialWindowMetrics } from 'react-native-safe-area-context';
import { OxyProvider } from '@oxy.so/services/ui/client';
import { OxyOneVideo } from '@oxy.so/services/ui/one-video';
import { GemieAvatarIcon } from '@gemies/sdk/avatar';
import type { OxyServices } from '@oxy.so/core';
import { createStickersClient } from '@oxy.so/stickers';
import { StickersProvider } from '@oxy.so/stickers/react';
import { AppRootErrorBoundary } from '@/components/AppRootErrorBoundary.bloom';
import AppSplashScreen from '@/components/AppSplashScreen';
import { BootMilestone } from '@/components/BootMilestone';
import { AccountSwitchReset } from '@/components/providers/AccountSwitchReset.bloom';
import { PublicRealtimeBridge } from '@/components/PublicRealtimeBridge';
import { AccountScopeFollower } from '@/components/providers/AccountScopeFollower';
import { TermsNotice } from '@/components/providers/TermsNotice';
import { AppShellProviders } from '@/components/providers/AppShellProviders.bloom';
import { SurfaceHost } from '@oxy.so/bloom/surfaces';
import { OXY_CLIENT_ID } from '@/config';
import { resolveOxyAuthRedirectUri } from '@/utils/oxyAuthRedirectUri';
import { FediverseInfoDialogProvider } from '@/components/Fediverse/FediverseInfoDialog';
import { ChannelInfoDialogProvider } from '@/components/Channels/ChannelInfoDialog.bloom';
import { TrustInfoDialogProvider } from '@/components/Trust/TrustInfoDialog';
import { LiveFeatureHost } from '@/components/providers/LiveFeatureProviders';
import { LivePresencePoller } from '@/components/providers/LivePresencePoller';
import { LiveRoomControllerProvider } from '@/context/LiveRoomContext';
import { PostInteractionsProvider } from '@/components/Feed/postInteractions';
import { PostInteractionsBinder } from '@/components/Feed/PostInteractionsBinder';
import i18n, { setLanguage } from '@/lib/i18n';
import { DEFAULT_LANGUAGE, STORAGE_KEYS, SUPPORTED_LANGUAGES } from '@/lib/constants';
import { handleLanguageError } from '@/components/providers/handleLanguageError';
import { configureLottieWeb } from '@/lib/lottieWeb';
import { Embed, toElement } from '@oxy.so/bloom-language/core';

// Before any sticker renders: the web Lottie renderer loads from this origin.
configureLottieWeb();

// The page's own Mention origin on web (mention.earth or mention.org), so sign-in
// returns to the host it started on; the build-time constant everywhere else.
const OXY_AUTH_REDIRECT_URI = resolveOxyAuthRedirectUri();

// `AccountSwitchReset` is a `.bloom` view: drawn here as a component of its own,
// so its children and boot visual go in as embedded React elements.
function AccountSwitchResetView({
  children,
  fallback,
}: {
  children?: React.ReactNode;
  fallback: React.ReactNode;
}) {
  return toElement(AccountSwitchReset({ children: Embed(children), fallback: Embed(fallback) }));
}

interface AppProvidersProps {
  children: React.ReactNode;
  oxyServices: OxyServices;
  queryClient: QueryClient;
  onAskAlia: () => void;
}

export const AppProviders = memo(function AppProviders({
  children,
  oxyServices,
  queryClient,
  onAskAlia,
}: AppProvidersProps) {
  // One sticker client per OxyServices: it memoizes resolved stickers for the
  // life of the app and acts with this client's session.
  const stickersClient = useMemo(() => createStickersClient(oxyServices), [oxyServices]);
  return (
    <SafeAreaProvider initialMetrics={initialWindowMetrics}>
      {/* Bloom renders its children only once its fonts have loaded. */}
      <BootMilestone name="fonts-ready" />
      <GestureHandlerRootView style={{ flex: 1 }}>
        {/*
         * No KeyboardProvider here: OxyProvider mounts react-native-keyboard-controller's
         * one root provider. A second one above it took the native keyboard events,
         * so every KeyboardAvoidingView and keyboard hook under OxyProvider read a
         * closed keyboard (the composer's Post button stayed behind it).
         */}
        {/*
         * `webAuthMode="popup"` keeps the SDK off the two lanes that would
         * navigate this tab away: the silent full-page `prompt=none` restore
         * on cold boot, and the post-login hub-sync bounce. Without it a
         * signed-out cold boot on a deep route leaves the origin entirely —
         * `/explore` → `auth.oxy.so/authorize` → back — which destroys every
         * bit of in-page state before the user has done anything.
         */}
        {/*
         * `backgroundSession` is what makes the FOLLOWING home-screen widget
         * possible. That widget's WorkManager worker runs with no JS runtime —
         * often with the app process dead — so it cannot reach this session at
         * all; the SDK instead provisions a purpose-built, non-rotating
         * credential while the app runs and stores it where the widget's Kotlin
         * (`so.oxy.session.OxyBackgroundSession`) can exchange it for a short
         * access token. This prop is the whole integration: no app-local token
         * helper, no manual `Authorization`.
         *
         * It cannot create a session, only extend one the user established
         * here, and every mint is re-authorized server-side against the live
         * device session — so a sign-out or an account switch takes the widget's
         * content with it. Android-only; inert on web and iOS. The trending-posts
         * widget needs none of this (Explore answers anonymously) and is
         * unaffected either way.
         */}
        {/*
         * Mention's own React Query client, above OxyProvider: Services keeps no
         * React Query cache and mounts no QueryClientProvider. Which account the
         * cache may hold is `AccountSwitchReset`'s, below.
         */}
        <QueryClientProvider client={queryClient}>
          <OxyProvider
            onAskAlia={onAskAlia}
            documentationUrl="https://oxy.so/developers/docs/mention/"
            aliaAvatar={<GemieAvatarIcon width={32} height={32} />}
            oxyOneArtwork={<OxyOneVideo />}
            oxyServices={oxyServices}
            clientId={OXY_CLIENT_ID}
            authRedirectUri={OXY_AUTH_REDIRECT_URI}
            webAuthMode="popup"
            storageKeyPrefix="mention"
            backgroundSession
            campaignAttribution
            language={{
              legacyStorageKeys: [STORAGE_KEYS.LANGUAGE_PREFERENCE],
              supportedLocales: SUPPORTED_LANGUAGES,
              fallbackLocale: DEFAULT_LANGUAGE,
              onChange: setLanguage,
              onError: handleLanguageError,
            }}
          >
            <AccountScopeFollower />
            {/* Trends can reuse the public socket while account-specific screens remount. */}
            <PublicRealtimeBridge />
            {/*
             * The boot visual, held up for exactly as long as AccountSwitchReset
             * keeps account-dependent descendants unmounted. It must be supplied
             * HERE rather than below, because this gate is above the root
             * layout's own splash branch — anything the root renders is already
             * a descendant of it, so during the auth window the root's splash
             * cannot paint at all. It holds until the gate opens and the root
             * takes over.
             */}
            {/* Oxy's shared sticker catalogue, read through Mention's query
                client above. */}
            <StickersProvider client={stickersClient}>
              <AccountSwitchResetView fallback={<AppSplashScreen />}>
                <BootMilestone name="cache-owner-established" />
                <I18nextProvider i18n={i18n}>
                  {/*
                   * `AppShellProviders` sits ABOVE this component's own
                   * `children` and the surface host below on purpose, and moving
                   * it back down reintroduces a crash.
                   *
                   * Surfaces render content far above where its JSX was written,
                   * and React resolves context by RENDER position: Bloom's
                   * `<SurfaceHost />` renders every presented sheet beside the
                   * children below, and bloom's NATIVE portal group re-parents
                   * `<Portal>` children onto the `<Outlet/>` that
                   * `app/_layout.tsx` mounts among them. Both land at THIS depth.
                   * While the app-shell contexts lived in `app/(app)/_layout.tsx`,
                   * anything a sheet rendered was outside all of them — the
                   * composer's GIF picker asked for the video playback authority
                   * from inside a sheet and threw.
                   */}
                  {toElement(
                    AppShellProviders({
                      children: Embed(
                        <>
                          {/* The feed rows' one command controller (#1103). ABOVE the
                      surface host, so a post rendered inside a sheet still
                      reaches it; its services are bound by
                      <PostInteractionsBinder />. */}
                          <PostInteractionsProvider>
                            {toElement(
                              AppRootErrorBoundary({
                                children: Embed(
                                    <LiveRoomControllerProvider>
                                      {children}
                                      {/*
                                       * No <ToastOutlet /> here on purpose. Bloom's toast
                                       * stack must be mounted exactly once — every mount
                                       * subscribes to the same store and renders the same
                                       * rows, so a second outlet shows every toast twice.
                                       * OxyProvider above already mounts one at the app
                                       * root, and it carries Bloom's defaults.
                                       */}
                                      {/*
                                       * Bloom's imperative surface stack. OxyProvider mounts
                                       * the one <SurfaceProvider>, above these providers;
                                       * this host takes its stack over, so every sheet,
                                       * menu and confirm() (presentSheet, showActionMenu,
                                       * confirmDialog) renders inside the app's contexts.
                                       */}
                                      <SurfaceHost />
                                      <PostInteractionsBinder />
                                      <FediverseInfoDialogProvider />
                                      {toElement(ChannelInfoDialogProvider())}
                                      <TrustInfoDialogProvider />
                                      <LiveFeatureHost />
                                      {/*
                                       * The one live-presence poll. Inside
                                       * AccountSwitchReset so it is viewer-scoped and
                                       * torn down with the previous identity.
                                       */}
                                      <LivePresencePoller />
                                    </LiveRoomControllerProvider>,
                                ),
                              }),
                            )}
                          </PostInteractionsProvider>
                        </>,
                      ),
                    }),
                  )}
                </I18nextProvider>
              </AccountSwitchResetView>
            </StickersProvider>
            {/* After the app, so it draws above it. */}
            <TermsNotice />
          </OxyProvider>
        </QueryClientProvider>
      </GestureHandlerRootView>
    </SafeAreaProvider>
  );
});
