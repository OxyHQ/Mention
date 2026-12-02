/**
 * Smoke screen for components batch 28 (#2432), `EXPO_PUBLIC_SMOKE=mc14b28`: FeedHeader, ProfileSong
 * and BannerSection over the app, signed in with sample data, for crash checks on a release build.
 * Smoke only, never merged.
 */
import { useCallback, useEffect, useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { QueryClientProvider } from '@tanstack/react-query';
import { useStore } from '@oxy.so/bloom-data';
import { Button } from '@oxy.so/bloom/button';
import { useTheme } from '@oxy.so/bloom/theme';
import { Text } from '@oxy.so/bloom/typography';
import { toElement } from '@oxy.so/bloom-language/core';

import { FeedHeader } from '@/components/Feed/FeedHeader.bloom';
import { BannerSection } from '@/components/Profile/EditProfile/BannerSection.bloom';
import { ProfileSong } from '@/components/Profile/ProfileSong.bloom';
import type { ProfileSongMedia } from '@/stores/appearanceStore';

import {
  BATCH4_OXY_ANSWERS,
  SMOKE_VIEWER,
  createBatch4SmokeQueryClient,
  installBatch4StandIns,
} from './batch4SmokeFixture';
import { Section, SmokeOxy, SmokeSignedIn, Variant, failedView, smokeStyles } from './smokeKit';
import { SmokeRoute } from './smokeRoute';

export const SMOKE_VIEW_COUNT = 3;

const SMOKE_SONG: ProfileSongMedia = {
  type: 'song',
  syraTrackId: 'mc14b28-track',
  title: 'mc14b28 song',
  artist: 'mc14b28 artist',
  previewUrl: 'https://example.invalid/mc14b28.mp3',
  startSec: 12,
  durationSec: 30,
};

const noop = () => {};

export function Mc14b28SmokeEntry() {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const store = useStore();
  const [client] = useState(createBatch4SmokeQueryClient);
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
      testID="mc14b28-smoke"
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
                <Text style={smokeStyles.title}>Mention components batch 28 smoke (mc14b28)</Text>

                <Section name="FeedHeader" onFail={onFail}>
                  <Variant name="FeedHeader" label="compose prompt" onFail={onFail}>
                    {toElement(
                      FeedHeader({
                        showComposeButton: true,
                        onComposePress: noop,
                        promptText: 'mc14b28 what is happening?',
                      }),
                    )}
                  </Variant>
                  <Variant name="FeedHeader" label="header hidden" onFail={onFail}>
                    {toElement(FeedHeader({ hideHeader: true }))}
                  </Variant>
                </Section>

                <Section name="ProfileSong" onFail={onFail}>
                  <Variant name="ProfileSong" label="own profile" onFail={onFail}>
                    {toElement(ProfileSong({ song: SMOKE_SONG, isOwnProfile: true, onEdit: noop }))}
                  </Variant>
                  <Variant name="ProfileSong" label="someone else's" onFail={onFail}>
                    {toElement(
                      ProfileSong({ song: SMOKE_SONG, isOwnProfile: false, onEdit: noop }),
                    )}
                  </Variant>
                </Section>

                <Section name="BannerSection" onFail={onFail}>
                  {toElement(BannerSection())}
                </Section>

                <Text testID="smoke-done" style={smokeStyles.caption}>
                  {`smoke:done ${SMOKE_VIEW_COUNT - failed.size}/${SMOKE_VIEW_COUNT}`}
                </Text>

                <Button testID="mc14b28-show-app" onPress={() => setHidden(true)}>
                  mc14b28 show app
                </Button>
              </ScrollView>
            </SmokeRoute>
          </SmokeOxy>
        </SmokeSignedIn>
      </QueryClientProvider>
    </View>
  );
}
