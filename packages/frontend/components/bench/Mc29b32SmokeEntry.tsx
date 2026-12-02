/**
 * Smoke screen for components batch 32 (#2437), `EXPO_PUBLIC_SMOKE=mc29b32`: the two root
 * markers that render nothing, `PwaHead.bloom` (the web manifest and Apple metas) and
 * `SEOHandoff.bloom` (retiring the server's SEO page on navigation), for crash checks on a
 * release build. The app's root already mounts one of each; this screen mounts a second of each
 * on a route of its own, where both hooks are no-ops off the web. A view that throws draws
 * `smoke:FAIL <Name> <message>` in its place; the last line is `smoke:done <drawn>/2`. Smoke only,
 * never merged.
 */
import { useCallback, useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Button } from '@oxy.so/bloom/button';
import { useTheme } from '@oxy.so/bloom/theme';
import { Text } from '@oxy.so/bloom/typography';
import { toElement } from '@oxy.so/bloom-language/core';

import { PwaHead } from '@/components/PwaHead.bloom';
import { SEOHandoff } from '@/components/SEOHandoff.bloom';

import { Section, Variant, failedView, smokeStyles } from './smokeKit';
import { SmokeRoute } from './smokeRoute';

export const SMOKE_VIEW_COUNT = 2;

export function Mc29b32SmokeEntry() {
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
      testID="mc29b32-smoke"
      style={[StyleSheet.absoluteFill, { backgroundColor: theme.colors.background }]}
    >
      <SmokeRoute pathname="/smoke">
        <ScrollView
          contentContainerStyle={{ paddingTop: insets.top + 12, paddingBottom: insets.bottom + 48 }}
        >
          <Text style={smokeStyles.title}>Mention components batch 32 smoke (mc29b32)</Text>

          <Section name="PwaHead" onFail={onFail}>
            <Variant name="PwaHead" label="mc29b32 second PwaHead" onFail={onFail}>
              {toElement(PwaHead())}
            </Variant>
          </Section>

          <Section name="SEOHandoff" onFail={onFail}>
            <Variant name="SEOHandoff" label="mc29b32 second SEOHandoff" onFail={onFail}>
              {toElement(SEOHandoff())}
            </Variant>
          </Section>

          <Text testID="smoke-done" style={smokeStyles.caption}>
            {`smoke:done ${SMOKE_VIEW_COUNT - failed.size}/${SMOKE_VIEW_COUNT}`}
          </Text>

          <Button testID="mc29b32-show-app" onPress={() => setHidden(true)}>
            mc29b32 show app
          </Button>
        </ScrollView>
      </SmokeRoute>
    </View>
  );
}
