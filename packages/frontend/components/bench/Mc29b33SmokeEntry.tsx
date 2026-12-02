/**
 * Smoke screen for components batch 33 (#2440), `EXPO_PUBLIC_SMOKE=mc29b33`: the ⋯ menu of a
 * widget item (`WidgetItemMenu.bloom`), by itself and in the Trends row that draws it
 * (`TrendItemRow`), for crash checks on a release build. A view that throws draws
 * `smoke:FAIL <Name> <message>` in its place; the last line is `smoke:done <drawn>/2`. Smoke only,
 * never merged.
 *
 * - WidgetItemMenu: the closed trigger for a trend and for a room title. Nothing is pressed, so no
 *   menu opens and no share sheet starts.
 * - TrendItemRow: a hashtag row with the menu (compact, ordinal 1) and a topic row without it.
 *   A press goes to the smoke route's router, which stays put.
 */
import { useCallback, useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Button } from '@oxy.so/bloom/button';
import { useTheme } from '@oxy.so/bloom/theme';
import { Text } from '@oxy.so/bloom/typography';
import { toElement } from '@oxy.so/bloom-language/core';

import { TrendItemRow } from '@/components/trending/TrendItemRow';
import { WidgetItemMenu } from '@/components/widgets/WidgetItemMenu.bloom';
import type { Trend } from '@/interfaces/Trend';

import { Section, Variant, failedView, smokeStyles } from './smokeKit';
import { SmokeRoute } from './smokeRoute';

export const SMOKE_VIEW_COUNT = 2;

const noop = () => undefined;
const MENU = { onNotInterested: noop, onShare: noop };

function trend(id: string, type: Trend['type'], displayName: string, rank: number): Trend {
  return {
    id,
    type,
    text: displayName.toLowerCase(),
    displayName,
    hashtag: displayName.toLowerCase(),
    description: '',
    score: 10 - rank,
    volume: 1200 * rank,
    momentum: 1,
    rank,
    direction: rank === 1 ? 'up' : 'flat',
    created_at: '2026-12-02T20:00:00.000Z',
  };
}

const HASHTAG = trend('mc29b33-1', 'hashtag', 'mc29b33 hashtag', 1);
const TOPIC = trend('mc29b33-2', 'topic', 'mc29b33 topic', 2);

export function Mc29b33SmokeEntry() {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const [failed, setFailed] = useState<ReadonlySet<string>>(() => new Set());
  const [hidden, setHidden] = useState(false);

  const onFail = useCallback((name: string) => {
    const view = failedView(name);
    setFailed((previous) => (previous.has(view) ? previous : new Set(previous).add(view)));
  }, []);

  if (hidden) return null;

  return (
    <View
      testID="mc29b33-smoke"
      style={[StyleSheet.absoluteFill, { backgroundColor: theme.colors.background }]}
    >
      {/* Every view sits on a route of its own: no press here moves the app. */}
      <SmokeRoute pathname="/smoke">
        <ScrollView
          contentContainerStyle={{ paddingTop: insets.top + 12, paddingBottom: insets.bottom + 48 }}
        >
          <Text style={smokeStyles.title}>Mention components batch 33 smoke (mc29b33)</Text>

          <Section name="WidgetItemMenu" onFail={onFail}>
            <Variant name="WidgetItemMenu" label="trend" onFail={onFail}>
              {toElement(WidgetItemMenu({ label: 'mc29b33 trend', ...MENU }))}
            </Variant>
            <Variant name="WidgetItemMenu" label="room" onFail={onFail}>
              {toElement(WidgetItemMenu({ label: 'mc29b33 room', ...MENU }))}
            </Variant>
          </Section>

          <Section name="TrendItemRow" onFail={onFail}>
            <Variant name="TrendItemRow" label="with menu" onFail={onFail}>
              <TrendItemRow
                trend={HASHTAG}
                onPress={noop}
                getMenuActions={() => MENU}
                size="compact"
                ordinal={1}
              />
            </Variant>
            <Variant name="TrendItemRow" label="no menu" onFail={onFail}>
              <TrendItemRow trend={TOPIC} onPress={noop} showBorder />
            </Variant>
          </Section>

          <Text testID="smoke-done" style={smokeStyles.caption}>
            {`smoke:done ${SMOKE_VIEW_COUNT - failed.size}/${SMOKE_VIEW_COUNT}`}
          </Text>

          <Button testID="mc29b33-show-app" onPress={() => setHidden(true)}>
            mc29b33 show app
          </Button>
        </ScrollView>
      </SmokeRoute>
    </View>
  );
}
