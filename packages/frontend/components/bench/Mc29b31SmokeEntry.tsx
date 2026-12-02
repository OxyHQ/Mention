/**
 * Smoke screen for components batch 31 (#2436), `EXPO_PUBLIC_SMOKE=mc29b31`: the channel byline
 * section of an operated account's settings (`ChannelBylineSettings.bloom`) and the native splash
 * release marker (`NativeSplashRelease.bloom`), for crash checks on a release build. A view that
 * throws draws `smoke:FAIL <Name> <message>` in its place; the last line is `smoke:done <drawn>/2`.
 * Smoke only, never merged.
 *
 * - ChannelBylineSettings: a channel that signs its posts and one that does not, read from a
 *   query cache of the screen's own that is filled before they draw (no read reaches the network).
 *   The switch is not pressed.
 * - NativeSplashRelease: a second marker beside the app's own. The app's marker has already
 *   released the splash (this screen is drawn over the app), so this one's release is a no-op.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useCallback, useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Button } from '@oxy.so/bloom/button';
import { useTheme } from '@oxy.so/bloom/theme';
import { Text } from '@oxy.so/bloom/typography';
import { toElement } from '@oxy.so/bloom-language/core';
import { useAuth } from '@oxy.so/services/ui/client';

import { NativeSplashRelease } from '@/components/NativeSplashRelease.bloom';
import { ChannelBylineSettings } from '@/components/OperatedAccounts/ChannelBylineSettings.bloom';
import { viewerQueryKeys } from '@/lib/viewerQueryKeys';

import { Section, Variant, failedView, smokeStyles } from './smokeKit';

export const SMOKE_VIEW_COUNT = 2;

const SIGNED = 'mc29b31-signed-channel';
const ANONYMOUS = 'mc29b31-anonymous-channel';

/** The screen's own cache: what it holds stays fresh, and nothing is read again. */
function seededClient(viewerId: string | null | undefined): QueryClient {
  const client = new QueryClient({
    defaultOptions: { queries: { staleTime: Number.POSITIVE_INFINITY, retry: false } },
  });
  client.setQueryData(viewerQueryKeys.channelAccountSettings(viewerId, SIGNED), {
    signPosts: true,
  });
  client.setQueryData(viewerQueryKeys.channelAccountSettings(viewerId, ANONYMOUS), {
    signPosts: false,
  });
  return client;
}

export function Mc29b31SmokeEntry() {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const { user } = useAuth();
  const [client] = useState(() => seededClient(user?.id));
  const [failed, setFailed] = useState<ReadonlySet<string>>(() => new Set());
  const [hidden, setHidden] = useState(false);

  const onFail = useCallback((name: string) => {
    const view = failedView(name);
    setFailed((previous) => (previous.has(view) ? previous : new Set(previous).add(view)));
  }, []);

  if (hidden) return null;

  return (
    <View
      testID="mc29b31-smoke"
      style={[StyleSheet.absoluteFill, { backgroundColor: theme.colors.background }]}
    >
      <QueryClientProvider client={client}>
        <ScrollView
          contentContainerStyle={{ paddingTop: insets.top + 12, paddingBottom: insets.bottom + 48 }}
        >
          <Text style={smokeStyles.title}>Mention components batch 31 smoke (mc29b31)</Text>

          <Section name="ChannelBylineSettings" onFail={onFail}>
            <Variant name="ChannelBylineSettings" label="signs its posts" onFail={onFail}>
              {toElement(ChannelBylineSettings({ accountId: SIGNED }))}
            </Variant>
            <Variant name="ChannelBylineSettings" label="anonymous" onFail={onFail}>
              {toElement(ChannelBylineSettings({ accountId: ANONYMOUS }))}
            </Variant>
          </Section>

          <Section name="NativeSplashRelease" onFail={onFail}>
            <Variant name="NativeSplashRelease" label="second marker" onFail={onFail}>
              <View style={styles.box}>{toElement(NativeSplashRelease())}</View>
            </Variant>
          </Section>

          <Text testID="smoke-done" style={smokeStyles.caption}>
            {`smoke:done ${SMOKE_VIEW_COUNT - failed.size}/${SMOKE_VIEW_COUNT}`}
          </Text>

          <Button testID="mc29b31-show-app" onPress={() => setHidden(true)}>
            mc29b31 show app
          </Button>
        </ScrollView>
      </QueryClientProvider>
    </View>
  );
}

const styles = StyleSheet.create({
  box: { height: 24, position: 'relative' },
});
