/**
 * Smoke screen for components batch 30 (#2435), `EXPO_PUBLIC_SMOKE=mc29b30`: the welcome screen's
 * starter packs (`WelcomeStarterPacks.bloom`) and the Videos tab's followed-account avatars
 * (`FollowingAvatars.bloom`), for crash checks on a release build, as a stand-in signed-in viewer
 * (the app itself stays signed out). A view that throws draws `smoke:FAIL <Name> <message>` in its
 * place; the last line is `smoke:done <drawn>/2`. Smoke only, never merged.
 *
 * - WelcomeStarterPacks lists two sample packs (the list read is stood in for, so nothing reaches
 *   the API). Nothing is pressed, so no follow and no "used" record is sent.
 * - FollowingAvatars draws the viewer's first followed accounts (the follow graph and the profiles
 *   are stood-in Oxy answers).
 *
 * The batch's third view, PreparedPlusCheckout, is reached only through the development-only
 * provider preview of /plus (`plusProviderPreview`), so a release build does not contain it.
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

import { FollowingAvatars } from '@/components/videos/FollowingAvatars.bloom';
import { WelcomeStarterPacks } from '@/components/welcome/WelcomeStarterPacks.bloom';
import { starterPacksService } from '@/services/starterPacksService';

import { ANA, LUIS } from './batch1SmokeFixture';
import {
  BATCH4_OXY_ANSWERS,
  SMOKE_VIEWER,
  createBatch4SmokeQueryClient,
  installBatch4StandIns,
} from './batch4SmokeFixture';
import { Section, SmokeOxy, SmokeSignedIn, Variant, failedView, smokeStyles } from './smokeKit';
import { SmokeRoute } from './smokeRoute';

export const SMOKE_VIEW_COUNT = 2;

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

/** The viewer follows Ana and Luis; their profiles come from batch 4's answers. */
const OXY_ANSWERS = {
  ...BATCH4_OXY_ANSWERS,
  follows: {
    async viewerGraph() {
      return { followingIds: [ANA.id, LUIS.id], followerIds: [] };
    },
  },
};

/** The packs the welcome screen lists; returns the undo. */
function installBatch30StandIns(): () => void {
  const list = starterPacksService.list;
  starterPacksService.list = (async () => ({
    items: [
      pack('mc29b30-pack-1', 'mc29b30 pack one', ANA),
      pack('mc29b30-pack-2', 'mc29b30 pack two', LUIS),
    ],
  })) as never;
  return () => {
    starterPacksService.list = list;
  };
}

export function Mc29b30SmokeEntry() {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const store = useStore();
  const [client] = useState(createBatch4SmokeQueryClient);
  // Installed during the first draw, before any view reads what it stands in for.
  const [restore] = useState(() => {
    const undoBatch4 = installBatch4StandIns(store);
    const undoBatch30 = installBatch30StandIns();
    return () => {
      undoBatch30();
      undoBatch4();
    };
  });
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
      testID="mc29b30-smoke"
      style={[StyleSheet.absoluteFill, { backgroundColor: theme.colors.background }]}
    >
      <QueryClientProvider client={client}>
        <SmokeSignedIn viewer={SMOKE_VIEWER}>
          <SmokeOxy answers={OXY_ANSWERS}>
            <ScrollView
              contentContainerStyle={{
                paddingTop: insets.top + 12,
                paddingBottom: insets.bottom + 48,
              }}
            >
              <Text style={smokeStyles.title}>Mention components batch 30 smoke (mc29b30)</Text>

              {/* Every view sits on a route of its own: no press here moves the app. */}
              <SmokeRoute pathname="/welcome">
                <Section name="WelcomeStarterPacks" onFail={onFail}>
                  {toElement(WelcomeStarterPacks())}
                </Section>
              </SmokeRoute>

              <SmokeRoute pathname="/videos">
                <Section name="FollowingAvatars" onFail={onFail}>
                  <Variant
                    name="FollowingAvatars"
                    label="mc29b30 followed accounts"
                    onFail={onFail}
                  >
                    {toElement(FollowingAvatars())}
                  </Variant>
                </Section>
              </SmokeRoute>

              <Text testID="smoke-done" style={smokeStyles.caption}>
                {`smoke:done ${SMOKE_VIEW_COUNT - failed.size}/${SMOKE_VIEW_COUNT}`}
              </Text>

              <Button testID="mc29b30-show-app" onPress={() => setHidden(true)}>
                mc29b30 show app
              </Button>
            </ScrollView>
          </SmokeOxy>
        </SmokeSignedIn>
      </QueryClientProvider>
    </View>
  );
}
