/**
 * Smoke screen for components batch 43, `EXPO_PUBLIC_SMOKE=mc33b43`: the profile's media cells
 * (`SongPreviewButton.bloom`, `LiveVideoPosterCell.bloom`, `PodcastCard.bloom`), for crash checks
 * on a release build. A view that throws draws `smoke:FAIL <Name> <message>` in its place; the
 * last line is `smoke:done <drawn>/3`. Smoke only, never merged.
 */
import { useCallback, useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Button } from '@oxy.so/bloom/button';
import { useTheme } from '@oxy.so/bloom/theme';
import { Text } from '@oxy.so/bloom/typography';
import { Embed, toElement } from '@oxy.so/bloom-language/core';

import { PodcastCard } from '@/components/Podcast/PodcastCard.bloom';
import { LiveVideoPosterCell } from '@/components/Profile/LiveVideoPosterCell.bloom';
import { SongPreviewButton } from '@/components/Profile/SongPreviewButton.bloom';

import { Section, Variant, failedView, smokeStyles } from './smokeKit';

export const SMOKE_VIEW_COUNT = 3;

const noop = () => undefined;
const SHOW = 'https://open.spotify.com/show/mc33b43';

export function Mc33b43SmokeEntry() {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const [failed, setFailed] = useState<ReadonlySet<string>>(() => new Set());
  const [hidden, setHidden] = useState(false);
  const [pressed, setPressed] = useState(0);

  const onFail = useCallback((name: string) => {
    const view = failedView(name);
    setFailed((previous) => (previous.has(view) ? previous : new Set(previous).add(view)));
  }, []);

  if (hidden) return null;

  const song = (isPlaying: boolean, isLoading: boolean, size?: 'sm' | 'md') =>
    toElement(
      SongPreviewButton({
        isPlaying,
        isLoading,
        size,
        onPress: () => setPressed((n) => n + 1),
        accessibilityLabel: `mc33b43 song ${isPlaying ? 'pause' : 'play'}`,
      }),
    );

  return (
    <View
      testID="mc33b43-smoke"
      style={[StyleSheet.absoluteFill, { backgroundColor: theme.colors.background }]}
    >
      <ScrollView
        contentContainerStyle={{ paddingTop: insets.top + 12, paddingBottom: insets.bottom + 48 }}
      >
        <Text style={smokeStyles.title}>Mention components batch 43 smoke (mc33b43)</Text>

        <Section name="SongPreviewButton" onFail={onFail}>
          <Variant name="SongPreviewButton" label="play, pause, loading" onFail={onFail}>
            <View style={{ flexDirection: 'row', gap: 12 }}>
              {song(false, false)}
              {song(true, false, 'sm')}
              {song(false, true)}
            </View>
            <Text style={smokeStyles.caption}>{`mc33b43 song presses ${pressed}`}</Text>
          </Variant>
        </Section>

        <Section name="LiveVideoPosterCell" onFail={onFail}>
          <Variant name="LiveVideoPosterCell" label="uncached, fetch-time count" onFail={onFail}>
            <View style={{ flexDirection: 'row', gap: 8 }}>
              {toElement(
                LiveVideoPosterCell({
                  size: 120,
                  placeholderColor: theme.colors.textSecondary,
                  viewsPostId: 'mc33b43-uncached',
                  fallbackViews: 1234,
                  durationSec: 42,
                  scrim: true,
                }),
              )}
              {toElement(
                LiveVideoPosterCell({
                  size: 120,
                  placeholderColor: theme.colors.textSecondary,
                  concealed: true,
                  durationSec: 7,
                }),
              )}
            </View>
            <Text style={smokeStyles.caption}>mc33b43 poster cells drawn</Text>
          </Variant>
        </Section>

        <Section name="PodcastCard" onFail={onFail}>
          <Variant name="PodcastCard" label="full (own profile)" onFail={onFail}>
            {toElement(
              PodcastCard({
                variant: 'full',
                title: 'mc33b43 podcast full',
                author: 'mc33b43 host',
                showUrl: SHOW,
                isOwnProfile: true,
                onEdit: noop,
              }),
            )}
          </Variant>
          <Variant name="PodcastCard" label="card with a save slot" onFail={onFail}>
            {toElement(
              PodcastCard({
                title: 'mc33b43 podcast card',
                showUrl: SHOW,
                accentColor: '#334155',
                onPress: noop,
                saveButton: Embed(<Text style={smokeStyles.caption}>mc33b43 save slot</Text>),
              }),
            )}
          </Variant>
          <Variant name="PodcastCard" label="video" onFail={onFail}>
            {toElement(
              PodcastCard({
                variant: 'video',
                title: 'mc33b43 podcast show',
                episode: { title: 'mc33b43 podcast episode', width: 1920, height: 1080 } as never,
                showUrl: 'https://www.youtube.com/watch?v=mc33b43',
                accentColor: '#1e293b',
                video: Embed(<Text style={smokeStyles.caption}>mc33b43 video slot</Text>),
              }),
            )}
          </Variant>
        </Section>

        <Text testID="smoke-done" style={smokeStyles.caption}>
          {`smoke:done ${SMOKE_VIEW_COUNT - failed.size}/${SMOKE_VIEW_COUNT}`}
        </Text>

        <Button testID="mc33b43-show-app" onPress={() => setHidden(true)}>
          mc33b43 show app
        </Button>
      </ScrollView>
    </View>
  );
}
