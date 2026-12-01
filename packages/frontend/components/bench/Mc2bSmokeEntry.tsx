/**
 * The mc2b smoke screen (`EXPO_PUBLIC_SMOKE=mc2b`, mounted by `app/_layout.tsx`): the views Mention
 * #2342 moves to `.bloom`, in one scrollable column over the app, so a native tester can check a
 * release Hermes build for crashes without signing in. The mc2 screen (`Mc2SmokeEntry`, #2341) is
 * the pattern; its pieces are shared (`smokeKit`, `smokeRoute`, `batch4SmokeFixture`).
 *
 * - Each view comes from the module path the app imports it by, so the bundle compiles the real
 *   `.bloom` modules.
 * - The six drawn: the feed, For you and notification settings pages, DataExportButton,
 *   ComposeIdentityHeader, and ReplySettingsMenuItems through the composer's own menu
 *   (`ReplySettingsMenu`). The menu draws closed; the tester opens it with its trigger,
 *   `mc2b reply options`. The seventh file, RealtimePostsBridge, draws nothing: it is checked
 *   in a plain build, where `app/(app)/_layout` mounts it.
 * - The views draw as a signed-in viewer that exists only on this screen (`SmokeSignedIn`); every
 *   query they read is answered in this screen's own React Query client (the settings document
 *   from batch 4's fixture, an empty For you tuning, an empty "less like this" list). The screen reads no network unless the
 *   tester presses something that writes (DataExportButton downloads; leave it alone).
 * - A view that throws draws `smoke:FAIL <Name> <message>` in its place and logs the error; the
 *   rest still draw. Each view has a `smoke:<Name>` caption; the last line is
 *   `smoke:done <drawn>/6`.
 *
 * Smoke only; never merged.
 */
import { useCallback, useEffect, useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { QueryClientProvider } from '@tanstack/react-query';
import { useStore } from '@oxy.so/bloom-data';
import { Button } from '@oxy.so/bloom/button';
import { useTheme } from '@oxy.so/bloom/theme';
import { Text } from '@oxy.so/bloom/typography';
import { Embed, toElement } from '@oxy.so/bloom-language/core';
import type { ReplyPermission } from '@mention/shared-types';
import { viewerQueryKeys } from '@/lib/viewerQueryKeys';

// The views #2342 moves to `.bloom`.
import { FeedSettingsScreen } from '@/components/settings/pages/feed.bloom';
import { ForYouTuningScreen } from '@/components/settings/pages/for-you.bloom';
import { NotificationSettingsScreen } from '@/components/settings/pages/notifications.bloom';
import { DataExportButton } from '@/components/settings/DataExportButton.bloom';
import { ComposeIdentityHeader } from '@/components/Compose/ComposeIdentityHeader.bloom';
// ReplySettingsMenuItems, as the composer reaches it: inside its menu.
import { ReplySettingsMenu } from '@/components/Compose/ReplySettingsMenu';

import { ANA, LUIS } from './batch1SmokeFixture';
import {
  BATCH4_OXY_ANSWERS,
  SMOKE_VIEWER,
  createBatch4SmokeQueryClient,
  installBatch4StandIns,
} from './batch4SmokeFixture';
import { Section, SmokeOxy, SmokeSignedIn, failedView, smokeStyles } from './smokeKit';
import { SmokeRoute } from './smokeRoute';

export const SMOKE_VIEW_COUNT = 6;

/** A settings page's box: it fills its parent, which a scroll column has not. */
const PAGE_HEIGHT = 560;

/** The collaborators ComposeIdentityHeader names beside the viewer. */
const COLLABORATORS = [ANA, LUIS].map((user) => ({
  id: user.id,
  username: user.username,
  displayName: user.name?.displayName ?? undefined,
}));

/** The smoke client, plus what the For you and feed pages read beyond the settings document. */
function createMc2bSmokeQueryClient() {
  const client = createBatch4SmokeQueryClient();
  client.setQueryData(viewerQueryKeys.feedTuning(SMOKE_VIEWER.id), {});
  // The feed page's "less like this" section: offered, nothing marked yet.
  client.setQueryData(viewerQueryKeys.lessLikeThisAvailability(SMOKE_VIEWER.id), true);
  client.setQueryData(viewerQueryKeys.lessLikeThisList(SMOKE_VIEWER.id), {
    pages: [{ items: [], nextCursor: undefined }],
    pageParams: [undefined],
  });
  return client;
}

export function Mc2bSmokeEntry() {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const store = useStore();
  const [client] = useState(createMc2bSmokeQueryClient);
  // Installed during the first draw, before any view reads what it stands in for.
  const [restore] = useState(() => installBatch4StandIns(store));
  useEffect(() => restore, [restore]);
  const [failed, setFailed] = useState<ReadonlySet<string>>(() => new Set());
  const [replyPermission, setReplyPermission] = useState<ReplyPermission[]>(['anyone']);
  const [quotesDisabled, setQuotesDisabled] = useState(false);

  // A view counts as failed once, however many of its variants throw.
  const onFail = useCallback((name: string) => {
    const view = failedView(name);
    setFailed((previous) => (previous.has(view) ? previous : new Set(previous).add(view)));
  }, []);

  return (
    <View
      testID="mc2b-smoke"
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
                <Text style={smokeStyles.title}>Mention #2342 smoke (mc2b)</Text>

                <Section name="FeedSettingsScreen" onFail={onFail} height={PAGE_HEIGHT}>
                  {toElement(FeedSettingsScreen())}
                </Section>

                <Section name="ForYouTuningScreen" onFail={onFail} height={PAGE_HEIGHT}>
                  {toElement(ForYouTuningScreen())}
                </Section>

                <Section name="NotificationSettingsScreen" onFail={onFail} height={PAGE_HEIGHT}>
                  {toElement(NotificationSettingsScreen())}
                </Section>

                <Section name="DataExportButton" onFail={onFail}>
                  {toElement(DataExportButton())}
                </Section>

                <Section name="ComposeIdentityHeader" onFail={onFail}>
                  {toElement(
                    ComposeIdentityHeader({
                      publishAs: undefined,
                      collaborators: COLLABORATORS,
                      timeSlot: Embed(<Text>mc2b time slot</Text>),
                      children: Embed(<Text>mc2b composer body</Text>),
                    }),
                  )}
                </Section>

                <Section name="ReplySettingsMenuItems" onFail={onFail}>
                  <ReplySettingsMenu
                    replyPermission={replyPermission}
                    onReplyPermissionChange={setReplyPermission}
                    quotesDisabled={quotesDisabled}
                    onQuotesDisabledChange={setQuotesDisabled}
                  >
                    <Button testID="mc2b-reply-options">mc2b reply options</Button>
                  </ReplySettingsMenu>
                  <Text>{`mc2b replies: ${replyPermission.join(',')}; quotes ${quotesDisabled ? 'off' : 'on'}`}</Text>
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
