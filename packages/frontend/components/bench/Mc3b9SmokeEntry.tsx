/**
 * The mc3b9 smoke screen (`EXPO_PUBLIC_SMOKE=mc3b9`, mounted by `app/_layout.tsx`): the view
 * components batch 9 moves to `.bloom` (OriginPersonRow), over the app, so a native tester can
 * check a release Hermes build for crashes without signing in. The mc3b8 screen is the pattern.
 *
 * - Two people another network lists: one Oxy has not resolved (its follow control resolves on
 *   press) and one already resolved. Pressing a row looks the person up on the network: leave
 *   the rows alone, the check is that they draw.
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
import { useTheme } from '@oxy.so/bloom/theme';
import { Text } from '@oxy.so/bloom/typography';
import { toElement } from '@oxy.so/bloom-language/core';
import type { PostOriginPerson } from '@mention/shared-types';

// The view batch 9 moves to `.bloom`.
import { OriginPersonRow } from '@/components/Post/OriginPersonRow.bloom';

import {
  BATCH4_OXY_ANSWERS,
  SMOKE_VIEWER,
  createBatch4SmokeQueryClient,
  installBatch4StandIns,
} from './batch4SmokeFixture';
import { Section, SmokeOxy, SmokeSignedIn, Variant, failedView, smokeStyles } from './smokeKit';
import { SmokeRoute } from './smokeRoute';

export const SMOKE_VIEW_COUNT = 1;

const LISTED: PostOriginPerson = {
  key: 'did:plc:mc3b9smoke',
  handle: 'mc3b9.bsky.social@bsky.brid.gy',
  resolve: 'did:plc:mc3b9smoke',
  displayName: 'mc3b9 listed person',
};

const RESOLVED = {
  id: 'smoke-resolved-actor',
  handle: 'mc3b9@mastodon.social',
} as unknown as Parameters<typeof OriginPersonRow>[0]['actor'];

const noop = () => undefined;

export function Mc3b9SmokeEntry() {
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
      testID="mc3b9-smoke"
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
                <Text style={smokeStyles.title}>Mention components batch 9 smoke (mc3b9)</Text>

                <Section name="OriginPersonRow" onFail={onFail}>
                  <Variant name="OriginPersonRow" label="unresolved" onFail={onFail}>
                    {toElement(OriginPersonRow({ person: LISTED, onResolved: noop, onOpen: noop }))}
                  </Variant>
                  <Variant name="OriginPersonRow" label="resolved" onFail={onFail}>
                    {toElement(
                      OriginPersonRow({
                        person: {
                          ...LISTED,
                          key: 'smoke-resolved',
                          displayName: 'mc3b9 resolved person',
                        },
                        actor: RESOLVED,
                        onResolved: noop,
                        onOpen: noop,
                      }),
                    )}
                  </Variant>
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
