/**
 * The feed bench's overlay (`EXPO_PUBLIC_BLOOM_FIXTURE=feed`, `benchBoot`), mounted beside the
 * app's routes in that build only. The app opens signed out on its home feed, whose pages,
 * trends and cards the bench's network answers from `feedFixture`; this adds what a signed-out
 * home cannot draw on its own:
 *
 * - the trends, in the store before the first trending card mounts (the store's own read goes
 *   through the authenticated client, which a signed-out reader may not reach);
 * - the "N new posts" pill (`NewPostsPill`), which the feed shows only on a signed-in Following
 *   timeline, floated over the home feed where the feed places it, until it is pressed.
 *
 * Nothing here signs in, reads the network or writes anywhere.
 */
import { useEffect, useState } from 'react';
import { View } from 'react-native';
import { usePathname } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { toElement } from '@oxy.so/bloom-language/core';
import { NewPostsPill } from '@/components/Feed/NewPostsPill.bloom';
import { useTrendsStore } from '@/stores/trendsStore';
import { benchTrends } from './feedFixture';

/** The home header's height under the status bar, where the feed floats its pill (approximate). */
const PILL_TOP = 64;
const PILL_COUNT = 12;

export function FeedBenchEntry() {
  const insets = useSafeAreaInsets();
  const onHome = usePathname() === '/';
  const [pillCount, setPillCount] = useState(PILL_COUNT);

  useEffect(() => {
    useTrendsStore.setState({ trends: benchTrends(), hasFetched: true });
  }, []);

  if (!onHome || pillCount === 0) return null;
  return (
    <View
      pointerEvents="box-none"
      style={{ position: 'absolute', left: 0, right: 0, top: insets.top + PILL_TOP }}
    >
      {toElement(
        NewPostsPill({ count: pillCount, overflow: false, onPress: () => setPillCount(0) }),
      )}
    </View>
  );
}
