/**
 * Smoke screen for the live-presence store (#2479), `EXPO_PUBLIC_SMOKE=bd12p2479`: the `.bloom`
 * `LivePresenceStore` (MentionLive) as the app's presence poll and its avatars use it, signed out,
 * on fixture live lists (nothing reaches the network; no avatar is pressed). The screen, by itself:
 *
 * - GoLive: with two hosts' avatars on screen, a live list naming one of them puts the live ring on
 *   that avatar only; the other avatar does not even re-render.
 * - Changes: the host moves room and the second host goes live; the same list again re-renders
 *   nobody; rows missing an id are skipped; a reset (new viewer) takes every ring off.
 * - Demand: the poll is wanted while an avatar is on screen and not once none is.
 *
 * The app's routes (`children`) mount only once the screen is dismissed ("show app"): the home
 * feed's post headers are live avatars too, and drawn under the screen they kept the poll wanted
 * after the screen's last avatar left (8a, 12-03: "demand stayed with no avatar on screen").
 *
 * The app's presence poll (`LivePresencePoller`, signed out) would fetch the real live list as soon
 * as an avatar is on screen and write it over the fixture, so the screen first cancels any fetch in
 * flight and gives that query a fresh, empty answer: the poll does not run while the screen does.
 *
 * Each case draws `smoke:LivePresence(<case>) ok` or `smoke:FAIL LivePresence(<case>) <why>`; the
 * last line is `smoke:done <passed>/3`. No outbound links. Smoke only, never merged.
 */
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Button } from '@oxy.so/bloom/button';
import { useTheme } from '@oxy.so/bloom/theme';

import { LiveAvatar } from '@/components/ui/LiveAvatar';
import { queryClient } from '@/lib/queryClient';
import { viewerQueryKeys } from '@/lib/viewerQueryKeys';
import {
  getLiveRoomId,
  resetLivePresence,
  setLivePresence,
  useHasLivePresenceDemand,
  useLiveUser,
} from '@/stores/livePresenceStore';

export const SMOKE_VIEW_COUNT = 3;

const HOST_A = 'bd12-smoke-host-a';
const HOST_B = 'bd12-smoke-host-b';

/** The signed-out presence poll's query (`LivePresencePoller`). */
const LIVE_USERS_KEY = viewerQueryKeys.liveUsers(undefined);

const later = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** What each host's reader last drew, and how many times it rendered. */
const drawnRoom = new Map<string, string | undefined>();
const renders = new Map<string, number>();
let demandNow = false;

/** One host on screen: the app's live avatar, plus a probe of the same keyed read. */
function Host({ userId }: { userId: string }) {
  const { isLive, roomId } = useLiveUser(userId);
  const count = useRef(0);
  count.current += 1;
  useEffect(() => {
    drawnRoom.set(userId, roomId);
    renders.set(userId, count.current);
  });
  return (
    <View style={styles.host}>
      <LiveAvatar userId={userId} size={48} />
      <Text style={styles.state}>{`${userId}: ${isLive ? `live in ${roomId}` : 'not live'}`}</Text>
    </View>
  );
}

function Demand() {
  const hasDemand = useHasLivePresenceDemand();
  useEffect(() => {
    demandNow = hasDemand;
  }, [hasDemand]);
  return <Text style={styles.state}>{`presence poll wanted: ${hasDemand}`}</Text>;
}

type Outcome = 'ok' | `fail ${string}`;
type Show = (hosts: readonly string[]) => Promise<void>;

async function runGoLive(show: Show): Promise<Outcome> {
  await show([HOST_A, HOST_B]);
  const rendersB = renders.get(HOST_B) ?? 0;
  setLivePresence([{ userId: HOST_A, roomId: 'room-1' }]);
  await later(50);
  if (drawnRoom.get(HOST_A) !== 'room-1') return `fail host A draws ${drawnRoom.get(HOST_A)}`;
  if (drawnRoom.get(HOST_B) !== undefined) return `fail host B draws ${drawnRoom.get(HOST_B)}`;
  if ((renders.get(HOST_B) ?? 0) !== rendersB) return 'fail host B re-rendered';
  return 'ok';
}

async function runChanges(): Promise<Outcome> {
  setLivePresence([
    { userId: HOST_A, roomId: 'room-2' },
    { userId: HOST_B, roomId: 'room-3' },
  ]);
  await later(50);
  if (drawnRoom.get(HOST_A) !== 'room-2') return `fail a move draws ${drawnRoom.get(HOST_A)}`;
  if (drawnRoom.get(HOST_B) !== 'room-3') return `fail host B draws ${drawnRoom.get(HOST_B)}`;
  const rendersA = renders.get(HOST_A) ?? 0;
  const rendersB = renders.get(HOST_B) ?? 0;
  setLivePresence([
    { userId: HOST_B, roomId: 'room-3' },
    { userId: HOST_A, roomId: 'room-2' },
    { userId: null, roomId: 'room-9' },
    { userId: 'bd12-smoke-no-room', roomId: null },
  ]);
  await later(50);
  if ((renders.get(HOST_A) ?? 0) !== rendersA || (renders.get(HOST_B) ?? 0) !== rendersB) {
    return 'fail the same list re-rendered a host';
  }
  if (getLiveRoomId('bd12-smoke-no-room') !== undefined) return 'fail a row with no room counted';
  resetLivePresence();
  await later(50);
  if (drawnRoom.get(HOST_A) !== undefined || drawnRoom.get(HOST_B) !== undefined) {
    return 'fail a new viewer still sees someone live';
  }
  return 'ok';
}

async function runDemand(show: Show): Promise<Outcome> {
  if (!demandNow) return 'fail no demand with avatars on screen';
  await show([]);
  if (demandNow) return 'fail demand stayed with no avatar on screen';
  await show([HOST_A]);
  if (!demandNow) return 'fail demand did not come back';
  return 'ok';
}

export function Bd12p2479SmokeEntry({ children }: { children?: ReactNode }) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const [outcomes, setOutcomes] = useState<Readonly<Record<string, Outcome>>>({});
  const [hosts, setHosts] = useState<readonly string[]>([]);
  const [hidden, setHidden] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const fail = (error: unknown): Outcome =>
      `fail ${error instanceof Error ? error.message : String(error)}`;
    const show: Show = async (next) => {
      setHosts(next);
      await later(50);
    };
    const run = async () => {
      // Keep the real poll out: no fetch in flight, and a fresh answer it will not refetch for 30 s.
      await queryClient.cancelQueries({ queryKey: LIVE_USERS_KEY, exact: true });
      queryClient.setQueryData(LIVE_USERS_KEY, []);
      await later(50);
      resetLivePresence();
      const cases: [string, () => Promise<Outcome>][] = [
        ['LivePresence(GoLive)', () => runGoLive(show)],
        ['LivePresence(Changes)', runChanges],
        ['LivePresence(Demand)', () => runDemand(show)],
      ];
      for (const [name, body] of cases) {
        const outcome = await body().catch(fail);
        if (cancelled) return;
        setOutcomes((previous) => ({ ...previous, [name]: outcome }));
      }
      await show([]); // no avatar left on screen: the poll is not wanted after the run
    };
    void run();
    return () => {
      cancelled = true;
      resetLivePresence();
    };
  }, []);

  if (hidden) return <>{children}</>;
  const names = ['LivePresence(GoLive)', 'LivePresence(Changes)', 'LivePresence(Demand)'];
  const finished = names.filter((name) => outcomes[name] !== undefined).length;
  const passed = names.filter((name) => outcomes[name] === 'ok').length;

  return (
    <View
      testID="bd12p2479-smoke"
      style={[StyleSheet.absoluteFill, { backgroundColor: theme.colors.background }]}
    >
      <ScrollView
        contentContainerStyle={{ paddingTop: insets.top + 12, paddingBottom: insets.bottom + 48 }}
      >
        <Text style={styles.title}>Mention live-presence store smoke (bd12p2479)</Text>
        <Demand />
        {hosts.map((userId) => (
          <Host key={userId} userId={userId} />
        ))}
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
        <Button testID="bd12p2479-show-app" onPress={() => setHidden(true)}>
          bd12p2479 show app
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
  host: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16, paddingVertical: 6 },
});
