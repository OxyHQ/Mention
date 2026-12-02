/**
 * The mc5b12 smoke screen (`EXPO_PUBLIC_SMOKE=mc5b12`, mounted by `app/_layout.tsx`): the views
 * components batch 12 moves to `.bloom`, over the app, so a native tester can check a release
 * Hermes build for crashes without signing in. The mc4b11 screen is the pattern.
 *
 * - The About and Live presence settings pages draw as the settings route draws them, with the
 *   live-presence preference seeded (nothing reaches Syra).
 * - AboutNoteSheet and WriteNoteSheet draw a sample note and post. The tester types
 *   `https://example.com` into WriteNoteSheet's source field and some text into its note: the
 *   Submit button turns on (the hand-written link check).
 * - MentionSettingsModal is the web settings dialog; on native the settings route draws the same
 *   pages: the tester presses `mc5b12 show app`, opens Settings, then About and Live presence.
 * - A view that throws draws `smoke:FAIL <Name> <message>` in its place; the last line is
 *   `smoke:done <drawn>/4`.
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

// The views batch 12 moves to `.bloom` (MentionSettingsModal is checked on the app, see above).
import { AboutNoteSheet } from '@/components/CommunityNotes/AboutNoteSheet.bloom';
import { WriteNoteSheet } from '@/components/CommunityNotes/WriteNoteSheet.bloom';
import { AboutScreen } from '@/components/settings/pages/about.bloom';
import { LivePresenceScreen } from '@/components/settings/pages/live-presence.bloom';

import {
  type MentionSettingsActions,
  MentionSettingsContext,
} from '@/context/MentionSettingsContext';
import { viewerQueryKeys } from '@/lib/viewerQueryKeys';
import {
  BATCH4_OXY_ANSWERS,
  SMOKE_NOTES_TO_RATE,
  SMOKE_VIEWER,
  createBatch4SmokeQueryClient,
  installBatch4StandIns,
} from './batch4SmokeFixture';
import { Section, SmokeOxy, SmokeSignedIn, failedView, smokeStyles } from './smokeKit';
import { SmokeRoute } from './smokeRoute';

export const SMOKE_VIEW_COUNT = 4;

const noop = () => undefined;

/** The settings dialog's actions, standing still: no press here opens or moves anything. */
const SETTINGS_ACTIONS: MentionSettingsActions = {
  open: noop,
  close: noop,
  page: 'about',
  navigate: noop,
  afterClose: noop,
};

/** Batch 4's client, plus the live-presence preference the page reads. */
function createBatch12SmokeQueryClient() {
  const client = createBatch4SmokeQueryClient();
  client.setQueryData(viewerQueryKeys.livePresence(SMOKE_VIEWER.id), 'speaking');
  return client;
}

export function Mc5b12SmokeEntry() {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const store = useStore();
  const [client] = useState(createBatch12SmokeQueryClient);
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

  const [entry] = SMOKE_NOTES_TO_RATE;

  return (
    <View
      testID="mc5b12-smoke"
      style={[StyleSheet.absoluteFill, { backgroundColor: theme.colors.background }]}
    >
      <QueryClientProvider client={client}>
        <SmokeSignedIn viewer={SMOKE_VIEWER}>
          <SmokeOxy answers={BATCH4_OXY_ANSWERS}>
            <MentionSettingsContext.Provider value={SETTINGS_ACTIONS}>
              {/* Every view sits on a route of its own: no press here moves the app. */}
              <SmokeRoute pathname="/smoke">
                <ScrollView
                  contentContainerStyle={{
                    paddingTop: insets.top + 12,
                    paddingBottom: insets.bottom + 48,
                  }}
                  keyboardShouldPersistTaps="handled"
                >
                  <Text style={smokeStyles.title}>Mention components batch 12 smoke (mc5b12)</Text>

                  <Section name="AboutScreen" onFail={onFail}>
                    {toElement(AboutScreen())}
                  </Section>

                  <Section name="LivePresenceScreen" onFail={onFail}>
                    {toElement(LivePresenceScreen())}
                  </Section>

                  <Section name="AboutNoteSheet" onFail={onFail} height={720}>
                    {toElement(AboutNoteSheet({ note: entry.note, onRate: noop, onClose: noop }))}
                  </Section>

                  <Section name="WriteNoteSheet" onFail={onFail} height={820}>
                    {toElement(WriteNoteSheet({ post: entry.post, onSubmit: noop, onClose: noop }))}
                  </Section>

                  <Text testID="smoke-done" style={smokeStyles.caption}>
                    {`smoke:done ${SMOKE_VIEW_COUNT - failed.size}/${SMOKE_VIEW_COUNT}`}
                  </Text>

                  <Button testID="mc5b12-show-app" onPress={() => setHidden(true)}>
                    mc5b12 show app
                  </Button>
                </ScrollView>
              </SmokeRoute>
            </MentionSettingsContext.Provider>
          </SmokeOxy>
        </SmokeSignedIn>
      </QueryClientProvider>
    </View>
  );
}
