/**
 * Smoke screen for the live-rooms store (#2427), `EXPO_PUBLIC_SMOKE=bd12r2427`: the `.bloom`
 * `LiveRoomsStore` (MentionLive) that the rail's live-rooms widget and Android read, driven signed
 * out on fixture rooms. Signed out the app shows the widget only behind a sign-in, so the screen
 * gives the store a fixture reader in place of the Syra client (put back when it leaves) and draws
 * the visible rooms itself from the app's `useLiveRoomsStore`. Nothing reaches the network and no
 * room is pressed. The screen, by itself:
 *
 * - Poll: the first poll lease reads the rooms once and they are drawn; a second lease reads
 *   nothing more; giving both back stops the poll.
 * - Unchanged: a socket refresh that reads the same list again draws nothing again.
 * - Hide: "not interested" takes one room off the list and keeps the others.
 * - Reset: a new viewer has no rooms, hides or fetched state, and a read that was in flight for
 *   the previous viewer lands nowhere.
 *
 * Each case draws `smoke:LiveRooms(<case>) ok` or `smoke:FAIL LiveRooms(<case>) <why>`; the last
 * line is `smoke:done <passed>/4`. No outbound links. Smoke only, never merged.
 */
import { useEffect, useRef, useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Button } from '@oxy.so/bloom/button';
import { useTheme } from '@oxy.so/bloom/theme';

import {
  type LiveRoom,
  LiveRoomsStore$$shared as liveRooms,
} from '@/Sources/MentionLive/LiveRoomsStore.bloom';
import { useLiveRoomsStore } from '@/stores/liveRoomsStore';

export const SMOKE_VIEW_COUNT = 4;

const FIXTURE_ROOMS: LiveRoom[] = [
  { _id: 'bd12-room-1', title: 'Morning news desk', host: 'bd12-host-1', participants: ['a', 'b'] },
  { _id: 'bd12-room-2', title: 'Open mic', host: 'bd12-host-2', participants: ['c'] },
  { _id: 'bd12-room-3', title: 'Design review', host: 'bd12-host-3', participants: [] },
];
const LATE_ROOMS: LiveRoom[] = [
  { _id: 'bd12-room-late', title: 'Previous viewer', host: 'bd12-host-9', participants: [] },
];

/** The app's actions on the store (`stores/liveRoomsStore.ts`). */
const actions = () => useLiveRoomsStore.getState();

const later = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** The fixture reader: counts its reads and hands back the same list each time. */
let reads = 0;
let nextAnswer: () => Promise<LiveRoom[]> = async () => FIXTURE_ROOMS;
const fixtureReader = async () => {
  reads += 1;
  return nextAnswer();
};

/** What the room list last drew, and how many times it rendered. */
let drawnTitles: string[] = [];
let listRenders = 0;

/** The rail widget's visible list (rooms minus hidden ones), read the way the app reads it. */
function RoomList() {
  const rooms = useLiveRoomsStore((state) => state.rooms);
  const hiddenRoomIds = useLiveRoomsStore((state) => state.hiddenRoomIds);
  const hasFetched = useLiveRoomsStore((state) => state.hasFetched);
  const visible = rooms.filter((room) => !hiddenRoomIds.includes(room._id));
  const renders = useRef(0);
  renders.current += 1;
  useEffect(() => {
    drawnTitles = visible.map((room) => room.title);
    listRenders = renders.current;
  });
  return (
    <View style={styles.section}>
      <Text style={styles.state}>{`live rooms (fetched: ${hasFetched})`}</Text>
      {visible.map((room) => (
        <Text key={room._id} style={styles.state}>
          {`● ${room.title} · ${room.participants.length} listening · ${room.host}`}
        </Text>
      ))}
    </View>
  );
}

type Outcome = 'ok' | `fail ${string}`;

const sameList = (titles: string[], expected: string[]) =>
  titles.length === expected.length && titles.every((title, index) => title === expected[index]);

async function runPoll(): Promise<Outcome> {
  const first = actions().startPolling();
  await later(100);
  if (reads !== 1) return `fail the first lease read ${reads} times`;
  if (
    !sameList(
      drawnTitles,
      FIXTURE_ROOMS.map((room) => room.title),
    )
  ) {
    return `fail drew ${JSON.stringify(drawnTitles)}`;
  }
  if (!useLiveRoomsStore.getState().hasFetched) return 'fail not fetched after a read';
  const second = actions().startPolling();
  await later(50);
  if (reads !== 1) return 'fail a second lease read again';
  actions().stopPolling(first);
  actions().stopPolling(second);
  actions().refreshObservedLiveRooms(); // no lease left: the socket signal reads nothing
  await later(50);
  if (reads !== 1) return 'fail a refresh with no lease read';
  return 'ok';
}

async function runUnchanged(): Promise<Outcome> {
  const lease = actions().startPolling();
  await later(100);
  const readsBefore = reads;
  const rendersBefore = listRenders;
  actions().refreshObservedLiveRooms(); // the `rooms:live:updated` socket signal
  await later(100);
  actions().stopPolling(lease);
  if (reads !== readsBefore + 1) return `fail the refresh read ${reads - readsBefore} times`;
  if (listRenders !== rendersBefore) return 'fail the same list drew again';
  return 'ok';
}

async function runHide(): Promise<Outcome> {
  actions().hideRoom('bd12-room-2');
  await later(50);
  const expected = ['Morning news desk', 'Design review'];
  if (!sameList(drawnTitles, expected)) return `fail drew ${JSON.stringify(drawnTitles)}`;
  const rendersBefore = listRenders;
  actions().hideRoom('bd12-room-2');
  await later(50);
  if (listRenders !== rendersBefore) return 'fail hiding a hidden room drew again';
  return 'ok';
}

async function runReset(): Promise<Outcome> {
  nextAnswer = async () => {
    await later(200);
    return LATE_ROOMS;
  };
  const inFlight = actions().fetchLiveRooms();
  await later(20);
  actions().resetViewerState(); // a new viewer, while the previous one's read is in flight
  await inFlight;
  await later(50);
  const state = useLiveRoomsStore.getState();
  if (state.rooms.length !== 0) return `fail ${state.rooms.length} room(s) after the reset`;
  if (state.hiddenRoomIds.length !== 0) return 'fail hides carried over';
  if (state.hasFetched) return 'fail the late read counted as fetched';
  if (drawnTitles.length !== 0) return `fail drew ${JSON.stringify(drawnTitles)}`;
  return 'ok';
}

export function Bd12r2427SmokeEntry() {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const [outcomes, setOutcomes] = useState<Readonly<Record<string, Outcome>>>({});
  const [hidden, setHidden] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const appReader = liveRooms.reader;
    const fail = (error: unknown): Outcome =>
      `fail ${error instanceof Error ? error.message : String(error)}`;
    const run = async () => {
      actions().resetViewerState();
      liveRooms.reader = fixtureReader;
      reads = 0;
      nextAnswer = async () => FIXTURE_ROOMS;
      await later(50); // the list draws first
      const cases: [string, () => Promise<Outcome>][] = [
        ['LiveRooms(Poll)', runPoll],
        ['LiveRooms(Unchanged)', runUnchanged],
        ['LiveRooms(Hide)', runHide],
        ['LiveRooms(Reset)', runReset],
      ];
      for (const [name, body] of cases) {
        const outcome = await body().catch(fail);
        if (cancelled) return;
        setOutcomes((previous) => ({ ...previous, [name]: outcome }));
      }
    };
    void run();
    return () => {
      cancelled = true;
      actions().resetViewerState();
      liveRooms.reader = appReader;
    };
  }, []);

  if (hidden) return null;
  const names = ['LiveRooms(Poll)', 'LiveRooms(Unchanged)', 'LiveRooms(Hide)', 'LiveRooms(Reset)'];
  const finished = names.filter((name) => outcomes[name] !== undefined).length;
  const passed = names.filter((name) => outcomes[name] === 'ok').length;

  return (
    <View
      testID="bd12r2427-smoke"
      style={[StyleSheet.absoluteFill, { backgroundColor: theme.colors.background }]}
    >
      <ScrollView
        contentContainerStyle={{ paddingTop: insets.top + 12, paddingBottom: insets.bottom + 48 }}
      >
        <Text style={styles.title}>Mention live-rooms store smoke (bd12r2427)</Text>
        <RoomList />
        {names.map((name) => {
          const outcome = outcomes[name];
          return (
            <View key={name} style={styles.section}>
              <Text style={styles.caption}>
                {outcome === undefined
                  ? `smoke:${name} running`
                  : outcome === 'ok'
                    ? `smoke:${name} ok`
                    : `smoke:FAIL ${name} ${outcome.slice(5)}`}
              </Text>
            </View>
          );
        })}
        {finished === SMOKE_VIEW_COUNT ? (
          <Text testID="smoke-done" style={styles.caption}>
            {`smoke:done ${passed}/${SMOKE_VIEW_COUNT}`}
          </Text>
        ) : null}
        <Button testID="bd12r2427-show-app" onPress={() => setHidden(true)}>
          bd12r2427 show app
        </Button>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  title: { fontSize: 20, fontWeight: '700', paddingHorizontal: 16, paddingBottom: 8 },
  section: { paddingVertical: 12, borderBottomWidth: StyleSheet.hairlineWidth },
  caption: { fontFamily: 'monospace', fontSize: 13, paddingHorizontal: 16, paddingBottom: 6 },
  state: { fontSize: 15, paddingHorizontal: 16 },
});
