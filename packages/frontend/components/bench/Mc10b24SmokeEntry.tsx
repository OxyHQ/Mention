/**
 * The mc10b24 smoke screen (`EXPO_PUBLIC_SMOKE=mc10b24`, mounted by `app/_layout.tsx`): the views
 * components batch 24 moves to `.bloom`, over the app, so a native tester can check a release
 * Hermes build for crashes without signing in. The mc9b20 screen is the pattern.
 *
 * - VideoPreviewGrid lays five cards out in rows of two, the last row padded with an empty cell.
 * - SuggestedUsers offers the accounts similar to Omar (Ana, Luis and Mei; never Omar himself),
 *   seeded in this screen's query client; its × dismisses one. It is drawn through
 *   LazySuggestedUsers, as the profile, channel and pokes screens draw it.
 * - A view that throws draws `smoke:FAIL <Name> <message>` in its place; the last line is
 *   `smoke:done <drawn>/2`.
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

// The views batch 24 moves to `.bloom`, by the paths the app draws them through.
import { VideoPreviewGrid } from '@/components/videos/VideoPreviewCard';
import { SuggestedUsers } from '@/components/suggestions/LazySuggestedUsers';

import { viewerQueryKeys } from '@/lib/viewerQueryKeys';
import { ANA, LUIS, MEI, OMAR } from './batch1SmokeFixture';
import {
  BATCH4_OXY_ANSWERS,
  SMOKE_VIEWER,
  createBatch4SmokeQueryClient,
  installBatch4StandIns,
} from './batch4SmokeFixture';
import { Section, SmokeOxy, SmokeSignedIn, failedView, smokeStyles } from './smokeKit';
import { SmokeRoute } from './smokeRoute';

export const SMOKE_VIEW_COUNT = 2;

/** The smoke client, plus the accounts similar to Omar (Omar first: the row leaves him out). */
function createMc10b24SmokeQueryClient() {
  const client = createBatch4SmokeQueryClient();
  client.setQueryData(viewerQueryKeys.similarProfiles(SMOKE_VIEWER.id, OMAR.id), [
    OMAR,
    ANA,
    LUIS,
    MEI,
  ]);
  return client;
}

function GridCard({ label }: { label: string }) {
  const theme = useTheme();
  return (
    <View style={[styles.card, { backgroundColor: theme.colors.border }]}>
      <Text>{label}</Text>
    </View>
  );
}

export function Mc10b24SmokeEntry() {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const store = useStore();
  const [client] = useState(createMc10b24SmokeQueryClient);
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
      testID="mc10b24-smoke"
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
                <Text style={smokeStyles.title}>Mention components batch 24 smoke (mc10b24)</Text>

                <Section name="VideoPreviewGrid" onFail={onFail}>
                  <VideoPreviewGrid
                    columns={2}
                    cards={['one', 'two', 'three', 'four', 'five'].map((label) => (
                      <GridCard key={label} label={`card ${label}`} />
                    ))}
                  />
                </Section>

                <Section name="SuggestedUsers" onFail={onFail}>
                  <SuggestedUsers sourceUserId={OMAR.id} title="mc10b24 people like Omar" />
                </Section>

                <Text testID="smoke-done" style={smokeStyles.caption}>
                  {`smoke:done ${SMOKE_VIEW_COUNT - failed.size}/${SMOKE_VIEW_COUNT}`}
                </Text>

                <Button testID="mc10b24-show-app" onPress={() => setHidden(true)}>
                  mc10b24 show app
                </Button>
              </ScrollView>
            </SmokeRoute>
          </SmokeOxy>
        </SmokeSignedIn>
      </QueryClientProvider>
    </View>
  );
}

const styles = StyleSheet.create({ card: { height: 64, justifyContent: 'center', padding: 8 } });
