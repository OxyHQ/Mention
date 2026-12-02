/**
 * The mc5p2353 smoke screen (`EXPO_PUBLIC_SMOKE=mc5p2353`, mounted by `app/_layout.tsx`): the
 * views #2353 (components batch 6) moves to `.bloom`, over the app, so a native tester can check a
 * release Hermes build for crashes without signing in. The mc5b14 screen is the pattern.
 *
 * - PrivateMentionRow draws the sample private-mention conversations (batch 4's seeded page).
 * - CheckoutFixtureSheet draws the local Plus checkout preview (no payment reaches anything).
 * - CodePickerDialog opens over the app with four countries, Spain selected. The tester types
 *   "fr" into its search: only France stays; picking it closes the dialog.
 * - A view that throws draws `smoke:FAIL <Name> <message>` in its place; the last line is
 *   `smoke:done <drawn>/3`.
 *
 * Smoke only; never merged.
 */
import { useCallback, useEffect, useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { QueryClientProvider } from '@tanstack/react-query';
import type { PrivateMentionConversationsResponse } from '@mention/shared-types';
import { useStore } from '@oxy.so/bloom-data';
import { Button } from '@oxy.so/bloom/button';
import { useTheme } from '@oxy.so/bloom/theme';
import { Text } from '@oxy.so/bloom/typography';
import { toElement } from '@oxy.so/bloom-language/core';

// The views #2353 moves to `.bloom`.
import { CodePickerDialog } from '@/components/Jobs/CodePickerDialog.bloom';
import { CheckoutFixtureSheet } from '@/components/payments/CheckoutFixtureSheet.bloom';
import { PrivateMentionRow } from '@/components/privateMentions/PrivateMentionRow.bloom';

import { viewerQueryKeys } from '@/lib/viewerQueryKeys';
import {
  BATCH4_OXY_ANSWERS,
  SMOKE_VIEWER,
  createBatch4SmokeQueryClient,
  installBatch4StandIns,
} from './batch4SmokeFixture';
import { Section, SmokeOxy, SmokeSignedIn, failedView, smokeStyles } from './smokeKit';
import { SmokeRoute } from './smokeRoute';

export const SMOKE_VIEW_COUNT = 3;

const noop = () => undefined;

const COUNTRIES = [
  { code: 'ES', name: 'Spain' },
  { code: 'FR', name: 'France' },
  { code: 'DE', name: 'Germany' },
  { code: 'PT', name: 'Portugal' },
];

export function Mc5p2353SmokeEntry() {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const store = useStore();
  const [client] = useState(createBatch4SmokeQueryClient);
  // Installed during the first draw, before any view reads what it stands in for.
  const [restore] = useState(() => installBatch4StandIns(store));
  useEffect(() => restore, [restore]);
  const [failed, setFailed] = useState<ReadonlySet<string>>(() => new Set());
  const [hidden, setHidden] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(true);
  const [country, setCountry] = useState<string | null>('ES');

  // A view counts as failed once, however many of its variants throw.
  const onFail = useCallback((name: string) => {
    const view = failedView(name);
    setFailed((previous) => (previous.has(view) ? previous : new Set(previous).add(view)));
  }, []);

  if (hidden) return null;

  const conversations =
    client.getQueryData<{ pages: PrivateMentionConversationsResponse[] }>(
      viewerQueryKeys.privateMentions(SMOKE_VIEWER.id),
    )?.pages[0]?.items ?? [];

  return (
    <View
      testID="mc5p2353-smoke"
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
                <Text style={smokeStyles.title}>Mention #2353 smoke (mc5p2353)</Text>

                <Section name="PrivateMentionRow" onFail={onFail}>
                  {conversations.map((conversation) =>
                    toElement(
                      PrivateMentionRow({ conversation, viewerId: SMOKE_VIEWER.id }),
                      conversation.rootId,
                    ),
                  )}
                </Section>

                <Section name="CheckoutFixtureSheet" onFail={onFail} height={720}>
                  {toElement(CheckoutFixtureSheet({ onClose: noop }))}
                </Section>

                <Section name="CodePickerDialog" onFail={onFail}>
                  <Text>{`mc5p2353 country: ${country ?? 'none'}`}</Text>
                  <Button testID="mc5p2353-open-picker" onPress={() => setPickerOpen(true)}>
                    mc5p2353 open picker
                  </Button>
                  {toElement(
                    CodePickerDialog({
                      open: pickerOpen,
                      title: 'Country',
                      searchLabel: 'Search countries',
                      options: COUNTRIES,
                      selected: country,
                      onSelect: (code: string) => {
                        setCountry(code);
                        setPickerOpen(false);
                      },
                      onClose: () => setPickerOpen(false),
                    }),
                  )}
                </Section>

                <Text testID="smoke-done" style={smokeStyles.caption}>
                  {`smoke:done ${SMOKE_VIEW_COUNT - failed.size}/${SMOKE_VIEW_COUNT}`}
                </Text>

                <Button testID="mc5p2353-show-app" onPress={() => setHidden(true)}>
                  mc5p2353 show app
                </Button>
              </ScrollView>
            </SmokeRoute>
          </SmokeOxy>
        </SmokeSignedIn>
      </QueryClientProvider>
    </View>
  );
}
