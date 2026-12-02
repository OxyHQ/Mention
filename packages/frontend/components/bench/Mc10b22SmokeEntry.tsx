/**
 * The mc10b22 smoke screen (`EXPO_PUBLIC_SMOKE=mc10b22`, mounted by `app/_layout.tsx`): the view
 * components batch 22 moves to `.bloom`, over the app, so a native tester can check a release
 * Hermes build for crashes without signing in. The mc9b20 screen is the pattern.
 *
 * - UnpublishedSheet draws its drafts tab with one account draft, and its scheduled tab (count 2)
 *   holds two scheduled posts; both lists are seeded in this screen's query client. Tapping the
 *   "Scheduled" tab switches lists, and a row opens its preview in place. Close does nothing here.
 * - A view that throws draws `smoke:FAIL <Name> <message>` in its place; the last line is
 *   `smoke:done <drawn>/1`.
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
import { toElement } from '@oxy.so/bloom-language/core';

// The view batch 22 moves to `.bloom`.
import { UnpublishedSheet } from '@/components/Compose/UnpublishedSheet.bloom';

import { viewerQueryKeys } from '@/lib/viewerQueryKeys';
import {
  BATCH4_OXY_ANSWERS,
  SMOKE_VIEWER,
  createBatch4SmokeQueryClient,
  installBatch4StandIns,
  post,
} from './batch4SmokeFixture';
import { Section, SmokeOxy, SmokeSignedIn, failedView, smokeStyles } from './smokeKit';
import { SmokeRoute } from './smokeRoute';

export const SMOKE_VIEW_COUNT = 1;

const noop = () => undefined;

const IN_AN_HOUR = new Date(Date.now() + 60 * 60 * 1000).toISOString();
const TOMORROW = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();

const SCHEDULED = [
  {
    ...post('scheduled-1', SMOKE_VIEWER, 'The market opens at nine'),
    status: 'scheduled',
    scheduledFor: IN_AN_HOUR,
  },
  {
    ...post('scheduled-2', SMOKE_VIEWER, 'Tomorrow: the bike ride'),
    status: 'scheduled',
    scheduledFor: TOMORROW,
  },
];
const SERVER_DRAFTS = [
  { ...post('draft-1', SMOKE_VIEWER, 'A draft about the river walk'), status: 'draft' },
];

/** The smoke client, plus the viewer's scheduled posts and account drafts. */
function createMc10b22SmokeQueryClient() {
  const client = createBatch4SmokeQueryClient();
  client.setQueryData(viewerQueryKeys.scheduledPosts(SMOKE_VIEWER.id), SCHEDULED);
  client.setQueryData(viewerQueryKeys.serverDrafts(SMOKE_VIEWER.id), SERVER_DRAFTS);
  return client;
}

export function Mc10b22SmokeEntry() {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const store = useStore();
  const [client] = useState(createMc10b22SmokeQueryClient);
  // Installed during the first draw, before any view reads what it stands in for.
  const [restore] = useState(() => installBatch4StandIns(store));
  useEffect(() => restore, [restore]);
  const [failed, setFailed] = useState<ReadonlySet<string>>(() => new Set());
  const [hidden, setHidden] = useState(false);

  // A view counts as failed once, however many of its variants throw.
  const onFail = useCallback((name: string) => {
    const view = failedView(name);
    setFailed((previous) => (previous.has(view) ? previous : new Set(previous).add(view)));
  }, []);

  if (hidden) return null;

  return (
    <View
      testID="mc10b22-smoke"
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
                keyboardShouldPersistTaps="handled"
              >
                <Text style={smokeStyles.title}>Mention components batch 22 smoke (mc10b22)</Text>

                <Section name="UnpublishedSheet" onFail={onFail} height={600}>
                  {toElement(
                    UnpublishedSheet({ onClose: noop, onLoadDraft: noop, currentDraftId: null }),
                  )}
                </Section>

                <Text testID="smoke-done" style={smokeStyles.caption}>
                  {`smoke:done ${SMOKE_VIEW_COUNT - failed.size}/${SMOKE_VIEW_COUNT}`}
                </Text>

                <Button testID="mc10b22-show-app" onPress={() => setHidden(true)}>
                  mc10b22 show app
                </Button>
              </ScrollView>
            </SmokeRoute>
          </SmokeOxy>
        </SmokeSignedIn>
      </QueryClientProvider>
    </View>
  );
}
