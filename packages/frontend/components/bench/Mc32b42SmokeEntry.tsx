/**
 * Smoke screen for components batch 42, `EXPO_PUBLIC_SMOKE=mc32b42`: the post engagement
 * provider (`PostEngagementProvider.bloom`), for crash checks on a release build. A view that
 * throws draws `smoke:FAIL <Name> <message>` in its place; the last line is `smoke:done <drawn>/1`.
 * Smoke only, never merged.
 *
 * The provider is drawn twice inside a focused stand-in route (`SmokeRoute`): at a post's path
 * and at `/videos`, whose focus effect takes the Videos branch. Outside a shell panel it has no
 * host, so each probe child asks it to open a panel and reports the answer: `open=false` (the
 * standalone sheet fallback) and no published reply draft.
 */
import { type ReactNode, useCallback, useEffect, useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Button } from '@oxy.so/bloom/button';
import { useTheme } from '@oxy.so/bloom/theme';
import { Text } from '@oxy.so/bloom/typography';
import { Embed, toElement } from '@oxy.so/bloom-language/core';

import { PostEngagementProvider } from '@/components/Post/PostEngagementProvider.bloom';
import {
  useOpenPostEngagement,
  useVideoRepliesPanel,
} from '@/components/Post/postEngagementContext';

import { Section, Variant, failedView, smokeStyles } from './smokeKit';
import { SmokeRoute } from './smokeRoute';

export const SMOKE_VIEW_COUNT = 1;

/** Asks the provider above for a panel once mounted, and draws what it answered. */
function Probe({ label }: { label: string }) {
  const open = useOpenPostEngagement();
  const replies = useVideoRepliesPanel();
  const [answer, setAnswer] = useState<string | null>(null);
  useEffect(() => {
    const opened = open?.('mc32b42-post', 'likes');
    const draft = replies?.publishReplies('mc32b42-post');
    replies?.followReplies(undefined);
    setAnswer(`open=${String(opened)} draft=${draft ? 'some' : 'none'}`);
  }, [open, replies]);
  return <Text style={smokeStyles.caption}>{`mc32b42 ${label} ${answer ?? 'waiting'}`}</Text>;
}

function Provided({ children }: { children: ReactNode }) {
  return toElement(PostEngagementProvider({ children: Embed(children) }));
}

export function Mc32b42SmokeEntry() {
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
      testID="mc32b42-smoke"
      style={[StyleSheet.absoluteFill, { backgroundColor: theme.colors.background }]}
    >
      <ScrollView
        contentContainerStyle={{ paddingTop: insets.top + 12, paddingBottom: insets.bottom + 48 }}
      >
        <Text style={smokeStyles.title}>Mention components batch 42 smoke (mc32b42)</Text>

        <Section name="PostEngagementProvider" onFail={onFail}>
          <Variant name="PostEngagementProvider" label="at a post" onFail={onFail}>
            <SmokeRoute pathname="/p/mc32b42-post">
              <Provided>
                <Probe label="post route" />
              </Provided>
            </SmokeRoute>
          </Variant>
          <Variant name="PostEngagementProvider" label="at /videos" onFail={onFail}>
            <SmokeRoute pathname="/videos">
              <Provided>
                <Probe label="videos route" />
                <Text style={smokeStyles.caption}>mc32b42 provider child drawn</Text>
              </Provided>
            </SmokeRoute>
          </Variant>
        </Section>

        <Text testID="smoke-done" style={smokeStyles.caption}>
          {`smoke:done ${SMOKE_VIEW_COUNT - failed.size}/${SMOKE_VIEW_COUNT}`}
        </Text>

        <Button testID="mc32b42-show-app" onPress={() => setHidden(true)}>
          mc32b42 show app
        </Button>
      </ScrollView>
    </View>
  );
}
