/**
 * Smoke screen for components batch 38 (#2458), `EXPO_PUBLIC_SMOKE=mc24b38`: the Plus settings page,
 * GoldCheckSettings and the topic widgets over the app, signed in with sample data, for crash
 * checks on a release build. A view that throws draws `smoke:FAIL <Name> <message>` in its place;
 * the last line is `smoke:done <drawn>/3`. Smoke only, never merged.
 *
 * - The Plus page draws one sample Plus subscription with no withdrawal (its session is the stand-in
 *   `smoke-session`, nothing reaches billing).
 * - GoldCheckSettings draws its switch for a 100-trust viewer whose check is enabled. It draws
 *   nothing when the build has no Plus product configured (`MENTION_PLUS_PRODUCT_ID`): still a
 *   crash check, and the caption still shows.
 * - TopicInlineWidgets (what the native topic screen draws) draws the people, movement and related
 *   widgets of a sample topic.
 */
import type { ProductSubscriptionSummary } from '@oxy.so/contracts';
import type { TrendTopicResponse } from '@mention/shared-types';
import type { User } from '@oxy.so/core';
import { type ReactNode, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { QueryClientProvider } from '@tanstack/react-query';
import { useStore } from '@oxy.so/bloom-data';
import { Button } from '@oxy.so/bloom/button';
import { useTheme } from '@oxy.so/bloom/theme';
import { Text } from '@oxy.so/bloom/typography';
import { toElement } from '@oxy.so/bloom-language/core';

import { GoldCheckSettings } from '@/components/settings/GoldCheckSettings.bloom';
import { PlusSettingsPage } from '@/components/settings/pages/plus.bloom';
import { TopicInlineWidgets } from '@/components/topic/TopicWidgets.bloom';
import { MENTION_PLUS_CAPABILITY_KEY, MENTION_PLUS_PRODUCT_ID } from '@/config';
import { publicQueryKeys, viewerQueryKeys } from '@/lib/viewerQueryKeys';

import { ANA, LUIS, postUser } from './batch1SmokeFixture';
import {
  BATCH4_OXY_ANSWERS,
  SMOKE_VIEWER,
  createBatch4SmokeQueryClient,
  installBatch4StandIns,
} from './batch4SmokeFixture';
import { Section, SmokeOxy, SmokeSignedIn, failedView, smokeStyles } from './smokeKit';
import { SmokeRoute } from './smokeRoute';
import { OxyRuntimeContext } from './smokeRuntimeHandle';

export const SMOKE_VIEW_COUNT = 3;

const SMOKE_SESSION_ID = 'smoke-session';
const SMOKE_TERM = 'mc24b38';

/** The Gold check is offered only at full trust. */
const GOLD_VIEWER = { ...SMOKE_VIEWER, trustScore: 100 } as unknown as User;

const SMOKE_SUBSCRIPTION = {
  sourceId: 'mc24b38-source',
  status: 'active',
  canCancel: true,
  cancelAtPeriodEnd: false,
  period: { start: '2026-12-01T00:00:00.000Z', end: '2027-01-01T00:00:00.000Z' },
  offers: [
    {
      origin: 'individual',
      offerId: 'mention-plus-monthly',
      products: [{ id: 'mention' }],
    },
  ],
} as unknown as ProductSubscriptionSummary;

const SMOKE_TOPIC = {
  term: SMOKE_TERM,
  displayName: 'mc24b38 topic',
  updatedAt: '2026-12-02T20:00:00.000Z',
  volume: 1520,
  authorCount: 87,
  momentum: 0.42,
  series: [3, 8, 5, 13, 21, 18],
  topAuthors: [ANA, LUIS].map(postUser),
  related: [
    { term: 'mc24b38-related', displayName: 'mc24b38 related', volume: 240, authorCount: 12 },
  ],
} as unknown as TrendTopicResponse;

/** Batch 4's client, plus the reads batch 38's views make. */
function createBatch38SmokeQueryClient() {
  const client = createBatch4SmokeQueryClient();
  for (const viewer of [SMOKE_VIEWER, GOLD_VIEWER]) {
    client.setQueryData(
      viewerQueryKeys.mentionPlusAccess(
        viewer.id,
        SMOKE_SESSION_ID,
        MENTION_PLUS_PRODUCT_ID || undefined,
        MENTION_PLUS_CAPABILITY_KEY || undefined,
      ),
      true,
    );
  }
  client.setQueryData(viewerQueryKeys.mentionPlusSubscriptions(SMOKE_VIEWER.id, SMOKE_SESSION_ID), [
    SMOKE_SUBSCRIPTION,
  ]);
  client.setQueryData(
    viewerQueryKeys.mentionPlusWithdrawals(SMOKE_VIEWER.id, SMOKE_SESSION_ID),
    [],
  );
  client.setQueryData(viewerQueryKeys.settings(GOLD_VIEWER.id), {
    appearance: { goldReputationCheck: true },
  });
  client.setQueryData(publicQueryKeys.reputationCheck(GOLD_VIEWER.id), {
    enabled: true,
    gold: true,
  });
  client.setQueryData(publicQueryKeys.trendTopic(SMOKE_TERM), SMOKE_TOPIC);
  return client;
}

/** Its children see the stand-in session id (`useOxy().activeSessionId`). */
function SmokeSession({ children }: { children: ReactNode }) {
  const real = useContext(OxyRuntimeContext);
  const value = useMemo(
    () => (real ? { ...real, activeSessionId: SMOKE_SESSION_ID } : real),
    [real],
  );
  return <OxyRuntimeContext.Provider value={value}>{children}</OxyRuntimeContext.Provider>;
}

export function Mc24b38SmokeEntry() {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const store = useStore();
  const [client] = useState(createBatch38SmokeQueryClient);
  const [restore] = useState(() => installBatch4StandIns(store));
  useEffect(() => restore, [restore]);
  const [failed, setFailed] = useState<ReadonlySet<string>>(() => new Set());
  const [hidden, setHidden] = useState(false);

  const onFail = useCallback((name: string) => {
    const view = failedView(name);
    setFailed((previous) => (previous.has(view) ? previous : new Set(previous).add(view)));
  }, []);

  if (hidden) return null;

  return (
    <View
      testID="mc24b38-smoke"
      style={[StyleSheet.absoluteFill, { backgroundColor: theme.colors.background }]}
    >
      <QueryClientProvider client={client}>
        <SmokeOxy answers={BATCH4_OXY_ANSWERS}>
          <SmokeSession>
            {/* Every view sits on a route of its own: no press here moves the app. */}
            <SmokeRoute pathname="/smoke">
              <ScrollView
                contentContainerStyle={{
                  paddingTop: insets.top + 12,
                  paddingBottom: insets.bottom + 48,
                }}
              >
                <Text style={smokeStyles.title}>Mention components batch 38 smoke (mc24b38)</Text>

                <Section name="PlusSettingsPage" onFail={onFail}>
                  <SmokeSignedIn viewer={SMOKE_VIEWER}>
                    {toElement(PlusSettingsPage())}
                  </SmokeSignedIn>
                </Section>

                <Section name="GoldCheckSettings" onFail={onFail}>
                  <SmokeSignedIn viewer={GOLD_VIEWER}>
                    {toElement(GoldCheckSettings())}
                  </SmokeSignedIn>
                </Section>

                <Section name="TopicInlineWidgets" onFail={onFail}>
                  {toElement(TopicInlineWidgets({ term: SMOKE_TERM }))}
                </Section>

                <Text testID="smoke-done" style={smokeStyles.caption}>
                  {`smoke:done ${SMOKE_VIEW_COUNT - failed.size}/${SMOKE_VIEW_COUNT}`}
                </Text>

                <Button testID="mc24b38-show-app" onPress={() => setHidden(true)}>
                  mc24b38 show app
                </Button>
              </ScrollView>
            </SmokeRoute>
          </SmokeSession>
        </SmokeOxy>
      </QueryClientProvider>
    </View>
  );
}
