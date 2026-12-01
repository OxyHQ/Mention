/**
 * The mc3b8 smoke screen (`EXPO_PUBLIC_SMOKE=mc3b8`, mounted by `app/_layout.tsx`): the views
 * components batch 8 moves to `.bloom`, in one scrollable column over the app, so a native tester
 * can check a release Hermes build for crashes without signing in. The mc3b7 screen
 * (`Mc3b7SmokeEntry`) is the pattern; its pieces are shared (`smokeKit`, `smokeRoute`,
 * `batch1SmokeFixture`, `batch4SmokeFixture`).
 *
 * - Each view comes from the module path the app imports it by, so the bundle compiles the real
 *   `.bloom` modules.
 * - The five drawn: the interstitial shell (loaded and loading), its dismiss button, the
 *   suggested profile card, the person suggestion item and the suggested-users interstitial,
 *   which reads its suggestions from this screen's own React Query client.
 * - The views draw as a signed-in viewer that exists only on this screen (`SmokeSignedIn`). The
 *   screen reads no network unless the tester presses a follow button (leave them alone).
 * - A view that throws draws `smoke:FAIL <Name> <message>` in its place and logs the error; the
 *   rest still draw. Each view has a `smoke:<Name>` caption; the last line is
 *   `smoke:done <drawn>/5`.
 *
 * Smoke only; never merged.
 */
import { useCallback, useEffect, useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { QueryClientProvider } from '@tanstack/react-query';
import { useStore } from '@oxy.so/bloom-data';
import { useTheme } from '@oxy.so/bloom/theme';
import { Text } from '@oxy.so/bloom/typography';
import { Embed, toElement } from '@oxy.so/bloom-language/core';
import type { User } from '@oxy.so/core';
import { viewerQueryKeys } from '@/lib/viewerQueryKeys';
import { DEFAULT_RECOMMENDATION_FILTERS } from '@/lib/recommendationFilters';
import { deriveExcludeTypes, type ProfileData } from '@/lib/recommendations';
import type { ProfileCardData } from '@/components/ProfileCard';

// The views batch 8 moves to `.bloom`.
import { InterstitialShell } from '@/components/Feed/interstitials/InterstitialShell.bloom';
import { DismissButton } from '@/components/Feed/interstitials/DismissButton.bloom';
import { SuggestedProfileCard } from '@/components/SuggestedProfileCard.bloom';
import { PersonSuggestionItem } from '@/components/Feed/interstitials/PersonSuggestionItem.bloom';
import { SuggestedUsersInterstitial } from '@/components/Feed/interstitials/SuggestedUsersInterstitial.bloom';

import { ANA, LUIS, MEI, OMAR, SARA } from './batch1SmokeFixture';
import {
  BATCH4_OXY_ANSWERS,
  SMOKE_VIEWER,
  createBatch4SmokeQueryClient,
  installBatch4StandIns,
} from './batch4SmokeFixture';
import { Section, SmokeOxy, SmokeSignedIn, Variant, failedView, smokeStyles } from './smokeKit';
import { SmokeRoute } from './smokeRoute';

export const SMOKE_VIEW_COUNT = 5;

const card = (user: User): ProfileCardData => ({
  id: user.id,
  username: user.username,
  name: { displayName: user.name?.displayName ?? user.username },
  color: user.color ?? null,
});

const recommendation = (user: User): ProfileData => ({
  id: user.id,
  username: user.username,
  name: { displayName: user.name?.displayName ?? user.username ?? '' },
  color: user.color ?? undefined,
});

const SUGGESTED = [ANA, LUIS, MEI, OMAR, SARA];
const SHELL_ITEMS = ['mc3b8 first', 'mc3b8 second', 'mc3b8 third'];

/** The smoke client, plus the suggestions the suggested-users band reads. */
function createMc3b8SmokeQueryClient() {
  const client = createBatch4SmokeQueryClient();
  client.setQueryData(
    viewerQueryKeys.recommendations(
      SMOKE_VIEWER.id,
      deriveExcludeTypes(DEFAULT_RECOMMENDATION_FILTERS).join(','),
    ),
    SUGGESTED.map(recommendation),
  );
  return client;
}

const noop = () => undefined;

export function Mc3b8SmokeEntry() {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const store = useStore();
  const [client] = useState(createMc3b8SmokeQueryClient);
  // Installed during the first draw, before any view reads what it stands in for.
  const [restore] = useState(() => installBatch4StandIns(store));
  useEffect(() => restore, [restore]);
  const [failed, setFailed] = useState<ReadonlySet<string>>(() => new Set());
  const [dismissed, setDismissed] = useState(0);

  // A view counts as failed once, however many of its variants throw.
  const onFail = useCallback((name: string) => {
    const view = failedView(name);
    setFailed((previous) => (previous.has(view) ? previous : new Set(previous).add(view)));
  }, []);

  return (
    <View
      testID="mc3b8-smoke"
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
                <Text style={smokeStyles.title}>Mention components batch 8 smoke (mc3b8)</Text>

                <Section name="InterstitialShell" onFail={onFail}>
                  <Variant name="InterstitialShell" label="three items" onFail={onFail}>
                    {toElement(
                      InterstitialShell({
                        title: 'mc3b8 shell',
                        seeMoreHref: '/explore',
                        items: SHELL_ITEMS,
                        keyExtractor: (item: string) => item,
                        cardWidth: 160,
                        renderItem: (item: string) => Embed(<Text>{item}</Text>),
                        report: noop,
                      }),
                    )}
                  </Variant>
                  <Variant name="InterstitialShell" label="loading" onFail={onFail}>
                    {toElement(
                      InterstitialShell({
                        title: 'mc3b8 loading shell',
                        seeMoreHref: '/explore',
                        items: [] as string[],
                        keyExtractor: (item: string) => item,
                        cardWidth: 160,
                        renderItem: (item: string) => Embed(<Text>{item}</Text>),
                        isLoading: true,
                        renderSkeleton: () => Embed(<Text>mc3b8 skeleton</Text>),
                        report: noop,
                      }),
                    )}
                  </Variant>
                </Section>

                <Section name="DismissButton" onFail={onFail}>
                  {toElement(
                    DismissButton({
                      onPress: () => setDismissed((count) => count + 1),
                      accessibilityLabel: 'mc3b8 dismiss',
                    }),
                  )}
                  {toElement(
                    DismissButton({
                      onPress: noop,
                      accessibilityLabel: 'mc3b8 dismiss overlay',
                      overlay: true,
                    }),
                  )}
                  <Text>{`mc3b8 dismissed ${dismissed}`}</Text>
                </Section>

                <Section name="SuggestedProfileCard" onFail={onFail}>
                  {toElement(
                    SuggestedProfileCard({
                      profile: card(ANA),
                      accessory: Embed(<Text>mc3b8 accessory</Text>),
                    }),
                  )}
                </Section>

                <Section name="PersonSuggestionItem" onFail={onFail}>
                  {toElement(
                    PersonSuggestionItem({
                      profile: card(LUIS),
                      dismissLabelKey: 'feed.interstitial.users.dismiss',
                      position: 0,
                      report: noop,
                      onDismiss: noop,
                    }),
                  )}
                </Section>

                <Section name="SuggestedUsersInterstitial" onFail={onFail}>
                  {toElement(
                    SuggestedUsersInterstitial({
                      ordinal: 0,
                      slotKey: 'smoke-slot',
                      feedDescriptor: 'smoke',
                    }),
                  )}
                </Section>

                <Text testID="smoke-done" style={smokeStyles.caption}>
                  {`smoke:done ${SMOKE_VIEW_COUNT - failed.size}/${SMOKE_VIEW_COUNT}`}
                </Text>
              </ScrollView>
            </SmokeRoute>
          </SmokeOxy>
        </SmokeSignedIn>
      </QueryClientProvider>
    </View>
  );
}
