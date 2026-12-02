/**
 * Smoke screen for components batch 36 (#2445), `EXPO_PUBLIC_SMOKE=mc25b36`: FeedCard, its
 * skeleton and ListCard in the forms their call sites draw (the marketplace and suggested-feeds
 * cards, search's and the profile's rows, the lists screen), plus the suggested-feeds band in the
 * home feed, signed in with sample data, for crash checks on a release build. A view that throws
 * draws `smoke:FAIL <Name> <message>` in its place; the last line is `smoke:done <drawn>/5`.
 * Smoke only, never merged.
 *
 * - FeedCard: the marketplace card (byline, description, stats, "Pinned by", a Subscribe button in
 *   its header slot), search's row (member avatars from profiles) and a bare card with only member
 *   photo URLs and no byline.
 * - FeedCardSkeleton: the loading card.
 * - ListCard: a curated list card (item and subscriber counts, the subscriber line through i18n
 *   plurals) and a moderation list row.
 * - SuggestedFeedsInterstitial: the home feed's band of 4 suggested feeds (FeedCard with Subscribe
 *   and dismiss), its marketplace read seeded for the viewer.
 */
import type { AvatarIdentitySummary } from '@mention/shared-types';
import { type ReactNode, useCallback, useEffect, useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { QueryClientProvider } from '@tanstack/react-query';
import { useStore } from '@oxy.so/bloom-data';
import { Button } from '@oxy.so/bloom/button';
import { useTheme } from '@oxy.so/bloom/theme';
import { Text } from '@oxy.so/bloom/typography';
import { Embed, toElement } from '@oxy.so/bloom-language/core';

import { SuggestedFeedsInterstitial } from '@/components/Feed/interstitials/SuggestedFeedsInterstitial';
import { FeedCard, FeedCardSkeleton, type FeedCardData } from '@/components/FeedCard.bloom';
import { FeedSubscribeButton } from '@/components/FeedSubscribeButton';
import { ListCard, type ListCardData } from '@/components/ListCard.bloom';
import { viewerQueryKeys } from '@/lib/viewerQueryKeys';
import type { MarketplaceFeed, MarketplaceListResponse } from '@/services/customFeedsService';

import { ANA, LUIS, MEI, OMAR } from './batch1SmokeFixture';
import {
  BATCH4_OXY_ANSWERS,
  SMOKE_VIEWER,
  createBatch4SmokeQueryClient,
  installBatch4StandIns,
} from './batch4SmokeFixture';
import { Section, SmokeOxy, SmokeSignedIn, Variant, failedView, smokeStyles } from './smokeKit';
import { SmokeRoute } from './smokeRoute';

export const SMOKE_VIEW_COUNT = 5;

/** A sample account as the cards' avatar stacks take it. */
function summary(user: typeof ANA): AvatarIdentitySummary {
  const plain = user as unknown as {
    id: string;
    username: string;
    name: { displayName: string };
    kind: string;
    color?: string;
  };
  return {
    id: plain.id,
    username: plain.username,
    name: plain.name,
    kind: plain.kind,
    color: plain.color,
  } as unknown as AvatarIdentitySummary;
}

const MARKETPLACE_FEED: FeedCardData = {
  id: 'mc25b36-market',
  displayName: 'mc25b36 marketplace feed',
  description: 'Long reads about cities, transit and the people who build them.',
  creator: { username: 'ana', displayName: 'Ana Ruiz' },
  likeCount: 1520,
  memberCount: 12,
  topicCount: 3,
};

const SEARCH_ROW_FEED: FeedCardData = {
  id: 'mc25b36-row',
  displayName: 'mc25b36 search row',
  description: 'Climbers, routes and gear.',
  creator: { username: 'luis', displayName: 'Luis Pérez' },
  memberCount: 1,
  memberProfiles: [ANA, LUIS, MEI, OMAR].map(summary),
};

const BARE_FEED: FeedCardData = {
  id: 'mc25b36-bare',
  displayName: 'mc25b36 bare feed',
  memberAvatars: ['', ''],
};

const CURATED_LIST: ListCardData = {
  id: 'mc25b36-list',
  uri: 'mention://lists/mc25b36-list',
  name: 'mc25b36 curated list',
  description: 'Writers worth following.',
  creator: { username: 'mei', displayName: 'Mei Chen' },
  purpose: 'curatelist',
  itemCount: 1,
  subscriberCount: 24,
};

const MOD_LIST: ListCardData = {
  id: 'mc25b36-modlist',
  uri: 'mention://lists/mc25b36-modlist',
  name: 'mc25b36 moderation list',
  description: 'Accounts muted for spam.',
  creator: { username: 'omar', displayName: 'Omar Haddad' },
  purpose: 'modlist',
  itemCount: 40,
};

/** The 4 feeds the suggested-feeds band draws (its fewest). */
const SUGGESTED_FEEDS = [ANA, LUIS, MEI, OMAR].map(
  (owner, i) =>
    ({
      id: `mc25b36-suggested-${i}`,
      ownerOxyUserId: (owner as unknown as { id: string }).id,
      title: `mc25b36 suggested ${i + 1}`,
      description: 'A suggested feed.',
      isPublic: true,
      memberOxyUserIds: [],
      likeCount: 10 * (i + 1),
      isLiked: i === 0,
      owner,
    }) as unknown as MarketplaceFeed,
);

/** Batch 4's client, plus the suggested-feeds read for the signed-in viewer. */
function createBatch36SmokeQueryClient() {
  const client = createBatch4SmokeQueryClient();
  client.setQueryData<MarketplaceListResponse>(
    viewerQueryKeys.feedInterstitial(SMOKE_VIEWER.id, 'suggested-feeds'),
    { items: SUGGESTED_FEEDS, total: SUGGESTED_FEEDS.length } as unknown as MarketplaceListResponse,
  );
  return client;
}

function Subscribe(): ReactNode {
  return (
    <FeedSubscribeButton isSubscribed={false} isSubscribing={false} onPress={() => undefined} />
  );
}

export function Mc25b36SmokeEntry() {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const store = useStore();
  const [client] = useState(createBatch36SmokeQueryClient);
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
      testID="mc25b36-smoke"
      style={[StyleSheet.absoluteFill, { backgroundColor: theme.colors.background }]}
    >
      <QueryClientProvider client={client}>
        <SmokeOxy answers={BATCH4_OXY_ANSWERS}>
          {/* Every view sits on a route of its own: no press here moves the app. */}
          <SmokeRoute pathname="/smoke">
            <ScrollView
              contentContainerStyle={{
                paddingTop: insets.top + 12,
                paddingBottom: insets.bottom + 48,
              }}
            >
              <Text style={smokeStyles.title}>Mention components batch 36 smoke (mc25b36)</Text>

              <Section name="FeedCard" onFail={onFail}>
                <Variant name="FeedCard" label="marketplace card" onFail={onFail}>
                  {toElement(
                    FeedCard({
                      feed: MARKETPLACE_FEED,
                      showDescription: true,
                      showLikes: true,
                      headerRight: Embed(<Subscribe />),
                    }),
                  )}
                </Variant>
                <Variant name="FeedCard" label="search row" onFail={onFail}>
                  {toElement(
                    FeedCard({ feed: SEARCH_ROW_FEED, variant: 'row', onPress: () => undefined }),
                  )}
                </Variant>
                <Variant name="FeedCard" label="bare card" onFail={onFail}>
                  {toElement(FeedCard({ feed: BARE_FEED }))}
                </Variant>
              </Section>

              <Section name="FeedCardSkeleton" onFail={onFail}>
                {toElement(FeedCardSkeleton())}
              </Section>

              <Section name="ListCard" onFail={onFail}>
                <Variant name="ListCard" label="curated card" onFail={onFail}>
                  {toElement(ListCard({ list: CURATED_LIST, onPress: () => undefined }))}
                </Variant>
                <Variant name="ListCard" label="moderation row" onFail={onFail}>
                  {toElement(ListCard({ list: MOD_LIST, variant: 'row' }))}
                </Variant>
              </Section>

              <Section name="ListCardSubscribers" onFail={onFail}>
                {toElement(
                  ListCard({
                    list: { ...CURATED_LIST, id: 'mc25b36-one', itemCount: 2, subscriberCount: 1 },
                    showPinButton: true,
                  }),
                )}
              </Section>

              <Section name="SuggestedFeedsInterstitial" onFail={onFail}>
                <SmokeSignedIn viewer={SMOKE_VIEWER}>
                  <SuggestedFeedsInterstitial ordinal={0} slotKey="mc25b36-slot" />
                </SmokeSignedIn>
              </Section>

              <Text testID="smoke-done" style={smokeStyles.caption}>
                {`smoke:done ${SMOKE_VIEW_COUNT - failed.size}/${SMOKE_VIEW_COUNT}`}
              </Text>

              <Button testID="mc25b36-show-app" onPress={() => setHidden(true)}>
                mc25b36 show app
              </Button>
            </ScrollView>
          </SmokeRoute>
        </SmokeOxy>
      </QueryClientProvider>
    </View>
  );
}
