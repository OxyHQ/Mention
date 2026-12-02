/**
 * The mc4b11 smoke screen (`EXPO_PUBLIC_SMOKE=mc4b11`, mounted by `app/_layout.tsx`): the views
 * components batch 11 moves to `.bloom`, over the app, so a native tester can check a release
 * Hermes build for crashes without signing in. The mc3b10 screen is the pattern.
 *
 * - MembershipDirectory lists three sample members; LiveRoomsWidget shows two sample rooms (its
 *   polling is stood in for, so nothing reaches Syra); KeyboardShortcutsModal is web only and
 *   draws nothing on native, which is its check there.
 * - MentionHomeHeader needs the tabs navigator and the app shell, which only the home tab has:
 *   the tester presses `mc4b11 show app`, which hides this screen, and checks the home tab's
 *   header (logo, search, Ask Alia, notifications) draws and its buttons respond.
 * - A view that throws draws `smoke:FAIL <Name> <message>` in its place; the last line is
 *   `smoke:done <drawn>/3`.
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

// The views batch 11 moves to `.bloom` (MentionHomeHeader is checked on the app, see above).
import { KeyboardShortcutsModal } from '@/components/KeyboardShortcutsModal.bloom';
import { MembershipDirectory } from '@/components/Memberships/MembershipDirectory.bloom';
import { LiveRoomsWidget } from '@/components/widgets/LiveRoomsWidget.bloom';

import type { Room } from '@/lib/syraApi';
import { membershipsService } from '@/services/membershipsService';
import { useLiveRoomsStore } from '@/stores/liveRoomsStore';
import { ANA, LUIS, MEI } from './batch1SmokeFixture';
import {
  BATCH4_OXY_ANSWERS,
  SMOKE_MEMBERSHIP_COMMUNITY_ID,
  SMOKE_VIEWER,
  createBatch4SmokeQueryClient,
  installBatch4StandIns,
} from './batch4SmokeFixture';
import { Section, SmokeOxy, SmokeSignedIn, failedView, smokeStyles } from './smokeKit';
import { SmokeRoute } from './smokeRoute';

export const SMOKE_VIEW_COUNT = 3;

const noop = () => undefined;

const room = (id: string, title: string, host: string, listeners: number): Room =>
  ({
    _id: id,
    title,
    host,
    type: 'talk',
    status: 'live',
    participants: Array.from({ length: listeners }, (_, index) => `${id}-listener-${index}`),
    speakers: [host],
  }) as Room;

export const SMOKE_ROOMS: Room[] = [
  room('smoke-room-1', 'mc4b11 room one', ANA.id, 12),
  room('smoke-room-2', 'mc4b11 room two', LUIS.id, 3),
];

/** Batch 4's answers, and the room hosts LiveRoomsWidget reads by id. */
const OXY_ANSWERS = {
  users: {
    ...BATCH4_OXY_ANSWERS.users,
    async get(id: string) {
      const found = [ANA, LUIS, MEI].find((user) => user.id === id);
      if (found) return found;
      throw Object.assign(new Error(`smoke: no such account ${id}`), { status: 404 });
    },
  },
};

/** The members the directory lists, and the live rooms the widget shows; returns the undo. */
function installBatch11StandIns(): () => void {
  const directory = membershipsService.directory;
  membershipsService.directory = async () =>
    [ANA, LUIS, MEI].map((user) => ({ oxyUserId: user.id }));
  const previous = useLiveRoomsStore.getState();
  useLiveRoomsStore.setState({
    rooms: SMOKE_ROOMS,
    hasFetched: true,
    error: null,
    hiddenRoomIds: [],
    startPolling: () => 0,
    stopPolling: noop,
  });
  return () => {
    membershipsService.directory = directory;
    useLiveRoomsStore.setState(previous, true);
  };
}

export function Mc4b11SmokeEntry() {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const store = useStore();
  const [client] = useState(createBatch4SmokeQueryClient);
  // Installed during the first draw, before any view reads what it stands in for.
  const [restore] = useState(() => {
    const undoBatch4 = installBatch4StandIns(store);
    const undoBatch11 = installBatch11StandIns();
    return () => {
      undoBatch11();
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
      testID="mc4b11-smoke"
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
              >
                <Text style={smokeStyles.title}>Mention components batch 11 smoke (mc4b11)</Text>

                <Section name="MembershipDirectory" onFail={onFail}>
                  {toElement(MembershipDirectory({ communityId: SMOKE_MEMBERSHIP_COMMUNITY_ID }))}
                </Section>

                <Section name="LiveRoomsWidget" onFail={onFail}>
                  {toElement(LiveRoomsWidget({ divider: true }))}
                </Section>

                <Section name="KeyboardShortcutsModal" onFail={onFail}>
                  {toElement(KeyboardShortcutsModal({ visible: true, onClose: noop }))}
                </Section>

                <Text testID="smoke-done" style={smokeStyles.caption}>
                  {`smoke:done ${SMOKE_VIEW_COUNT - failed.size}/${SMOKE_VIEW_COUNT}`}
                </Text>

                <Button testID="mc4b11-show-app" onPress={() => setHidden(true)}>
                  mc4b11 show app
                </Button>
              </ScrollView>
            </SmokeRoute>
          </SmokeOxy>
        </SmokeSignedIn>
      </QueryClientProvider>
    </View>
  );
}
