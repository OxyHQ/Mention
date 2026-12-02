/**
 * The mc9b19 smoke screen (`EXPO_PUBLIC_SMOKE=mc9b19`, mounted by `app/_layout.tsx`): the
 * settings pages components batch 19 moves to `.bloom`, over the app, so a native tester can
 * check a release Hermes build for crashes without signing in. The mc5b12 screen is the pattern.
 *
 * - Blocked accounts lists Ana; Restricted accounts lists Luis; Muted accounts lists Omar;
 *   Activity notifications lists Sara. Every read is answered here: nothing reaches Oxy or
 *   Mention.
 * - The tester types `mei` into either search field: Mei shows up with an add button (the
 *   search answer is stood in for). The block, restrict, unmute and bell buttons answer
 *   success; only Mention's best-effort privacy-cache refresh after a block leaves the device.
 * - A view that throws draws `smoke:FAIL <Name> <message>` in its place; the last line is
 *   `smoke:done <drawn>/4`.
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

// The views batch 19 moves to `.bloom`.
import { ActivitySubscriptionsScreen } from '@/components/settings/pages/notifications/subscriptions.bloom';
import { BlockedUsersScreen } from '@/components/settings/pages/privacy/blocked.bloom';
import { MutedAccountsScreen } from '@/components/settings/pages/privacy/muted-accounts.bloom';
import { RestrictedUsersScreen } from '@/components/settings/pages/privacy/restricted.bloom';

import { viewerQueryKeys } from '@/lib/viewerQueryKeys';
import { muteService } from '@/services/muteService';
import { searchService } from '@/services/searchService';
import { subscriptionService } from '@/services/subscriptionService';
import { ANA, LUIS, MEI, OMAR, SARA, postUser } from './batch1SmokeFixture';
import {
  BATCH4_OXY_ANSWERS,
  SMOKE_VIEWER,
  createBatch4SmokeQueryClient,
  installBatch4StandIns,
} from './batch4SmokeFixture';
import { Section, SmokeOxy, SmokeSignedIn, failedView, smokeStyles } from './smokeKit';
import { SmokeRoute } from './smokeRoute';

export const SMOKE_VIEW_COUNT = 4;

const SUBSCRIPTIONS_PAGE = {
  subscriptions: [{ author: postUser(SARA), createdAt: '2026-11-29T12:00:00Z' }],
};

/** Batch 4's answers, plus the privacy lists and the people search these pages read. */
const OXY_ANSWERS = {
  ...BATCH4_OXY_ANSWERS,
  users: {
    ...BATCH4_OXY_ANSWERS.users,
    async getMany(ids: string[]) {
      return [ANA, LUIS, MEI, OMAR, SARA].filter((user) => ids.includes(user.id));
    },
    async search(query: string) {
      return { data: [MEI].filter((user) => user.username.includes(query.toLowerCase())) };
    },
  },
  privacy: {
    async blocked() {
      return [{ blockedId: ANA.id }];
    },
    async restricted() {
      return [{ restrictedId: LUIS.id }];
    },
    async block() {},
    async unblock() {},
    async restrict() {},
    async unrestrict() {},
  },
};

/** Batch 4's client, plus the first page of activity subscriptions. */
function createBatch19SmokeQueryClient() {
  const client = createBatch4SmokeQueryClient();
  client.setQueryData(viewerQueryKeys.subscriptions(SMOKE_VIEWER.id), {
    pages: [SUBSCRIPTIONS_PAGE],
    pageParams: [undefined],
  });
  return client;
}

/** The Mention services these pages call directly, answered in place; returns the undo. */
function installBatch19StandIns(): () => void {
  const saved = {
    getMutedUsers: muteService.getMutedUsers,
    unmuteUser: muteService.unmuteUser,
    list: subscriptionService.list,
    unsubscribe: subscriptionService.unsubscribe,
    searchUsers: searchService.searchUsers,
  };
  muteService.getMutedUsers = async () =>
    [{ mutedId: OMAR.id }] as Awaited<ReturnType<typeof muteService.getMutedUsers>>;
  muteService.unmuteUser = async () => true;
  subscriptionService.list = async () => SUBSCRIPTIONS_PAGE;
  subscriptionService.unsubscribe = (async () => undefined) as never;
  searchService.searchUsers = (async () => []) as never;
  return () => {
    muteService.getMutedUsers = saved.getMutedUsers;
    muteService.unmuteUser = saved.unmuteUser;
    subscriptionService.list = saved.list;
    subscriptionService.unsubscribe = saved.unsubscribe;
    searchService.searchUsers = saved.searchUsers;
  };
}

export function Mc9b19SmokeEntry() {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const store = useStore();
  const [client] = useState(createBatch19SmokeQueryClient);
  // Installed during the first draw, before any view reads what it stands in for.
  const [restore] = useState(() => {
    const batch4 = installBatch4StandIns(store);
    const batch19 = installBatch19StandIns();
    return () => {
      batch19();
      batch4();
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
      testID="mc9b19-smoke"
      style={[StyleSheet.absoluteFill, { backgroundColor: theme.colors.background }]}
    >
      <QueryClientProvider client={client}>
        <SmokeSignedIn viewer={SMOKE_VIEWER}>
          <SmokeOxy answers={OXY_ANSWERS}>
            {/* Every view sits on a route of its own: no press here moves the app. */}
            <SmokeRoute pathname="/smoke">
              <ScrollView
                contentContainerStyle={{
                  paddingTop: insets.top + 12,
                  paddingBottom: insets.bottom + 48,
                }}
                keyboardShouldPersistTaps="handled"
              >
                <Text style={smokeStyles.title}>Mention components batch 19 smoke (mc9b19)</Text>

                <Section name="BlockedUsersScreen" onFail={onFail}>
                  {toElement(BlockedUsersScreen())}
                </Section>

                <Section name="RestrictedUsersScreen" onFail={onFail}>
                  {toElement(RestrictedUsersScreen())}
                </Section>

                <Section name="MutedAccountsScreen" onFail={onFail}>
                  {toElement(MutedAccountsScreen())}
                </Section>

                <Section name="ActivitySubscriptionsScreen" onFail={onFail}>
                  {toElement(ActivitySubscriptionsScreen())}
                </Section>

                <Text testID="smoke-done" style={smokeStyles.caption}>
                  {`smoke:done ${SMOKE_VIEW_COUNT - failed.size}/${SMOKE_VIEW_COUNT}`}
                </Text>

                <Button testID="mc9b19-show-app" onPress={() => setHidden(true)}>
                  mc9b19 show app
                </Button>
              </ScrollView>
            </SmokeRoute>
          </SmokeOxy>
        </SmokeSignedIn>
      </QueryClientProvider>
    </View>
  );
}
