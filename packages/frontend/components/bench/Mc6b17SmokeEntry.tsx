/**
 * The mc6b17 smoke screen (`EXPO_PUBLIC_SMOKE=mc6b17`, mounted by `app/_layout.tsx`): the view
 * components batch 17 moves to `.bloom`, over the app, so a native tester can check a release
 * Hermes build for crashes without signing in. The mc6b16 screen is the pattern.
 *
 * - TopicPicker draws the topic grid: two catalogue topics, one related topic, one topic the
 *   viewer follows, and one whose follow target Oxy refuses (the grid says why it is inert).
 *   Every read is answered in place, so nothing reaches the API.
 * - A view that throws draws `smoke:FAIL <Name> <message>` in its place; the last line is
 *   `smoke:done <drawn>/1`.
 * - Then `mc6b17 show app`: Settings → Your interests and the /welcome topics step are the same
 *   view on the app.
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

// The view batch 17 moves to `.bloom`.
import { TopicPicker } from '@/components/interests/TopicPicker.bloom';

import { publicQueryKeys, viewerQueryKeys } from '@/lib/viewerQueryKeys';
import { topicFollowUri } from '@/services/followGraph';
import {
  BATCH4_OXY_ANSWERS,
  SMOKE_VIEWER,
  createBatch4SmokeQueryClient,
  installBatch4StandIns,
} from './batch4SmokeFixture';
import { Section, SmokeOxy, SmokeSignedIn, failedView, smokeStyles } from './smokeKit';
import { SmokeRoute } from './smokeRoute';

export const SMOKE_VIEW_COUNT = 1;

const topic = (slug: string, displayName: string) => ({ slug, displayName });
const CATALOGUE = [
  topic('mc6b17-art', 'mc6b17 Art'),
  topic('mc6b17-music', 'mc6b17 Music'),
  topic('mc6b17-refused', 'mc6b17 Refused'),
];
const FOLLOWED = 'mc6b17-art';

/** Batch 4's client, plus the grid's reads: the catalogue, the follows, the related topics. */
function createBatch17SmokeQueryClient() {
  const client = createBatch4SmokeQueryClient();
  const viewer = SMOKE_VIEWER.id;
  client.setQueryData(publicQueryKeys.topicCatalogue(''), CATALOGUE);
  client.setQueryData(
    viewerQueryKeys.followedTopics(viewer),
    new Map([
      [topicFollowUri(FOLLOWED), { targetId: `target-${FOLLOWED}`, status: { following: true } }],
    ]),
  );
  client.setQueryData(publicQueryKeys.topicRelated(FOLLOWED), [
    { topic: topic('mc6b17-design', 'mc6b17 Design'), score: 3 },
  ]);
  return client;
}

/** Oxy registers every topic's follow target but one, which it refuses. */
const BATCH17_OXY_ANSWERS = {
  ...BATCH4_OXY_ANSWERS,
  topics: {
    async followTarget(slug: string) {
      if (slug === 'mc6b17-refused') throw new Error('smoke: follow target refused');
      return { id: `target-${slug}` };
    },
  },
};

export function Mc6b17SmokeEntry() {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const store = useStore();
  const [client] = useState(createBatch17SmokeQueryClient);
  // Installed during the first draw, before any view reads what it stands in for.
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
      testID="mc6b17-smoke"
      style={[StyleSheet.absoluteFill, { backgroundColor: theme.colors.background }]}
    >
      <QueryClientProvider client={client}>
        <SmokeSignedIn viewer={SMOKE_VIEWER}>
          <SmokeOxy answers={BATCH17_OXY_ANSWERS}>
            <ScrollView
              contentContainerStyle={{
                paddingTop: insets.top + 12,
                paddingBottom: insets.bottom + 48,
              }}
            >
              <Text style={smokeStyles.title}>Mention components batch 17 smoke (mc6b17)</Text>

              <SmokeRoute pathname="/settings/interests">
                <Section name="TopicPicker" onFail={onFail} height={420}>
                  {toElement(TopicPicker({ query: '' }))}
                </Section>
              </SmokeRoute>

              <Text testID="smoke-done" style={smokeStyles.caption}>
                {`smoke:done ${SMOKE_VIEW_COUNT - failed.size}/${SMOKE_VIEW_COUNT}`}
              </Text>

              <Button testID="mc6b17-show-app" onPress={() => setHidden(true)}>
                mc6b17 show app
              </Button>
            </ScrollView>
          </SmokeOxy>
        </SmokeSignedIn>
      </QueryClientProvider>
    </View>
  );
}
