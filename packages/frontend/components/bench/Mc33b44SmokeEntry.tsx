/**
 * Smoke screen for components batch 44, `EXPO_PUBLIC_SMOKE=mc33b44`: the feed's update policy
 * provider (`FeedUpdatePolicy.bloom`), for crash checks on a release build. A view that throws
 * draws `smoke:FAIL <Name> <message>` in its place; the last line is `smoke:done <drawn>/1`.
 * Smoke only, never merged.
 *
 * The provider is drawn twice (live updates on, then off); each probe child reports whether it
 * sees a policy above it.
 */
import { type ReactNode, useCallback, useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Button } from '@oxy.so/bloom/button';
import { useTheme } from '@oxy.so/bloom/theme';
import { Text } from '@oxy.so/bloom/typography';
import { Embed, toElement } from '@oxy.so/bloom-language/core';

import { FeedUpdatePolicyProvider } from '@/components/Feed/FeedUpdatePolicy.bloom';
import { useHasFeedUpdatePolicy } from '@/components/Feed/feedUpdatePolicyContext';

import { Section, Variant, failedView, smokeStyles } from './smokeKit';

export const SMOKE_VIEW_COUNT = 1;

function Probe({ label }: { label: string }) {
  const has = useHasFeedUpdatePolicy();
  return <Text style={smokeStyles.caption}>{`mc33b44 ${label} policy=${String(has)}`}</Text>;
}

function Provided({ enabled, children }: { enabled: boolean; children: ReactNode }) {
  return toElement(
    FeedUpdatePolicyProvider({ enabled, pauseWhileReading: true, children: Embed(children) }),
  );
}

export function Mc33b44SmokeEntry() {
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
      testID="mc33b44-smoke"
      style={[StyleSheet.absoluteFill, { backgroundColor: theme.colors.background }]}
    >
      <ScrollView
        contentContainerStyle={{ paddingTop: insets.top + 12, paddingBottom: insets.bottom + 48 }}
      >
        <Text style={smokeStyles.title}>Mention components batch 44 smoke (mc33b44)</Text>

        <Section name="FeedUpdatePolicyProvider" onFail={onFail}>
          <Variant name="FeedUpdatePolicyProvider" label="live updates on" onFail={onFail}>
            <Provided enabled>
              <Probe label="on" />
            </Provided>
          </Variant>
          <Variant name="FeedUpdatePolicyProvider" label="live updates off" onFail={onFail}>
            <Provided enabled={false}>
              <Probe label="off" />
            </Provided>
          </Variant>
          <Probe label="outside" />
        </Section>

        <Text testID="smoke-done" style={smokeStyles.caption}>
          {`smoke:done ${SMOKE_VIEW_COUNT - failed.size}/${SMOKE_VIEW_COUNT}`}
        </Text>

        <Button testID="mc33b44-show-app" onPress={() => setHidden(true)}>
          mc33b44 show app
        </Button>
      </ScrollView>
    </View>
  );
}
