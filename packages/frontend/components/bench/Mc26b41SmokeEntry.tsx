/**
 * Smoke screen for components batch 41 (#2482), `EXPO_PUBLIC_SMOKE=mc26b41`: the external embed's
 * poster (`ExternalEmbedPoster.bloom`) in the forms the players draw it, and the native player
 * around it while inactive (no WebView is mounted until play, and play here does nothing), for
 * crash checks on a release build. Thumbnails are inline `data:` images: nothing is fetched. A view
 * that throws draws `smoke:FAIL <Name> <message>` in its place; the last line is
 * `smoke:done <drawn>/3`. Smoke only, never merged.
 *
 * - ExternalEmbedPoster: the play button over a thumbnail, over no thumbnail, and over a thumbnail
 *   that fails to decode (the plain scrim stays).
 * - ExternalEmbedPosterLoading: the spinner once the player is mounting.
 * - ExternalEmbedPlayer: the platform player, inactive, with its poster.
 */
import { type ReactNode, useCallback, useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Button } from '@oxy.so/bloom/button';
import { useTheme } from '@oxy.so/bloom/theme';
import { Text } from '@oxy.so/bloom/typography';
import { toElement } from '@oxy.so/bloom-language/core';

import { ExternalEmbedPlayer } from '@/components/Post/Attachments/ExternalEmbedPlayer';
import { ExternalEmbedPoster } from '@/components/Post/Attachments/ExternalEmbedPoster.bloom';
import type { EmbedPlayerParams } from '@/utils/embedPlayer';

import { Section, Variant, failedView, smokeStyles } from './smokeKit';
import { SmokeRoute } from './smokeRoute';

export const SMOKE_VIEW_COUNT = 3;

/** A 2x2 grey PNG, inline: the poster's thumbnail without a request. */
const THUMB =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFklEQVR42mNkYPhfz0AEYBxVSF+FAP5FDvcfRYWgAAAAAElFTkSuQmCC';
/** Not an image: expo-image fails it, and the poster falls back to its plain scrim. */
const BROKEN_THUMB = 'data:image/png;base64,AAAA';

const PARAMS: EmbedPlayerParams = {
  type: 'youtube_video',
  playerUri: 'https://www.youtube-nocookie.com/embed/mc26b41',
  source: 'youtube',
};

const noop = () => undefined;

function Frame({ children }: { children: ReactNode }) {
  return <View style={styles.frame}>{children}</View>;
}

export function Mc26b41SmokeEntry() {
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
      testID="mc26b41-smoke"
      style={[StyleSheet.absoluteFill, { backgroundColor: theme.colors.background }]}
    >
      {/* Every view sits on a route of its own: no press here moves the app. */}
      <SmokeRoute pathname="/smoke">
        <ScrollView
          contentContainerStyle={{ paddingTop: insets.top + 12, paddingBottom: insets.bottom + 48 }}
        >
          <Text style={smokeStyles.title}>Mention components batch 41 smoke (mc26b41)</Text>

          <Section name="ExternalEmbedPoster" onFail={onFail}>
            <Variant name="ExternalEmbedPoster" label="thumbnail" onFail={onFail}>
              <Frame>
                {toElement(
                  ExternalEmbedPoster({
                    thumb: THUMB,
                    active: false,
                    loading: false,
                    onPressPlay: noop,
                  }),
                )}
              </Frame>
            </Variant>
            <Variant name="ExternalEmbedPoster" label="no thumbnail" onFail={onFail}>
              <Frame>
                {toElement(
                  ExternalEmbedPoster({ active: false, loading: false, onPressPlay: noop }),
                )}
              </Frame>
            </Variant>
            <Variant name="ExternalEmbedPoster" label="broken thumbnail" onFail={onFail}>
              <Frame>
                {toElement(
                  ExternalEmbedPoster({
                    thumb: BROKEN_THUMB,
                    active: false,
                    loading: false,
                    onPressPlay: noop,
                  }),
                )}
              </Frame>
            </Variant>
          </Section>

          <Section name="ExternalEmbedPosterLoading" onFail={onFail}>
            <Frame>
              {toElement(
                ExternalEmbedPoster({
                  thumb: THUMB,
                  active: true,
                  loading: true,
                  onPressPlay: noop,
                }),
              )}
            </Frame>
          </Section>

          <Section name="ExternalEmbedPlayer" onFail={onFail}>
            <Frame>
              <ExternalEmbedPlayer
                params={PARAMS}
                thumb={THUMB}
                active={false}
                onPressPlay={noop}
                onDeactivate={noop}
              />
            </Frame>
          </Section>

          <Text testID="smoke-done" style={smokeStyles.caption}>
            {`smoke:done ${SMOKE_VIEW_COUNT - failed.size}/${SMOKE_VIEW_COUNT}`}
          </Text>

          <Button testID="mc26b41-show-app" onPress={() => setHidden(true)}>
            mc26b41 show app
          </Button>
        </ScrollView>
      </SmokeRoute>
    </View>
  );
}

const styles = StyleSheet.create({
  frame: { width: '100%', aspectRatio: 16 / 9, backgroundColor: '#222', overflow: 'hidden' },
});
