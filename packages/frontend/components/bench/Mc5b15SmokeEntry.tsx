/**
 * The mc5b15 smoke screen (`EXPO_PUBLIC_SMOKE=mc5b15`, mounted by `app/_layout.tsx`): the views
 * components batch 15 moves to `.bloom`, over the app, so a native tester can check a release
 * Hermes build for crashes. The mc5b14 screen is the pattern.
 *
 * - AppRootErrorBoundary draws twice: around a child that draws (its text shows) and around one
 *   that throws (Mention's illustrated recovery since #2325: the "unavailable" art, the title,
 *   Retry and Copy error details, in a scroll area; nothing past the section breaks).
 * - DeckHomeEntry draws its child (the deck policy only acts at `/` on a wide screen).
 * - WelcomeRedirectGate draws nothing for this viewer (the seeded settings say the welcome flow is
 *   done), so the app does not move.
 * - A view that throws past its own boundary draws `smoke:FAIL <Name> <message>`; the last line is
 *   `smoke:done <drawn>/3`.
 * - Then `mc5b15 show app`: the app shell (wrapped by the root boundary) and the home tab draw.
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

// The views batch 15 moves to `.bloom`.
import { AppRootErrorBoundary } from '@/components/AppRootErrorBoundary.bloom';
import { WelcomeRedirectGate } from '@/components/WelcomeRedirectGate.bloom';
import { DeckHomeEntry } from '@/components/deck/DeckHomeEntry.bloom';

import {
  BATCH4_OXY_ANSWERS,
  SMOKE_VIEWER,
  createBatch4SmokeQueryClient,
  installBatch4StandIns,
} from './batch4SmokeFixture';
import { Section, SmokeOxy, SmokeSignedIn, Variant, failedView, smokeStyles } from './smokeKit';
import { SmokeRoute } from './smokeRoute';

export const SMOKE_VIEW_COUNT = 3;

/** A child that throws while drawing, for the boundary to catch. */
function Thrower(): never {
  throw new Error('mc5b15 thrown on purpose');
}

export function Mc5b15SmokeEntry() {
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
      testID="mc5b15-smoke"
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
                <Text style={smokeStyles.title}>Mention components batch 15 smoke (mc5b15)</Text>

                <Section name="AppRootErrorBoundary" onFail={onFail}>
                  <Variant name="AppRootErrorBoundary" label="child draws" onFail={onFail}>
                    {toElement(
                      AppRootErrorBoundary({
                        children: Embed(<Text>mc5b15 inside the boundary</Text>),
                      }),
                    )}
                  </Variant>
                  <Variant
                    name="AppRootErrorBoundary"
                    label="child throws"
                    onFail={onFail}
                    height={360}
                  >
                    {toElement(AppRootErrorBoundary({ children: Embed(<Thrower />) }))}
                  </Variant>
                </Section>

                <Section name="DeckHomeEntry" onFail={onFail}>
                  {toElement(DeckHomeEntry({ children: Embed(<Text>mc5b15 deck child</Text>) }))}
                </Section>

                <Section name="WelcomeRedirectGate" onFail={onFail}>
                  {toElement(WelcomeRedirectGate())}
                  <Text>mc5b15 no redirect</Text>
                </Section>

                <Text testID="smoke-done" style={smokeStyles.caption}>
                  {`smoke:done ${SMOKE_VIEW_COUNT - failed.size}/${SMOKE_VIEW_COUNT}`}
                </Text>

                <Button testID="mc5b15-show-app" onPress={() => setHidden(true)}>
                  mc5b15 show app
                </Button>
              </ScrollView>
            </SmokeRoute>
          </SmokeOxy>
        </SmokeSignedIn>
      </QueryClientProvider>
    </View>
  );
}
