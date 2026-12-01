/**
 * The batch 2 smoke screen (`EXPO_PUBLIC_SMOKE=batch2`, mounted by `app/_layout.tsx`): all 32 of
 * Mention's batch 2 `.bloom` views (`docs/bloom-shipped.txt`) in one scrollable column over the
 * app, in that file's order, so a native tester can check a release Hermes build for crashes
 * without signing in.
 *
 * - Each view comes from the module path the app imports it by, so the bundle compiles the real
 *   `.bloom` modules. `useOxyIdentityRows` is a hook; it draws in the settings page it feeds.
 * - The views draw as a signed-in viewer (`SMOKE_VIEWER`, batch 1's) that exists only on this
 *   screen (`SmokeSignedIn`, `smokeHarness`). The app itself stays signed out.
 * - Every read they make is answered from `batch2SmokeFixture`: this screen's own React Query
 *   client (never refetches) and Bloom data store, and the app's local stores. The screen reads
 *   no data from the network, except PlusDisplayEstimate's exchange rates (see `InEuros`); the
 *   sample posts' images point at `cdn.example.test`, which never answers.
 * - The plural strings draw both forms (count 1 and 3): DraftsList's relative times and media
 *   counts, ScheduledPostsList's media counts, useOxyIdentityRows' link count.
 * - Dialogs and sheets draw open: ChannelInfoDialog opens itself the way the app opens it
 *   (`showChannelInfo`, over the screen: close it to read on); the sheets' content views draw in
 *   place. Two hold their dialog in their own state and open it on a tap: JobCurrencyField's row
 *   and MerchantInstallmentSettings' button.
 * - A view that throws draws `smoke:FAIL <Name> <message>` in its place and logs the error; the
 *   rest still draw. Each view has a `smoke:<Name>` caption; the last line is
 *   `smoke:done <drawn>/32`.
 *
 * Smoke only; never merged.
 */
import { type ReactNode, useEffect, useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { QueryClientProvider } from '@tanstack/react-query';
import { DataProvider, Store } from '@oxy.so/bloom-data';
import { SettingsGeneralPage } from '@oxy.so/bloom/settings-modal';
import { useTheme } from '@oxy.so/bloom/theme';
import { Text } from '@oxy.so/bloom/typography';
import { toElement } from '@oxy.so/bloom-language/core';
import { useDisplayCurrency } from '@oxy.so/services/ui/client';
import type { User } from '@oxy.so/core';
import type { CurrencyCode } from '@mention/shared-types';
import { DEFAULT_MERCHANT_INSTALLMENT_PREFERENCES } from '@/lib/payments/merchantInstallmentPreview';

import {
  ChannelInfoDialogProvider,
  showChannelInfo,
} from '@/components/Channels/ChannelInfoDialog.bloom';
import { CommunityPanel } from '@/components/Community/CommunityPanel.bloom';
import { CollabAcceptSheet } from '@/components/Compose/CollabAcceptSheet.bloom';
import { DraftsList } from '@/components/Compose/DraftsList.bloom';
import { ScheduledPostPreview } from '@/components/Compose/ScheduledPostPreview.bloom';
import { ScheduledPostsList } from '@/components/Compose/ScheduledPostsList.bloom';
import { ServerDraftPreview } from '@/components/Compose/ServerDraftPreview.bloom';
import {
  ExternalJobReportSheet,
  JobDiscoveryResultCard,
} from '@/components/Jobs/JobDiscoveryResultCard.bloom';
import { OrganizationJobRow } from '@/components/Jobs/OrganizationJobRow.bloom';
import { NotFoundScreen } from '@/components/NotFoundScreen.bloom';
import { CommunityModerationSettings } from '@/components/OperatedAccounts/CommunityModerationSettings.bloom';
import { AccountCategoryLine } from '@/components/Profile/AccountCategoryLine.bloom';
import { ConnectionsHeader } from '@/components/Profile/ConnectionsHeader.bloom';
import { PinnedMediaSection } from '@/components/Profile/EditProfile/PinnedMediaSection.bloom';
import { PrivateBadge } from '@/components/Profile/PrivateBadge.bloom';
import { ProfileSkeleton } from '@/components/Profile/ProfileSkeleton.bloom';
import { NotificationSkeleton } from '@/components/notifications/NotificationSkeleton.bloom';
import { CheckoutPlayground } from '@/components/payments/CheckoutPlaygroundScreen.bloom';
import { MerchantInstallmentSettings } from '@/components/payments/MerchantInstallmentSettings.bloom';
import { WelcomeScreen } from '@/components/welcome/WelcomeScreen.bloom';
import { QuoteCard } from '@/components/Compose/QuoteCard.bloom';
import { JobCurrencyField } from '@/components/Jobs/JobCurrencyField.bloom';
import { PostLanguageSheet } from '@/components/Post/PostLanguageSheet.bloom';
import { ProfileMeta } from '@/components/Profile/ProfileMeta.bloom';
import { PlusDisplayEstimate } from '@/components/payments/PlusDisplayEstimate.bloom';
import { RoomsListSkeleton } from '@/components/rooms/RoomsListSkeleton.bloom';
import { AccountSettingsContent } from '@/components/settings/pages/account.bloom';
import { EditProfileSettingsPage } from '@/components/settings/pages/edit-profile.bloom';
import { LanguageSettingsScreen } from '@/components/settings/pages/language.bloom';
import { useOxyIdentityRows } from '@/components/settings/useOxyIdentityRows.bloom';
import { VideoReplies } from '@/components/videos/VideoReplies.bloom';
import { ThreadPreferencesScreen } from '@/components/settings/pages/thread-preferences.bloom';

import {
  SMOKE_COMMUNITY_ID,
  SMOKE_COMMUNITY_USERNAME,
  SMOKE_CONNECTIONS_PROFILE,
  SMOKE_CURRENT_DRAFT_ID,
  SMOKE_INVITER,
  SMOKE_LANGUAGE_OPTIONS,
  SMOKE_PLUS_PRICE,
  SMOKE_VIDEO_POST_ID,
  SMOKE_VIEWER,
  SMOKE_VIEWER_THREE_LINKS,
  createBatch2QueryClient,
  seedDeviceDrafts,
  seedPostsCache,
  seedSmokeStore,
  smokeJobPosting,
  smokeJobResult,
  smokeQuotedPost,
  smokeScheduledPosts,
  smokeScheduledPreview,
  smokeServerDraftPreview,
} from './batch2SmokeFixture';
import {
  Section,
  SignInProbe,
  SmokeDone,
  SmokeSignedIn,
  Variant,
  smokeStyles,
  useSmokeFailures,
} from './smokeHarness';

export const SMOKE_VIEW_COUNT = 32;

const noop = () => undefined;
const resolved = async () => undefined;
const resolvedJson = async () => null;

// ---------------------------------------------------------------------------------------------
// Hosts for the views that are not drawn by props alone.

/** The explainer opens the way the app opens it: its one host mounted, then `showChannelInfo`. */
function ChannelInfoDialogOpen() {
  useEffect(() => {
    // The host registers itself in its own mount effect, which runs before this one.
    showChannelInfo();
  }, []);
  return toElement(ChannelInfoDialogProvider());
}

/** `useOxyIdentityRows` is a hook: its rows, drawn the way the settings pages draw them. */
function IdentityRows({ full }: { full: boolean }) {
  const rows = useOxyIdentityRows({ full });
  return <SettingsGeneralPage sections={[{ key: 'identity', rows: [...rows] }]} />;
}

/** Draws its children once the device drafts are where `useDrafts` reads them. */
function AfterDeviceDrafts({ children }: { children: ReactNode }) {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    let live = true;
    void seedDeviceDrafts().then(() => {
      if (live) setReady(true);
    });
    return () => {
      live = false;
    };
  }, []);
  return ready ? children : null;
}

/**
 * The estimate draws only for a viewer who reads prices in another currency than USD: this picks
 * EUR (the signed-out device choice; the app is signed out) while it is on screen, and puts the
 * previous one back after. EUR's rates are FairCoin's, read live by the SDK: offline the read
 * waits, and the estimate says it is unavailable.
 */
function InEuros({ children }: { children: ReactNode }) {
  const { currency, selectCurrency } = useDisplayCurrency();
  const [previous] = useState(currency);
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, on mount; restored on unmount.
  useEffect(() => {
    selectCurrency('EUR');
    return () => selectCurrency(previous);
  }, []);
  return currency === 'EUR' ? children : null;
}

// ---------------------------------------------------------------------------------------------
// The screen.

export function Batch2SmokeEntry() {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const { failed, onFail } = useSmokeFailures();
  const [client] = useState(createBatch2QueryClient);
  const [store] = useState(() => {
    const created = new Store();
    seedSmokeStore(created);
    seedPostsCache(created);
    return created;
  });
  const [currency, setCurrency] = useState<CurrencyCode>('EUR');
  const [installments, setInstallments] = useState(DEFAULT_MERCHANT_INSTALLMENT_PREFERENCES);
  const [scheduled] = useState(smokeScheduledPosts);

  return (
    <View
      testID="batch2-smoke"
      style={[StyleSheet.absoluteFill, { backgroundColor: theme.colors.background }]}
    >
      <QueryClientProvider client={client}>
        <DataProvider store={store}>
          <SmokeSignedIn viewer={SMOKE_VIEWER}>
            <ScrollView
              contentContainerStyle={{
                paddingTop: insets.top + 8,
                paddingBottom: insets.bottom + 48,
              }}
            >
              <Text style={smokeStyles.title}>Bloom batch 2 smoke</Text>
              <SignInProbe viewer={SMOKE_VIEWER} />

              <Section name="ChannelInfoDialog" onFail={onFail}>
                <ChannelInfoDialogOpen />
              </Section>

              <Section name="CommunityPanel" onFail={onFail}>
                {toElement(
                  CommunityPanel({
                    communityId: SMOKE_COMMUNITY_ID,
                    username: SMOKE_COMMUNITY_USERNAME,
                    hosted: true,
                  }),
                )}
              </Section>

              <Section name="CollabAcceptSheet" onFail={onFail}>
                {toElement(
                  CollabAcceptSheet({
                    inviter: SMOKE_INVITER,
                    onAccept: resolvedJson,
                    onDecline: resolvedJson,
                    onClose: noop,
                  }),
                )}
              </Section>

              <Section name="DraftsList" onFail={onFail} height={1040}>
                <AfterDeviceDrafts>
                  {toElement(
                    DraftsList({
                      onLoadDraft: noop,
                      onPreviewDraft: noop,
                      currentDraftId: SMOKE_CURRENT_DRAFT_ID,
                      onPreviewServerDraft: noop,
                      onEditServerDraft: noop,
                    }),
                  )}
                </AfterDeviceDrafts>
              </Section>

              <Section name="ScheduledPostPreview" onFail={onFail}>
                <Variant name="ScheduledPostPreview" label="scheduled" onFail={onFail} height={620}>
                  {toElement(
                    ScheduledPostPreview({
                      post: smokeScheduledPreview(false),
                      onBack: noop,
                      onEdit: noop,
                      onPublishNow: resolved,
                      onCancel: resolved,
                      onCancelled: noop,
                    }),
                  )}
                </Variant>
                <Variant name="ScheduledPostPreview" label="past due" onFail={onFail} height={620}>
                  {toElement(
                    ScheduledPostPreview({
                      post: smokeScheduledPreview(true),
                      onBack: noop,
                      onEdit: noop,
                      onPublishNow: resolved,
                      onCancel: resolved,
                      onCancelled: noop,
                    }),
                  )}
                </Variant>
              </Section>

              <Section name="ScheduledPostsList" onFail={onFail} height={560}>
                {toElement(
                  ScheduledPostsList({
                    posts: scheduled,
                    isLoading: false,
                    isError: false,
                    onRetry: noop,
                    viewerId: SMOKE_VIEWER.id,
                    onPreview: noop,
                    onEdit: noop,
                    onCancel: resolved,
                  }),
                )}
              </Section>

              <Section name="ServerDraftPreview" onFail={onFail} height={620}>
                {toElement(
                  ServerDraftPreview({
                    post: smokeServerDraftPreview(),
                    onBack: noop,
                    onEdit: noop,
                    onPublish: resolved,
                    onDelete: resolved,
                    onDone: noop,
                  }),
                )}
              </Section>

              <Section name="JobDiscoveryResultCard" onFail={onFail}>
                <Variant name="JobDiscoveryResultCard" label="external" onFail={onFail}>
                  {toElement(
                    JobDiscoveryResultCard({
                      job: smokeJobResult(false),
                      isSaved: false,
                      onToggleSave: noop,
                      onReport: noop,
                    }),
                  )}
                </Variant>
                <Variant name="JobDiscoveryResultCard" label="on Mention, saved" onFail={onFail}>
                  {toElement(
                    JobDiscoveryResultCard({
                      job: smokeJobResult(true),
                      isSaved: true,
                      onToggleSave: noop,
                      onReport: noop,
                    }),
                  )}
                </Variant>
                <Variant name="JobDiscoveryResultCard" label="report sheet" onFail={onFail}>
                  {toElement(
                    ExternalJobReportSheet({ clarityJobId: 'smoke-job-external', onClose: noop }),
                  )}
                </Variant>
              </Section>

              <Section name="OrganizationJobRow" onFail={onFail}>
                <Variant name="OrganizationJobRow" label="published" onFail={onFail}>
                  {toElement(OrganizationJobRow({ job: smokeJobPosting(true) }))}
                </Variant>
                <Variant name="OrganizationJobRow" label="draft" onFail={onFail}>
                  {toElement(OrganizationJobRow({ job: smokeJobPosting(false) }))}
                </Variant>
              </Section>

              <Section name="NotFoundScreen" onFail={onFail} height={420}>
                {toElement(NotFoundScreen())}
              </Section>

              <Section name="CommunityModerationSettings" onFail={onFail}>
                {toElement(CommunityModerationSettings({ accountId: SMOKE_COMMUNITY_ID }))}
              </Section>

              <Section name="AccountCategoryLine" onFail={onFail}>
                <Variant name="AccountCategoryLine" label="center" onFail={onFail}>
                  {toElement(
                    AccountCategoryLine({ accountCategories: ['news', 'music'], align: 'center' }),
                  )}
                </Variant>
                <Variant name="AccountCategoryLine" label="start" onFail={onFail}>
                  {toElement(AccountCategoryLine({ accountCategories: ['music'], align: 'start' }))}
                </Variant>
              </Section>

              <Section name="ConnectionsHeader" onFail={onFail}>
                {toElement(
                  ConnectionsHeader({ username: 'ana', profileData: SMOKE_CONNECTIONS_PROFILE }),
                )}
              </Section>

              <Section name="PinnedMediaSection" onFail={onFail}>
                {toElement(PinnedMediaSection())}
              </Section>

              <Section name="PrivateBadge" onFail={onFail}>
                <Variant name="PrivateBadge" label="followers only" onFail={onFail}>
                  {toElement(
                    PrivateBadge({ privacySettings: { profileVisibility: 'followers_only' } }),
                  )}
                </Variant>
                <Variant name="PrivateBadge" label="private" onFail={onFail}>
                  {toElement(PrivateBadge({ privacySettings: { profileVisibility: 'private' } }))}
                </Variant>
              </Section>

              <Section name="ProfileSkeleton" onFail={onFail}>
                <Variant name="ProfileSkeleton" label="person" onFail={onFail} height={620}>
                  {toElement(ProfileSkeleton({ variant: 'person' }))}
                </Variant>
                <Variant name="ProfileSkeleton" label="channel" onFail={onFail} height={620}>
                  {toElement(ProfileSkeleton({ variant: 'channel' }))}
                </Variant>
              </Section>

              <Section name="NotificationSkeleton" onFail={onFail}>
                {toElement(NotificationSkeleton())}
              </Section>

              <Section name="CheckoutPlaygroundScreen" onFail={onFail}>
                {toElement(CheckoutPlayground())}
              </Section>

              <Section name="MerchantInstallmentSettings" onFail={onFail}>
                {toElement(
                  MerchantInstallmentSettings({ value: installments, onChange: setInstallments }),
                )}
              </Section>

              <Section name="WelcomeScreen" onFail={onFail} height={760}>
                <WelcomeScreen />
              </Section>

              <Section name="QuoteCard" onFail={onFail}>
                <Variant name="QuoteCard" label="post" onFail={onFail}>
                  {toElement(
                    QuoteCard({ post: smokeQuotedPost(), loading: false, onDismiss: noop }),
                  )}
                </Variant>
                <Variant name="QuoteCard" label="loading" onFail={onFail}>
                  {toElement(QuoteCard({ post: null, loading: true, onDismiss: noop }))}
                </Variant>
              </Section>

              <Section name="JobCurrencyField" onFail={onFail}>
                {toElement(JobCurrencyField({ value: currency, onChange: setCurrency }))}
              </Section>

              <Section name="PostLanguageSheet" onFail={onFail}>
                {toElement(
                  PostLanguageSheet({
                    options: SMOKE_LANGUAGE_OPTIONS,
                    activeTag: 'en',
                    onSelect: noop,
                  }),
                )}
              </Section>

              <Section name="ProfileMeta" onFail={onFail}>
                {toElement(
                  ProfileMeta({
                    location: 'Barcelona',
                    createdAt: '2024-03-15T09:00:00.000Z',
                    aboutHref: '/@ana/about',
                  }),
                )}
              </Section>

              <Section name="PlusDisplayEstimate" onFail={onFail}>
                <InEuros>{toElement(PlusDisplayEstimate({ price: SMOKE_PLUS_PRICE }))}</InEuros>
              </Section>

              <Section name="RoomsListSkeleton" onFail={onFail}>
                {toElement(RoomsListSkeleton())}
              </Section>

              <Section name="account" onFail={onFail}>
                {toElement(AccountSettingsContent())}
              </Section>

              <Section name="edit-profile" onFail={onFail}>
                {toElement(EditProfileSettingsPage())}
              </Section>

              <Section name="language" onFail={onFail}>
                {toElement(LanguageSettingsScreen())}
              </Section>

              <Section name="useOxyIdentityRows" onFail={onFail}>
                <Variant name="useOxyIdentityRows" label="1 link" onFail={onFail}>
                  <IdentityRows full />
                </Variant>
                <Variant name="useOxyIdentityRows" label="3 links" onFail={onFail}>
                  <SmokeSignedIn viewer={SMOKE_VIEWER_THREE_LINKS as User}>
                    <IdentityRows full />
                  </SmokeSignedIn>
                </Variant>
              </Section>

              <Section name="VideoReplies" onFail={onFail} height={620}>
                {toElement(VideoReplies({ postId: SMOKE_VIDEO_POST_ID, onClose: noop }))}
              </Section>

              <Section name="thread-preferences" onFail={onFail}>
                {toElement(ThreadPreferencesScreen())}
              </Section>

              <SmokeDone total={SMOKE_VIEW_COUNT} failed={failed} />
            </ScrollView>
          </SmokeSignedIn>
        </DataProvider>
      </QueryClientProvider>
    </View>
  );
}
