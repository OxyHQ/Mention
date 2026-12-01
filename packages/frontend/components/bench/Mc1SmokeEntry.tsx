/**
 * The mc1 smoke screen (`EXPO_PUBLIC_SMOKE=mc1`, mounted by `app/_layout.tsx`): the six views
 * Mention #2338 moves to `.bloom`, and four `.bloom` views #2338 rewrites to draw them, in one
 * scrollable column over the app, so a native tester can check a release Hermes build for
 * crashes without signing in. Batch 4's screen (`Batch4SmokeEntry`) is the pattern; its pieces
 * are shared (`smokeKit`, `smokeRoute`, `batch4SmokeFixture`).
 *
 * - Each view comes from the module path the app imports it by, so the bundle compiles the real
 *   `.bloom` modules.
 * - The six: SignInEmptyState, Error, SupervisedFeatureGate, RowIcon, PostPreviewSurface and
 *   NoteSheetHeader. The four importers: RateNoteSheet and WritingTipsSheet (NoteSheetHeader),
 *   ReplyPreferencesSheet and the privacy settings page (RowIcon).
 * - The views draw as a signed-in viewer that exists only on this screen (`SmokeSignedIn`); every
 *   query they read is answered from batch 4's fixture, in this screen's own React Query client.
 *   The screen reads no network.
 * - A view that throws draws `smoke:FAIL <Name> <message>` in its place and logs the error; the
 *   rest still draw. Each view has a `smoke:<Name>` caption; the last line is
 *   `smoke:done <drawn>/10`.
 *
 * Smoke only; never merged.
 */
import { useCallback, useEffect, useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { QueryClientProvider } from '@tanstack/react-query';
import { useStore } from '@oxy.so/bloom-data';
import { RiDeleteBinLine } from '@oxy.so/bloom/icons/RiDeleteBinLine';
import { RiLinkM } from '@oxy.so/bloom/icons/RiLinkM';
import { Screen } from '@oxy.so/bloom/screen';
import { useTheme } from '@oxy.so/bloom/theme';
import { Text } from '@oxy.so/bloom/typography';
import { Embed, toElement } from '@oxy.so/bloom-language/core';

// The six views #2338 moves to `.bloom`.
import { SignInEmptyState } from '@/components/common/SignInEmptyState.bloom';
import { Error as ErrorView } from '@/components/Error.bloom';
import { SupervisedFeatureGate } from '@/components/SupervisedFeatureGate.bloom';
import { RowIcon } from '@/components/settings/RowIcon.bloom';
import { PostPreviewSurface } from '@/components/Compose/PostPreviewSurface.bloom';
import { NoteSheetHeader } from '@/components/CommunityNotes/NoteSheetHeader.bloom';

// Four `.bloom` views #2338 rewrites to draw them.
import { RateNoteSheet } from '@/components/CommunityNotes/RateNoteSheet.bloom';
import { WritingTipsSheet } from '@/components/CommunityNotes/WritingTipsSheet.bloom';
import { ReplyPreferencesSheet } from '@/components/ReplyPreferencesSheet.bloom';
import { AvailablePrivacySettingsScreen } from '@/components/settings/pages/privacy.bloom';

import { ANA } from './batch1SmokeFixture';
import {
  BATCH4_OXY_ANSWERS,
  SMOKE_VIEWER,
  createBatch4SmokeQueryClient,
  installBatch4StandIns,
  post,
} from './batch4SmokeFixture';
import { Section, SmokeOxy, SmokeSignedIn, Variant, failedView, smokeStyles } from './smokeKit';
import { SmokeRoute } from './smokeRoute';

export const SMOKE_VIEW_COUNT = 10;

/** A screen's box: it fills its parent, which a scroll column has not. */
const ROUTE_HEIGHT = 560;
/** A sheet's box. */
const SHEET_HEIGHT = 440;

const noop = () => undefined;
const noopAsync = async () => undefined;

/** The post PostPreviewSurface previews, as the draft and scheduled previews pass it. */
const PREVIEW_POST = post('mc1-preview', ANA, 'A draft about the new bike lanes on Gran Vía.');

export function Mc1SmokeEntry() {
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
      testID="mc1-smoke"
      style={[StyleSheet.absoluteFill, { backgroundColor: theme.colors.background }]}
    >
      <QueryClientProvider client={client}>
        <SmokeSignedIn viewer={SMOKE_VIEWER}>
          <SmokeOxy answers={BATCH4_OXY_ANSWERS}>
            {/* Every view sits on a route of its own: no press here moves the app. */}
            <SmokeRoute pathname="/smoke">
              <ScrollView
                contentContainerStyle={{
                  paddingTop: insets.top + 12,
                  paddingBottom: insets.bottom + 48,
                }}
              >
                <Text style={smokeStyles.title}>Mention #2338 smoke (mc1)</Text>

                <Section name="SignInEmptyState" onFail={onFail}>
                  <Variant name="SignInEmptyState" label="label only" onFail={onFail}>
                    {toElement(SignInEmptyState({ label: 'Sign in to see your insights' }))}
                  </Variant>
                  <Variant name="SignInEmptyState" label="with description" onFail={onFail}>
                    {toElement(
                      SignInEmptyState({
                        label: 'Sign in to see your recap',
                        description: 'Your week on Mention, in one place.',
                      }),
                    )}
                  </Variant>
                </Section>

                <Section name="Error" onFail={onFail}>
                  <Variant name="Error" label="defaults" onFail={onFail}>
                    {toElement(ErrorView())}
                  </Variant>
                  <Variant name="Error" label="retry, no back" onFail={onFail}>
                    {toElement(
                      ErrorView({
                        title: 'Could not load this list',
                        message: 'Check your connection and try again.',
                        onRetry: noopAsync,
                        hideBackButton: true,
                      }),
                    )}
                  </Variant>
                </Section>

                <Section name="SupervisedFeatureGate" onFail={onFail}>
                  {toElement(
                    SupervisedFeatureGate({
                      children: Embed(<Text>mc1 gated content is visible</Text>),
                    }),
                  )}
                </Section>

                <Section name="RowIcon" onFail={onFail}>
                  <Variant name="RowIcon" label="plain" onFail={onFail}>
                    {toElement(RowIcon({ icon: RiLinkM }))}
                  </Variant>
                  <Variant name="RowIcon" label="destructive" onFail={onFail}>
                    {toElement(RowIcon({ icon: RiDeleteBinLine, destructive: true }))}
                  </Variant>
                </Section>

                <Section name="PostPreviewSurface" onFail={onFail} height={ROUTE_HEIGHT}>
                  {toElement(
                    PostPreviewSurface({
                      post: PREVIEW_POST,
                      title: 'Draft preview',
                      subtitle: Embed(<Text>Saved 2 hours ago</Text>),
                      notice: Embed(<Text>mc1 preview notice</Text>),
                      onBack: noop,
                    }),
                  )}
                </Section>

                <Section name="NoteSheetHeader" onFail={onFail}>
                  <Variant name="NoteSheetHeader" label="default title" onFail={onFail}>
                    {toElement(NoteSheetHeader({ onClose: noop }))}
                  </Variant>
                  <Variant name="NoteSheetHeader" label="title" onFail={onFail}>
                    {toElement(NoteSheetHeader({ title: 'Rate this note', onClose: noop }))}
                  </Variant>
                </Section>

                <Section name="RateNoteSheet" onFail={onFail}>
                  {toElement(RateNoteSheet({ rating: 'helpful', onSubmit: noop, onClose: noop }))}
                </Section>

                <Section name="WritingTipsSheet" onFail={onFail}>
                  {toElement(
                    WritingTipsSheet({ onContinue: noop, onLearnMore: noop, onClose: noop }),
                  )}
                </Section>

                <Section name="ReplyPreferencesSheet" onFail={onFail} height={SHEET_HEIGHT}>
                  {/* On native its ScrollView is a ScreenScrollView: as on the post screen, it
                      sits in a Screen. */}
                  <Screen>{toElement(ReplyPreferencesSheet())}</Screen>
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
