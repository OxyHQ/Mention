/**
 * The mc5b14 smoke screen (`EXPO_PUBLIC_SMOKE=mc5b14`, mounted by `app/_layout.tsx`): the views
 * components batch 14 moves to `.bloom`, over the app, so a native tester can check a release
 * Hermes build for crashes without signing in. The mc5b13 screen is the pattern.
 *
 * - VideoRepostBubble draws twice: with "Add a thought" (pressable) and without.
 * - StarterPacksTab lists two sample packs (the list read is stood in for, so nothing reaches the
 *   API).
 * - RepostScreen draws the boost screen for a sample post (the post read is stood in for).
 * - A view that throws draws `smoke:FAIL <Name> <message>` in its place; the last line is
 *   `smoke:done <drawn>/3`.
 * - Then `mc5b14 show app`: Explore → Starter packs, a post's reposts, and the Videos tab on a
 *   reel the tester reposted (the bubble) are the same views on the app.
 *
 * Smoke only; never merged.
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

// The views batch 14 moves to `.bloom`.
import { RepostScreen } from '@/components/RepostScreen.bloom';
import { StarterPacksTab } from '@/components/StarterPacksTab.bloom';
import { VideoRepostBubble } from '@/components/videos/VideoRepostBubble.bloom';

import { starterPacksService } from '@/services/starterPacksService';
import { usePostsStore } from '@/stores/postsStore';
import { ANA, LUIS } from './batch1SmokeFixture';
import {
  BATCH4_OXY_ANSWERS,
  SMOKE_VIEWER,
  createBatch4SmokeQueryClient,
  installBatch4StandIns,
  post,
} from './batch4SmokeFixture';
import { Section, SmokeOxy, SmokeSignedIn, Variant, failedView, smokeStyles } from './smokeKit';
import { SmokeRoute } from './smokeRoute';

export const SMOKE_VIEW_COUNT = 3;

const noop = () => undefined;

const BOOSTED = post('mc5b14-boost', ANA, 'mc5b14 the post to boost');

const pack = (id: string, name: string, owner: typeof ANA) => ({
  id,
  name,
  description: `${name}, a sample pack`,
  ownerOxyUserId: owner.id,
  memberOxyUserIds: [ANA.id, LUIS.id],
  memberCount: 2,
  memberAvatars: [],
  creator: { id: owner.id, username: owner.username },
});

/** The packs the tab lists and the post the boost screen reads; returns the undo. */
function installBatch14StandIns(): () => void {
  const list = starterPacksService.list;
  starterPacksService.list = (async () => ({
    items: [
      pack('smoke-pack-1', 'mc5b14 pack one', ANA),
      pack('smoke-pack-2', 'mc5b14 pack two', LUIS),
    ],
  })) as never;
  const previous = usePostsStore.getState();
  usePostsStore.setState({
    getPostById: (async () => BOOSTED) as never,
    getPostFromDb: () => null,
  });
  return () => {
    starterPacksService.list = list;
    usePostsStore.setState(previous, true);
  };
}

export function Mc5b14SmokeEntry() {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const store = useStore();
  const [client] = useState(createBatch4SmokeQueryClient);
  // Installed during the first draw, before any view reads what it stands in for.
  const [restore] = useState(() => {
    const undoBatch4 = installBatch4StandIns(store);
    const undoBatch14 = installBatch14StandIns();
    return () => {
      undoBatch14();
      undoBatch4();
    };
  });
  useEffect(() => restore, [restore]);
  const [failed, setFailed] = useState<ReadonlySet<string>>(() => new Set());
  const [hidden, setHidden] = useState(false);

  // A view counts as failed once, however many of its variants throw.
  const onFail = useCallback((name: string) => {
    const view = failedView(name);
    setFailed((previous) => (previous.has(view) ? previous : new Set(previous).add(view)));
  }, []);

  if (hidden) return null;

  return (
    <View
      testID="mc5b14-smoke"
      style={[StyleSheet.absoluteFill, { backgroundColor: theme.colors.background }]}
    >
      <QueryClientProvider client={client}>
        <SmokeSignedIn viewer={SMOKE_VIEWER}>
          <SmokeOxy answers={BATCH4_OXY_ANSWERS}>
            <ScrollView
              contentContainerStyle={{
                paddingTop: insets.top + 12,
                paddingBottom: insets.bottom + 48,
              }}
            >
              <Text style={smokeStyles.title}>Mention components batch 14 smoke (mc5b14)</Text>

              {/* Every view sits on a route of its own: no press here moves the app. */}
              <SmokeRoute pathname="/smoke">
                <Section name="VideoRepostBubble" onFail={onFail}>
                  <Variant name="VideoRepostBubble" label="add a thought" onFail={onFail}>
                    {toElement(VideoRepostBubble({ visible: true, onAddThought: noop }))}
                  </Variant>
                  <Variant name="VideoRepostBubble" label="quotes off" onFail={onFail}>
                    {toElement(VideoRepostBubble({ visible: true }))}
                  </Variant>
                </Section>
              </SmokeRoute>

              <SmokeRoute pathname="/explore/starter-packs">
                <Section name="StarterPacksTab" onFail={onFail} height={520}>
                  {toElement(StarterPacksTab())}
                </Section>
              </SmokeRoute>

              <SmokeRoute pathname="/p/[id]/reposts" params={{ id: BOOSTED.id }}>
                <Section name="RepostScreen" onFail={onFail} height={720}>
                  {toElement(RepostScreen())}
                </Section>
              </SmokeRoute>

              <Text testID="smoke-done" style={smokeStyles.caption}>
                {`smoke:done ${SMOKE_VIEW_COUNT - failed.size}/${SMOKE_VIEW_COUNT}`}
              </Text>

              <Button testID="mc5b14-show-app" onPress={() => setHidden(true)}>
                mc5b14 show app
              </Button>
            </ScrollView>
          </SmokeOxy>
        </SmokeSignedIn>
      </QueryClientProvider>
    </View>
  );
}
