/**
 * The mc10b21 smoke screen (`EXPO_PUBLIC_SMOKE=mc10b21`, mounted by `app/_layout.tsx`): the view
 * components batch 21 moves to `.bloom`, over the app, so a native tester can check a release
 * Hermes build for crashes without signing in. The mc9b20 screen is the pattern.
 *
 * - InsightsDashboard draws a week of an account's numbers three times: the overview tab (with one
 *   top post), the engagement tab and the publishing tab. Its period picker and weekly-recap button
 *   do nothing here.
 * - A view that throws draws `smoke:FAIL <Name> <message>` in its place; the last line is
 *   `smoke:done <drawn>/1`.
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

// The view batch 21 moves to `.bloom`.
import { InsightsDashboard } from '@/components/insights/InsightsDashboard.bloom';

import type { AccountInsights, EngagementRatios } from '@/services/insightsService';
import { ANA } from './batch1SmokeFixture';
import {
  BATCH4_OXY_ANSWERS,
  SMOKE_VIEWER,
  createBatch4SmokeQueryClient,
  installBatch4StandIns,
  post,
} from './batch4SmokeFixture';
import { Section, SmokeOxy, SmokeSignedIn, failedView, smokeStyles } from './smokeKit';
import { SmokeRoute } from './smokeRoute';

export const SMOKE_VIEW_COUNT = 1;

const noop = () => undefined;

const STATS: AccountInsights = {
  period: { startDate: '2026-11-23T00:00:00Z', endDate: '2026-11-29T00:00:00Z', days: 7 },
  overview: {
    totalPosts: 5,
    totalViews: 4210,
    totalInteractions: 318,
    engagementRate: 7.6,
    averageEngagementPerPost: 63.6,
  },
  interactions: { likes: 180, replies: 64, boosts: 46, shares: 28 },
  dailyBreakdown: [
    { date: '2026-11-23', views: 620, likes: 30, replies: 10, boosts: 6, interactions: 46 },
    { date: '2026-11-25', views: 1840, likes: 92, replies: 30, boosts: 25, interactions: 147 },
    { date: '2026-11-26', views: 410, likes: 18, replies: 8, boosts: 5, interactions: 31 },
    { date: '2026-11-29', views: 1340, likes: 40, replies: 16, boosts: 10, interactions: 66 },
  ],
  topPosts: [
    {
      postId: 'insights-top',
      views: 1840,
      likes: 92,
      replies: 30,
      boosts: 25,
      engagement: 147,
      createdAt: '2026-11-25T10:00:00Z',
    },
  ],
  postsByType: { text: 3, image: 1, video: 1 },
};

const RATIOS = {
  period: STATS.period,
  ratios: { engagementRate: 7.6, likeRate: 4.3, replyRate: 1.5, boostRate: 1.1, shareRate: 0.7 },
  averages: { viewsPerPost: 842, engagementPerPost: 63.6 },
  totals: {
    posts: 5,
    views: 4210,
    interactions: 318,
    likes: 180,
    replies: 64,
    boosts: 46,
    shares: 28,
  },
} as EngagementRatios;

const TOP_POSTS = [post('insights-top', ANA, 'The week the bridge reopened')];

/** One tab at a time, as the screen draws it. */
function Tab({ tab }: { tab: 'overview' | 'engagement' | 'publishing' }) {
  return toElement(
    InsightsDashboard({
      stats: STATS,
      engagementRatios: RATIOS,
      topPostsData: tab === 'overview' ? TOP_POSTS : [],
      selectedPeriod: 7,
      handlePeriodChange: noop,
      activeTab: tab,
      isFetching: false,
    }),
  );
}

export function Mc10b21SmokeEntry() {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const store = useStore();
  const [client] = useState(createBatch4SmokeQueryClient);
  // Installed during the first draw, before any view reads what it stands in for.
  const [restore] = useState(() => installBatch4StandIns(store));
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
      testID="mc10b21-smoke"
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
                keyboardShouldPersistTaps="handled"
              >
                <Text style={smokeStyles.title}>Mention components batch 21 smoke (mc10b21)</Text>

                <Section name="InsightsDashboard" onFail={onFail}>
                  <Tab tab="overview" />
                  <Tab tab="engagement" />
                  <Tab tab="publishing" />
                </Section>

                <Text testID="smoke-done" style={smokeStyles.caption}>
                  {`smoke:done ${SMOKE_VIEW_COUNT - failed.size}/${SMOKE_VIEW_COUNT}`}
                </Text>

                <Button testID="mc10b21-show-app" onPress={() => setHidden(true)}>
                  mc10b21 show app
                </Button>
              </ScrollView>
            </SmokeRoute>
          </SmokeOxy>
        </SmokeSignedIn>
      </QueryClientProvider>
    </View>
  );
}
