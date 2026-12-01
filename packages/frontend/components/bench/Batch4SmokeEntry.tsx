/**
 * The batch 4 smoke screen (`EXPO_PUBLIC_SMOKE=batch4`, mounted by `app/_layout.tsx`): all 28 of
 * Mention's batch 4 `.bloom` views (1 route, 27 component files) in one scrollable column over
 * the app, so a native tester can check a release Hermes build for crashes without signing in.
 * Batch 3's screen (`Batch3SmokeEntry`) is the pattern; its pieces are shared (`smokeKit`,
 * `smokeRoute`, `batch1SmokeFixture`).
 *
 * - Each view comes from the module path the app imports it by, so the bundle compiles the real
 *   `.bloom` modules. The route (`notifications/private-mentions`) and `AccountInfoScreen`, which
 *   reads its route's `[username]`, are drawn inside `SmokeRoute`.
 * - The views draw as a signed-in viewer that exists only on this screen (`SmokeSignedIn`); the
 *   app itself stays signed out.
 * - Every query they read is answered from `batch4SmokeFixture`, in this screen's own React Query
 *   client, which never reads a seeded query again; the SDK reads they make are answered in
 *   place (`SmokeOxy`); what they read outside both is stood in for while the screen is up
 *   (`installBatch4StandIns`). The screen reads no network.
 * - The dialogs draw open: ArticleEditor (`visible`), EmbedConsentDialog (its control, opened on
 *   mount) and ProfilePreview (its hover card, `open`). On a phone they sit over the column;
 *   dismiss them to read it.
 * - ActionMenu's two functions are called, not drawn: `showActionMenu` then `hideActionMenu` (in
 *   the ActionMenuGroup entry), which counts as drawn when they do not throw. The menu they open
 *   is closed again a moment later.
 * - The counted strings draw both forms: the lanes at 1 and 4 posts.
 * - A view that throws draws `smoke:FAIL <Name> <message>` in its place and logs the error; the
 *   rest still draw. Each view has a `smoke:<Name>` caption; the last line is
 *   `smoke:done <drawn>/28`.
 *
 * Smoke only; never merged.
 */
import { useCallback, useEffect, useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { QueryClientProvider } from '@tanstack/react-query';
import { useStore } from '@oxy.so/bloom-data';
import { Button } from '@oxy.so/bloom/button';
import { useDialogControl } from '@oxy.so/bloom/dialog';
import { HoverCard, HoverCardTrigger } from '@oxy.so/bloom/hover-card';
import { RiEditLine } from '@oxy.so/bloom/icons/RiEditLine';
import { RiLinkM } from '@oxy.so/bloom/icons/RiLinkM';
import { RiMoreFill } from '@oxy.so/bloom/icons/RiMoreFill';
import { useTheme } from '@oxy.so/bloom/theme';
import { Text } from '@oxy.so/bloom/typography';
import { Embed, toElement } from '@oxy.so/bloom-language/core';
import { useJobForm } from '@/components/Jobs/jobForm';

// The route, the `.bloom` its route file re-exports.
import PrivateMentionsScreen from '@/app/(app)/notifications/private-mentions.bloom';

// The 27 component files (28 views: ActionMenu's view is ActionMenuGroup, and its two functions
// are called in that entry; EmptyStateArt is drawn in EmptyState's).
import { AccountInfoScreen } from '@/components/AccountInfoScreen.bloom';
import {
  ActionMenuGroup,
  hideActionMenu,
  showActionMenu,
} from '@/components/common/ActionMenu.bloom';
import { EmptyStateArt, EmptyStateView } from '@/components/common/EmptyState.bloom';
import { CommunityNotesScreen } from '@/components/CommunityNotes/CommunityNotesScreen.bloom';
import { NoteSubmittedSheet } from '@/components/CommunityNotes/NoteSubmittedSheet.bloom';
import { NoteTipList } from '@/components/CommunityNotes/NoteTipList.bloom';
import { RateNoteSheet } from '@/components/CommunityNotes/RateNoteSheet.bloom';
import { WritingTipsSheet } from '@/components/CommunityNotes/WritingTipsSheet.bloom';
import { ArticleEditor } from '@/components/Compose/ArticleEditor.bloom';
import { CommunityPickerSheet } from '@/components/Compose/CommunityPickerSheet.bloom';
import { LanePickerSheet } from '@/components/Compose/LanePickerSheet.bloom';
import { LanguagePickerSheet } from '@/components/Compose/LanguagePickerSheet.bloom';
import { FeedFooter } from '@/components/Feed/FeedFooter.bloom';
import { JobFormFields } from '@/components/Jobs/JobFormFields.bloom';
import { MembershipContentCard } from '@/components/Memberships/MembershipContentCard.bloom';
import { MembershipTierEditor } from '@/components/Memberships/MembershipTierEditor.bloom';
import { PodcastSaveButton } from '@/components/Podcast/PodcastSaveButton.bloom';
import { EmbedConsentDialog } from '@/components/Post/Attachments/EmbedConsentDialog.bloom';
import { CollaboratorsList } from '@/components/Post/CollaboratorsList.bloom';
import { EngagementList } from '@/components/Post/EngagementList.bloom';
import { ProfilePreview } from '@/components/ProfileHoverCard/ProfileHoverPreview.bloom';
import { ProfileMoreMenu } from '@/components/Profile/ProfileMoreMenu.bloom';
import { ProfileTabBarRow } from '@/components/Profile/ProfileTabBarRow.bloom';
import { ReplyPreferencesSheet } from '@/components/ReplyPreferencesSheet.bloom';
import { SearchBar } from '@/components/SearchBar.bloom';
import { AppearanceSettingsScreen } from '@/components/settings/pages/appearance.bloom';
import { AvailablePrivacySettingsScreen } from '@/components/settings/pages/privacy.bloom';

import {
  BATCH4_OXY_ANSWERS,
  SMOKE_ABOUT_PERSON,
  SMOKE_COLLABORATORS,
  SMOKE_ENGAGED_POST_ID,
  SMOKE_MEMBERSHIP_COMMUNITY_ID,
  SMOKE_MEMBERSHIP_CONTENT,
  SMOKE_MEMBERSHIP_TIER,
  SMOKE_MENU_PROFILE,
  SMOKE_NOTES_RATED,
  SMOKE_NOTES_TO_RATE,
  SMOKE_NOTES_WRITTEN,
  SMOKE_SAVED_PODCAST_ID,
  SMOKE_SELECTED_COMMUNITY_ID,
  SMOKE_SELECTED_LANE_ID,
  SMOKE_UNSAVED_PODCAST_ID,
  SMOKE_VIEWER,
  createBatch4SmokeQueryClient,
  installBatch4StandIns,
} from './batch4SmokeFixture';
import {
  Section,
  SignInProbe,
  SmokeOxy,
  SmokeSignedIn,
  Variant,
  failedView,
  smokeStyles,
} from './smokeKit';
import { SmokeRoute } from './smokeRoute';

export const SMOKE_VIEW_COUNT = 28;

/** A screen's box: it fills its parent, which a scroll column has not. */
const ROUTE_HEIGHT = 560;
/** A sheet's box: the pickers fill the sheet they are presented in (`flex: 1`). */
const SHEET_HEIGHT = 440;

const noop = () => undefined;
const noopAsync = async () => undefined;

/** How long a menu the screen opened stays up before the screen closes it again. */
const MENU_CLOSE_DELAY_MS = 1500;

// ---------------------------------------------------------------------------------------------
// ActionMenu's two functions: called once, after the first draw.

/** The menu the ActionMenu entry opens and closes. */
function openAndCloseActionMenu() {
  showActionMenu({
    label: 'Smoke menu',
    groups: [
      [{ label: 'Smoke action', icon: null, onPress: noop }],
      [],
      [{ label: 'Smoke destructive action', icon: null, onPress: noop, color: '#dc2626' }],
    ],
  });
  hideActionMenu();
}

/**
 * Calls `call` once after it mounts. A throw is rethrown while drawing, so the section's
 * boundary draws it as `smoke:FAIL`; a return says so. The menu it opened is closed later.
 */
function CallProbe({ label, call }: { label: string; call: () => void }) {
  const [outcome, setOutcome] = useState<'pending' | 'returned' | Error>('pending');
  useEffect(() => {
    try {
      call();
      setOutcome('returned');
    } catch (error) {
      setOutcome(error instanceof Error ? error : new Error(String(error)));
    }
    const close = setTimeout(() => {
      try {
        hideActionMenu();
      } catch {
        // Closing is housekeeping; a throw here is the next call's to report.
      }
    }, MENU_CLOSE_DELAY_MS);
    return () => clearTimeout(close);
  }, [call]);
  if (outcome instanceof Error) throw outcome;
  return (
    <Text style={smokeStyles.variantLabel}>
      {outcome === 'returned' ? `${label}: returned` : `${label}: calling`}
    </Text>
  );
}

// ---------------------------------------------------------------------------------------------
// Views with the state their host keeps.

/** The composer's article editor, open, holding the draft the composer would. */
function ArticleEditorOpen() {
  const [title, setTitle] = useState('Release notes, batch 4');
  const [body, setBody] = useState('Thirty-two more views in Bloom, drawn by a release build.');
  return toElement(
    ArticleEditor({
      visible: true,
      title,
      body,
      onTitleChange: setTitle,
      onBodyChange: setBody,
      onSave: noop,
      onClose: noop,
    }),
  );
}

/** The external-media consent dialog, opened by its control once it mounts. */
function EmbedConsentOpen() {
  const control = useDialogControl();
  useEffect(() => {
    control.open();
  }, [control]);
  return toElement(EmbedConsentDialog({ control, source: 'youtube', onAccept: noop }));
}

/** The hover card's content, its card open (web: a floating panel; native: a sheet). */
function ProfilePreviewOpen() {
  return (
    <HoverCard open onOpenChange={noop}>
      <HoverCardTrigger>
        <Text>{`@${SMOKE_ABOUT_PERSON.username}`}</Text>
      </HoverCardTrigger>
      {toElement(ProfilePreview({ username: SMOKE_ABOUT_PERSON.username ?? '', onNavigate: noop }))}
    </HoverCard>
  );
}

/** The job form, with the state the create route keeps (`useJobForm`). */
function JobForm() {
  const form = useJobForm();
  return toElement(JobFormFields({ form }));
}

/** The language sheet, open on a secondary tab (remove and make-main offered). */
function LanguageSheet() {
  const [current, setCurrent] = useState('es');
  return toElement(
    LanguagePickerSheet({
      usedTags: ['en', 'es'],
      currentTag: current,
      onRemove: noop,
      onMakeMain: noop,
      onSelect: setCurrent,
      onClose: noop,
    }),
  );
}

// ---------------------------------------------------------------------------------------------
// The screen.

export function Batch4SmokeEntry() {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const store = useStore();
  const [client] = useState(createBatch4SmokeQueryClient);
  // Installed during the first draw, before any view reads what it stands in for.
  const [restore] = useState(() => installBatch4StandIns(store));
  useEffect(() => restore, [restore]);
  const [failed, setFailed] = useState<ReadonlySet<string>>(() => new Set());

  // A view counts as failed once, however many of its variants throw.
  const onFail = useCallback((name: string) => {
    const view = failedView(name);
    setFailed((previous) => (previous.has(view) ? previous : new Set(previous).add(view)));
  }, []);

  return (
    <View
      testID="batch4-smoke"
      style={[StyleSheet.absoluteFill, { backgroundColor: theme.colors.background }]}
    >
      <QueryClientProvider client={client}>
        <SmokeSignedIn viewer={SMOKE_VIEWER}>
          <SmokeOxy answers={BATCH4_OXY_ANSWERS}>
            {/* Every view sits on a route of its own: no press here moves the app. */}
            <SmokeRoute pathname="/smoke">
              <ScrollView
                contentContainerStyle={{
                  paddingTop: insets.top + 8,
                  paddingBottom: insets.bottom + 48,
                }}
              >
                <Text style={smokeStyles.title}>Bloom batch 4 smoke</Text>
                <SignInProbe viewer={SMOKE_VIEWER} />

                {/* ----------------------------------------------------------------- route */}

                <Section
                  name="notifications/private-mentions"
                  onFail={onFail}
                  height={ROUTE_HEIGHT}
                >
                  <SmokeRoute pathname="/notifications/private-mentions">
                    <PrivateMentionsScreen />
                  </SmokeRoute>
                </Section>

                {/* ------------------------------------------------------------ components */}

                <Section name="AccountInfoScreen" onFail={onFail} height={ROUTE_HEIGHT}>
                  {/* `/@ines/about`: the screen reads its handle from the route. */}
                  <SmokeRoute
                    pathname={`/@${SMOKE_ABOUT_PERSON.username}/about`}
                    params={{ username: `@${SMOKE_ABOUT_PERSON.username}` }}
                  >
                    {toElement(AccountInfoScreen({ routedFamily: 'person' }))}
                  </SmokeRoute>
                </Section>

                <Section name="ActionMenuGroup" onFail={onFail}>
                  <Variant name="ActionMenuGroup" label="two actions" onFail={onFail}>
                    {toElement(
                      ActionMenuGroup({
                        actions: [
                          {
                            label: 'Repost',
                            icon: <Text>↻</Text>,
                            onPress: noop,
                          },
                          {
                            label: 'Block @omar',
                            icon: null,
                            onPress: noop,
                            color: '#dc2626',
                          },
                        ],
                      }),
                    )}
                  </Variant>
                  <Variant name="ActionMenuGroup" label="no actions" onFail={onFail}>
                    {toElement(ActionMenuGroup({ actions: [] }))}
                  </Variant>
                  <Variant
                    name="ActionMenuGroup"
                    label="showActionMenu, then hideActionMenu"
                    onFail={onFail}
                  >
                    <CallProbe
                      label="showActionMenu + hideActionMenu"
                      call={openAndCloseActionMenu}
                    />
                  </Variant>
                </Section>

                <Section name="EmptyState" onFail={onFail}>
                  <Variant name="EmptyState" label="illustration" onFail={onFail}>
                    {toElement(
                      EmptyStateView({
                        title: 'No private mentions yet',
                        subtitle: 'Posts only you and the people mentioned can see appear here.',
                        illustration: 'notifications',
                      }),
                    )}
                  </Variant>
                  <Variant name="EmptyState" label="error with retry" onFail={onFail}>
                    {toElement(
                      EmptyStateView({
                        error: {
                          title: "Couldn't load this list",
                          message: 'Check your connection and try again.',
                          onRetry: noopAsync,
                        },
                      }),
                    )}
                  </Variant>
                  <Variant name="EmptyState" label="EmptyStateArt compact" onFail={onFail}>
                    {toElement(EmptyStateArt({ name: 'search', compact: true }))}
                  </Variant>
                </Section>

                <Section name="CommunityNotesScreen" onFail={onFail} height={ROUTE_HEIGHT}>
                  <SmokeRoute pathname="/community-notes">
                    <CommunityNotesScreen
                      toRate={SMOKE_NOTES_TO_RATE}
                      rated={SMOKE_NOTES_RATED}
                      written={SMOKE_NOTES_WRITTEN}
                    />
                  </SmokeRoute>
                </Section>

                <Section name="NoteSubmittedSheet" onFail={onFail}>
                  {toElement(NoteSubmittedSheet({ onDone: noop, onManageNotes: noop }))}
                </Section>

                <Section name="NoteTipList" onFail={onFail}>
                  {toElement(
                    NoteTipList({
                      tips: [
                        {
                          icon: RiEditLine,
                          title: 'Your note can be rated',
                          body: 'Other contributors decide if it is helpful.',
                        },
                        { icon: RiLinkM, body: 'Back up what you write with a reliable source.' },
                      ],
                    }),
                  )}
                </Section>

                <Section name="RateNoteSheet" onFail={onFail}>
                  <Variant name="RateNoteSheet" label="helpful" onFail={onFail}>
                    {toElement(RateNoteSheet({ rating: 'helpful', onSubmit: noop, onClose: noop }))}
                  </Variant>
                  <Variant name="RateNoteSheet" label="not helpful" onFail={onFail}>
                    {toElement(
                      RateNoteSheet({ rating: 'not_helpful', onSubmit: noop, onClose: noop }),
                    )}
                  </Variant>
                </Section>

                <Section name="WritingTipsSheet" onFail={onFail}>
                  {toElement(
                    WritingTipsSheet({ onContinue: noop, onLearnMore: noop, onClose: noop }),
                  )}
                </Section>

                <Section name="ArticleEditor" onFail={onFail}>
                  <ArticleEditorOpen />
                  <Text style={smokeStyles.variantLabel}>open, on the overlay stack</Text>
                </Section>

                <Section name="CommunityPickerSheet" onFail={onFail} height={SHEET_HEIGHT}>
                  {toElement(
                    CommunityPickerSheet({
                      selectedCommunityId: SMOKE_SELECTED_COMMUNITY_ID,
                      onSelect: noop,
                      onClose: noop,
                    }),
                  )}
                </Section>

                <Section name="LanePickerSheet" onFail={onFail} height={SHEET_HEIGHT}>
                  {toElement(
                    LanePickerSheet({
                      selectedLaneId: SMOKE_SELECTED_LANE_ID,
                      onSelect: noop,
                      onClose: noop,
                    }),
                  )}
                </Section>

                <Section name="LanguagePickerSheet" onFail={onFail} height={SHEET_HEIGHT}>
                  <LanguageSheet />
                </Section>

                <Section name="FeedFooter" onFail={onFail}>
                  <Variant name="FeedFooter" label="next page failed" onFail={onFail}>
                    {toElement(
                      FeedFooter({
                        hasMore: true,
                        isLoadingMore: false,
                        hasItems: true,
                        loadFailed: true,
                        onRetryLoadMore: noop,
                      }),
                    )}
                  </Variant>
                  <Variant name="FeedFooter" label="caught up" onFail={onFail}>
                    {toElement(
                      FeedFooter({
                        hasMore: false,
                        isLoadingMore: false,
                        hasItems: true,
                        caughtUp: true,
                      }),
                    )}
                  </Variant>
                  <Variant name="FeedFooter" label="loading more" onFail={onFail}>
                    {toElement(FeedFooter({ hasMore: true, isLoadingMore: true, hasItems: true }))}
                  </Variant>
                </Section>

                <Section name="JobFormFields" onFail={onFail}>
                  <JobForm />
                </Section>

                <Section name="MembershipContentCard" onFail={onFail}>
                  {toElement(
                    MembershipContentCard({
                      content: SMOKE_MEMBERSHIP_CONTENT,
                      viewerId: SMOKE_VIEWER.id,
                      manager: true,
                      benefits: ['content_read', 'polls_vote', 'media_download'],
                      onChange: noopAsync,
                      onThread: noop,
                    }),
                  )}
                </Section>

                <Section name="MembershipTierEditor" onFail={onFail}>
                  <Variant name="MembershipTierEditor" label="existing tier" onFail={onFail}>
                    {toElement(
                      MembershipTierEditor({
                        communityId: SMOKE_MEMBERSHIP_COMMUNITY_ID,
                        tier: SMOKE_MEMBERSHIP_TIER,
                        onChange: noopAsync,
                      }),
                    )}
                  </Variant>
                  <Variant name="MembershipTierEditor" label="new tier" onFail={onFail}>
                    {toElement(
                      MembershipTierEditor({
                        communityId: SMOKE_MEMBERSHIP_COMMUNITY_ID,
                        onChange: noopAsync,
                      }),
                    )}
                  </Variant>
                </Section>

                <Section name="PodcastSaveButton" onFail={onFail}>
                  {/* White on white otherwise: it sits on the podcast card's artwork. */}
                  <View style={styles.podcastBackdrop}>
                    {toElement(PodcastSaveButton({ podcastId: SMOKE_SAVED_PODCAST_ID }))}
                    {toElement(PodcastSaveButton({ podcastId: SMOKE_UNSAVED_PODCAST_ID }))}
                  </View>
                </Section>

                <Section name="EmbedConsentDialog" onFail={onFail}>
                  <EmbedConsentOpen />
                  <Text style={smokeStyles.variantLabel}>open, on the overlay stack</Text>
                </Section>

                <Section name="CollaboratorsList" onFail={onFail} height={SHEET_HEIGHT}>
                  {toElement(CollaboratorsList({ authors: SMOKE_COLLABORATORS, onClose: noop }))}
                </Section>

                <Section name="EngagementList" onFail={onFail}>
                  <Variant
                    name="EngagementList"
                    label="likes"
                    onFail={onFail}
                    height={SHEET_HEIGHT}
                  >
                    {toElement(
                      EngagementList({
                        postId: SMOKE_ENGAGED_POST_ID,
                        type: 'likes',
                        onClose: noop,
                      }),
                    )}
                  </Variant>
                  <Variant name="EngagementList" label="reposts" onFail={onFail} height={280}>
                    {toElement(
                      EngagementList({
                        postId: SMOKE_ENGAGED_POST_ID,
                        type: 'reposts',
                        onClose: noop,
                      }),
                    )}
                  </Variant>
                </Section>

                <Section name="ProfilePreview" onFail={onFail}>
                  <ProfilePreviewOpen />
                </Section>

                <Section name="ProfileMoreMenu" onFail={onFail}>
                  {/* The trigger; the menu opens on press. */}
                  {toElement(
                    ProfileMoreMenu({
                      profileData: SMOKE_MENU_PROFILE,
                      viewerOperatesAccount: false,
                      children: Embed(
                        <Button
                          iconOnly
                          leadingIcon={RiMoreFill}
                          accessibilityLabel={`More options for @${SMOKE_MENU_PROFILE.username}`}
                        />,
                      ),
                    }),
                  )}
                </Section>

                <Section name="ProfileTabBarRow" onFail={onFail}>
                  {toElement(
                    ProfileTabBarRow({
                      children: Embed(
                        <View style={styles.tabRow}>
                          <Text>Posts</Text>
                          <Text>Replies</Text>
                          <Text>Media</Text>
                        </View>,
                      ),
                    }),
                  )}
                </Section>

                <Section name="ReplyPreferencesSheet" onFail={onFail} height={SHEET_HEIGHT}>
                  {toElement(ReplyPreferencesSheet())}
                </Section>

                <Section name="SearchBar" onFail={onFail}>
                  {toElement(SearchBar())}
                </Section>

                <Section name="AppearanceSettingsScreen" onFail={onFail} height={ROUTE_HEIGHT}>
                  {toElement(AppearanceSettingsScreen())}
                </Section>

                <Section
                  name="AvailablePrivacySettingsScreen"
                  onFail={onFail}
                  height={ROUTE_HEIGHT}
                >
                  {toElement(AvailablePrivacySettingsScreen())}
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
  podcastBackdrop: {
    flexDirection: 'row',
    gap: 12,
    marginHorizontal: 16,
    padding: 12,
    borderRadius: 12,
    backgroundColor: '#334155',
  },
  tabRow: { flexDirection: 'row', gap: 24, paddingHorizontal: 16, paddingVertical: 12 },
});
