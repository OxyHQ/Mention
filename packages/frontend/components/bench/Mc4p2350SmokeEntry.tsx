/**
 * The mc4p2350 smoke screen (`EXPO_PUBLIC_SMOKE=mc4p2350`, mounted by `app/_layout.tsx`): what
 * #2350 (components batch 5) moves to `.bloom`, over the app, so a native tester can check a
 * release Hermes build for crashes without signing in. The mc4b11 screen is the pattern.
 *
 * - SavedPostsList (the platform fork) draws three sample posts.
 * - The rest needs the tabs navigator, so it is checked on the app: the tester presses
 *   `mc4p2350 show app`, which hides this screen, then opens the Write tab (LazyComposeScreen: a
 *   skeleton, then the composer or its sign-in prompt), the camera tab (CameraPage: allow or deny
 *   the permission, either draws a page) and a video's replies on Watch (LazyVideoReplies).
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

// What #2350 moves to `.bloom` that draws outside the tabs (the rest is checked on the app).
import { SavedPostsList } from '@/components/saved/SavedPostsList';

import { ANA, LUIS, MEI } from './batch1SmokeFixture';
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

const SAVED = [
  post('mc4p2350-saved-1', ANA, 'mc4p2350 saved post one'),
  post('mc4p2350-saved-2', LUIS, 'mc4p2350 saved post two'),
  post('mc4p2350-saved-3', MEI, 'mc4p2350 saved post three'),
];

export function Mc4p2350SmokeEntry() {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const store = useStore();
  const [client] = useState(createBatch4SmokeQueryClient);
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
      testID="mc4p2350-smoke"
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
                <Text style={smokeStyles.title}>Mention #2350 smoke (mc4p2350)</Text>

                <Section name="SavedPostsList" onFail={onFail} height={520}>
                  {toElement(
                    SavedPostsList({
                      restorationKey: 'mc4p2350-saved',
                      posts: SAVED,
                      empty: null,
                      footer: null,
                      hasNextPage: false,
                      onEndReached: noop,
                      onLongPress: noop,
                    }),
                  )}
                </Section>

                <Text testID="smoke-done" style={smokeStyles.caption}>
                  {`smoke:done ${SMOKE_VIEW_COUNT - failed.size}/${SMOKE_VIEW_COUNT}`}
                </Text>

                <Button testID="mc4p2350-show-app" onPress={() => setHidden(true)}>
                  mc4p2350 show app
                </Button>
              </ScrollView>
            </SmokeRoute>
          </SmokeOxy>
        </SmokeSignedIn>
      </QueryClientProvider>
    </View>
  );
}
