/**
 * The mc3b7 smoke screen (`EXPO_PUBLIC_SMOKE=mc3b7`, mounted by `app/_layout.tsx`): the views
 * components batch 7 moves to `.bloom`, in one scrollable column over the app, so a native tester
 * can check a release Hermes build for crashes without signing in. The mc2b screen
 * (`Mc2bSmokeEntry`, #2342) is the pattern; its pieces are shared (`smokeKit`, `smokeRoute`,
 * `batch1SmokeFixture`, `batch4SmokeFixture`).
 *
 * - Each view comes from the module path the app imports it by, so the bundle compiles the real
 *   `.bloom` modules.
 * - The fourteen drawn: the composer's emoji, alt-text, sources and schedule sheets, its alt
 *   button, poll creator, interaction pills, location line, attachment carousel item and schedule
 *   indicator; the article preview; the report modal; the membership composer; the known-likers
 *   row. Views with two states draw both (`Variant`).
 * - The views draw as a signed-in viewer that exists only on this screen (`SmokeSignedIn`); the
 *   one query they read (the known likers) is answered in this screen's own React Query client.
 *   The screen reads no network unless the tester presses something that writes (the report
 *   modal's submit, the membership composer's publish: leave them alone).
 * - A view that throws draws `smoke:FAIL <Name> <message>` in its place and logs the error; the
 *   rest still draw. Each view has a `smoke:<Name>` caption; the last line is
 *   `smoke:done <drawn>/14`.
 *
 * Smoke only; never merged.
 */
import { useCallback, useEffect, useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { QueryClientProvider } from '@tanstack/react-query';
import { useStore } from '@oxy.so/bloom-data';
import { useTheme } from '@oxy.so/bloom/theme';
import { Text } from '@oxy.so/bloom/typography';
import { Embed, toElement } from '@oxy.so/bloom-language/core';
import type { ReplyPermission } from '@mention/shared-types';
import { viewerQueryKeys } from '@/lib/viewerQueryKeys';

// The views batch 7 moves to `.bloom`.
import { EmojiPickerSheet } from '@/components/Compose/EmojiPickerSheet.bloom';
import { AltTextSheet } from '@/components/Compose/AltTextSheet.bloom';
import { SourcesSheet } from '@/components/Compose/SourcesSheet.bloom';
import { ComposeScheduleIndicator } from '@/components/Compose/ComposeScheduleIndicator.bloom';
import { ComposeAltButton } from '@/components/Compose/ComposeAltButton.bloom';
import { PollCreator } from '@/components/Compose/PollCreator.bloom';
import { InteractionSettingsPills } from '@/components/Compose/InteractionSettingsPills.bloom';
import { LocationDisplay } from '@/components/Compose/LocationDisplay.bloom';
import { AttachmentCarouselItem } from '@/components/Compose/AttachmentCarouselItem.bloom';
import { ScheduleSheet } from '@/components/Compose/ScheduleSheet.bloom';
import { PostArticlePreview } from '@/components/Post/PostArticlePreview.bloom';
import { ReportModal } from '@/components/report/ReportModal.bloom';
import { MembershipComposer } from '@/components/Memberships/MembershipComposer.bloom';
import { KnownLikersRow } from '@/components/Post/KnownLikersRow.bloom';

import { ANA, LUIS, MEI, NOW, postUser } from './batch1SmokeFixture';
import {
  BATCH4_OXY_ANSWERS,
  SMOKE_ENGAGED_POST_ID,
  SMOKE_MEMBERSHIP_COMMUNITY_ID,
  SMOKE_MEMBERSHIP_TIER,
  SMOKE_VIEWER,
  createBatch4SmokeQueryClient,
  installBatch4StandIns,
} from './batch4SmokeFixture';
import { Section, SmokeOxy, SmokeSignedIn, Variant, failedView, smokeStyles } from './smokeKit';
import { SmokeRoute } from './smokeRoute';

export const SMOKE_VIEW_COUNT = 14;

/** A sheet's box: it fills its parent, which a scroll column has not. */
const SHEET_HEIGHT = 520;

/** A 1×1 PNG, so the alt-text sheet draws an image without reading the network. */
const PIXEL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';

const SOURCES = [
  { id: 'smoke-source-1', title: 'mc3b7 source', url: 'https://example.org/report' },
  { id: 'smoke-source-2', title: '', url: 'not a url' },
];

const SCHEDULE_AT = new Date(NOW + 2 * 86_400_000);
const SCHEDULE_OPTIONS = [
  { key: 'in-1h', label: 'mc3b7 in an hour', date: new Date(NOW + 3_600_000) },
  { key: 'tomorrow', label: 'mc3b7 tomorrow', date: new Date(NOW + 86_400_000) },
];
const formatLabel = (date: Date) => `mc3b7 ${date.toISOString().slice(0, 16)}`;

/** The smoke client, plus the known likers the row reads. */
function createMc3b7SmokeQueryClient() {
  const client = createBatch4SmokeQueryClient();
  client.setQueryData(viewerQueryKeys.knownLikers(SMOKE_VIEWER.id, SMOKE_ENGAGED_POST_ID), {
    likers: [ANA, LUIS, MEI].map(postUser),
    total: 14,
  });
  return client;
}

const noop = () => undefined;

export function Mc3b7SmokeEntry() {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const store = useStore();
  const [client] = useState(createMc3b7SmokeQueryClient);
  // Installed during the first draw, before any view reads what it stands in for.
  const [restore] = useState(() => installBatch4StandIns(store));
  useEffect(() => restore, [restore]);
  const [failed, setFailed] = useState<ReadonlySet<string>>(() => new Set());
  const [replyPermission, setReplyPermission] = useState<ReplyPermission[]>(['anyone']);
  const [quotesDisabled, setQuotesDisabled] = useState(false);
  const [sensitive, setSensitive] = useState(false);
  const [pollTitle, setPollTitle] = useState('mc3b7 poll');
  const [pollOptions, setPollOptions] = useState(['Android', 'Web']);

  // A view counts as failed once, however many of its variants throw.
  const onFail = useCallback((name: string) => {
    const view = failedView(name);
    setFailed((previous) => (previous.has(view) ? previous : new Set(previous).add(view)));
  }, []);

  return (
    <View
      testID="mc3b7-smoke"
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
                <Text style={smokeStyles.title}>Mention components batch 7 smoke (mc3b7)</Text>

                <Section name="EmojiPickerSheet" onFail={onFail} height={SHEET_HEIGHT}>
                  {toElement(EmojiPickerSheet({ onClose: noop, onSelectEmoji: noop }))}
                </Section>

                <Section name="AltTextSheet" onFail={onFail} height={SHEET_HEIGHT}>
                  {toElement(
                    AltTextSheet({
                      imageUrl: PIXEL,
                      languageTags: ['en', 'es'],
                      initialTag: 'en',
                      getAlt: (tag) => (tag === 'en' ? 'mc3b7 alt text' : ''),
                      onSave: noop,
                      onClose: noop,
                    }),
                  )}
                </Section>

                <Section name="SourcesSheet" onFail={onFail}>
                  <Variant name="SourcesSheet" label="two sources" onFail={onFail}>
                    {toElement(
                      SourcesSheet({
                        sources: SOURCES,
                        onAdd: noop,
                        onUpdate: noop,
                        onRemove: noop,
                        onClose: noop,
                        validateUrl: (url) => /^https?:\/\//.test(url),
                      }),
                    )}
                  </Variant>
                  <Variant name="SourcesSheet" label="empty (add action)" onFail={onFail}>
                    {toElement(
                      SourcesSheet({
                        sources: [],
                        onAdd: noop,
                        onUpdate: noop,
                        onRemove: noop,
                        onClose: noop,
                        validateUrl: () => true,
                      }),
                    )}
                  </Variant>
                </Section>

                <Section name="ComposeScheduleIndicator" onFail={onFail}>
                  <Variant name="ComposeScheduleIndicator" label="scheduled" onFail={onFail}>
                    {toElement(
                      ComposeScheduleIndicator({
                        scheduledLabel: 'mc3b7 Aug 2, 9:30 AM',
                        onPress: noop,
                      }),
                    )}
                  </Variant>
                  <Variant name="ComposeScheduleIndicator" label="now" onFail={onFail}>
                    {toElement(ComposeScheduleIndicator({ scheduledLabel: null, onPress: noop }))}
                  </Variant>
                </Section>

                <Section name="ComposeAltButton" onFail={onFail}>
                  {toElement(ComposeAltButton({ hasAlt: true, onPress: noop }))}
                  {toElement(ComposeAltButton({ hasAlt: false, raised: true, onPress: noop }))}
                </Section>

                <Section name="PollCreator" onFail={onFail}>
                  {toElement(
                    PollCreator({
                      pollTitle,
                      pollOptions,
                      onTitleChange: setPollTitle,
                      durationDays: 3,
                      onDurationChange: noop,
                      onOptionChange: (index, text) =>
                        setPollOptions((previous) =>
                          previous.map((option, at) => (at === index ? text : option)),
                        ),
                      onAddOption: () => setPollOptions((previous) => [...previous, '']),
                      onRemoveOption: (index) =>
                        setPollOptions((previous) => previous.filter((_, at) => at !== index)),
                      onRemove: noop,
                    }),
                  )}
                </Section>

                <Section name="InteractionSettingsPills" onFail={onFail}>
                  {toElement(
                    InteractionSettingsPills({
                      replyPermission,
                      quotesDisabled,
                      isSensitive: sensitive,
                      onReplyPermissionChange: setReplyPermission,
                      onQuotesDisabledChange: setQuotesDisabled,
                      onSensitiveToggle: () => setSensitive((previous) => !previous),
                    }),
                  )}
                  <Text>{`mc3b7 replies: ${replyPermission.join(',')}; quotes ${quotesDisabled ? 'off' : 'on'}; sensitive ${sensitive ? 'on' : 'off'}`}</Text>
                </Section>

                <Section name="LocationDisplay" onFail={onFail}>
                  {toElement(
                    LocationDisplay({
                      location: {
                        latitude: 41.3874,
                        longitude: 2.1686,
                        address: 'mc3b7 Barcelona',
                      },
                      onRemove: noop,
                    }),
                  )}
                </Section>

                <Section name="AttachmentCarouselItem" onFail={onFail}>
                  {toElement(
                    AttachmentCarouselItem({
                      attachmentKey: 'smoke-attachment',
                      index: 0,
                      total: 2,
                      onMove: noop,
                      onRemove: noop,
                      children: Embed(<Text>mc3b7 attachment</Text>),
                    }),
                  )}
                </Section>

                <Section name="ScheduleSheet" onFail={onFail} height={SHEET_HEIGHT}>
                  {toElement(
                    ScheduleSheet({
                      scheduledAt: SCHEDULE_AT,
                      options: SCHEDULE_OPTIONS,
                      onSelect: noop,
                      onClear: noop,
                      onClose: noop,
                      formatLabel,
                    }),
                  )}
                </Section>

                <Section name="PostArticlePreview" onFail={onFail}>
                  {toElement(
                    PostArticlePreview({
                      title: '  mc3b7 article title  ',
                      body: 'mc3b7 article body',
                    }),
                  )}
                </Section>

                <Section name="ReportModal" onFail={onFail} height={SHEET_HEIGHT}>
                  {toElement(ReportModal({ visible: true, onClose: noop, onSubmit: noop }))}
                </Section>

                <Section name="MembershipComposer" onFail={onFail}>
                  {toElement(
                    MembershipComposer({
                      communityId: SMOKE_MEMBERSHIP_COMMUNITY_ID,
                      manager: true,
                      tiers: [SMOKE_MEMBERSHIP_TIER],
                      onCreated: async () => undefined,
                    }),
                  )}
                </Section>

                <Section name="KnownLikersRow" onFail={onFail}>
                  {toElement(KnownLikersRow({ postId: SMOKE_ENGAGED_POST_ID }))}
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
