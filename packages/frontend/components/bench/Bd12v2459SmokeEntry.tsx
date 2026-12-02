/**
 * Smoke screen for the video-sound store (#2459), `EXPO_PUBLIC_SMOKE=bd12v2459`: the `.bloom`
 * `VideoMuteStore` (MentionMedia) as the mute button and the video players drive it, signed out,
 * with no video and nothing from the network. The screen, by itself:
 *
 * - Toggle: reads the saved choice, then presses "mute" twice the way the mute button does
 *   (`toggleMuted`): each press flips the drawn player and saves the choice.
 * - NextVideo: with sound on, a second player drawn afterwards starts with sound; muted, a third
 *   starts muted; a fresh read of the saved choice (the next app start) keeps it.
 *
 * A player's state is read once it has drawn (`waitForDrawn`), never after a fixed delay: in the
 * release build a newly shown player's effect can land well after 30 ms (8a, 12-03: "shows
 * undefined" while the screen drew "third video: muted").
 *
 * The viewer's saved choice is put back when the screen leaves. Each case draws
 * `smoke:VideoMute(<case>) ok` or `smoke:FAIL VideoMute(<case>) <why>`; the last line is
 * `smoke:done <passed>/2`. No outbound links. Smoke only, never merged.
 */
import { useEffect, useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Button } from '@oxy.so/bloom/button';
import { useTheme } from '@oxy.so/bloom/theme';

import { useVideoMuteStore } from '@/stores/videoMuteStore';
import { Storage } from '@/utils/storage';

export const SMOKE_VIEW_COUNT = 2;

const VIDEO_MUTE_STORAGE_KEY = 'pref:global:videoMuted';

const later = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** What each mounted player last drew, written after it renders. */
const drawnState = new Map<string, string>();

/**
 * Waits until `drawn(name)` is `expected` (or, without `expected`, until the player has drawn at
 * all), polling every 10 ms for up to `timeoutMs`; resolves to what the player last drew.
 */
export async function waitForDrawn(
  drawn: (name: string) => string | undefined,
  name: string,
  expected?: string,
  timeoutMs = 3000,
): Promise<string | undefined> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const state = drawn(name);
    if (state !== undefined && (expected === undefined || state === expected)) return state;
    if (Date.now() >= deadline) return state;
    await later(10);
  }
}

/** A video player on screen: draws the sound state it reads from the store. */
function Player({ name }: { name: string }) {
  const isMuted = useVideoMuteStore((state) => state.isMuted);
  useEffect(() => {
    drawnState.set(name, isMuted ? 'muted' : 'sound');
  }, [name, isMuted]);
  return (
    <Text testID={`bd12v2459-${name}`} style={styles.state}>
      {`${name}: ${isMuted ? 'muted' : 'sound'}`}
    </Text>
  );
}

type Outcome = 'ok' | `fail ${string}`;

const store = () => useVideoMuteStore.getState();

async function runToggle(drawn: (name: string) => string | undefined): Promise<Outcome> {
  await store().loadMutedState();
  if (store().isLoading) return 'fail the saved choice was never read';
  for (const press of [1, 2]) {
    const before = store().isMuted;
    await store().toggleMuted();
    const now = store().isMuted;
    if (now === before) return `fail press ${press}: the sound did not change`;
    const shown = await waitForDrawn(drawn, 'first video', now ? 'muted' : 'sound');
    if (shown !== (now ? 'muted' : 'sound')) {
      return `fail press ${press}: the drawn player shows ${shown}`;
    }
    const saved = await Storage.get<boolean>(VIDEO_MUTE_STORAGE_KEY);
    if (saved !== now) return `fail press ${press}: saved ${String(saved)}, store ${String(now)}`;
  }
  return 'ok';
}

async function runNextVideo(
  show: (name: string) => void,
  drawn: (name: string) => string | undefined,
): Promise<Outcome> {
  await store().setMuted(false);
  show('second video');
  const second = await waitForDrawn(drawn, 'second video');
  if (second !== 'sound') return `fail the next video after an unmute shows ${second}`;
  await store().setMuted(true);
  show('third video');
  const third = await waitForDrawn(drawn, 'third video');
  if (third !== 'muted') return `fail the next video after a mute shows ${third}`;
  await store().loadMutedState();
  if (!store().isMuted) return 'fail a fresh read lost the mute';
  await store().setMuted(false);
  await store().loadMutedState();
  if (store().isMuted) return 'fail a fresh read lost the sound';
  return 'ok';
}

export function Bd12v2459SmokeEntry() {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const [outcomes, setOutcomes] = useState<Readonly<Record<string, Outcome>>>({});
  const [players, setPlayers] = useState<readonly string[]>(['first video']);
  const [hidden, setHidden] = useState(false);

  useEffect(() => {
    let cancelled = false;
    let savedBefore: boolean | null = null;
    const fail = (error: unknown): Outcome =>
      `fail ${error instanceof Error ? error.message : String(error)}`;
    const drawn = (name: string) => drawnState.get(name);
    const show = (name: string) => setPlayers((previous) => [...previous, name]);
    const run = async () => {
      await waitForDrawn(drawn, 'first video'); // the first player draws first
      savedBefore = (await Storage.get<boolean>(VIDEO_MUTE_STORAGE_KEY)) ?? null;
      const toggle = await runToggle(drawn).catch(fail);
      if (cancelled) return;
      setOutcomes((previous) => ({ ...previous, 'VideoMute(Toggle)': toggle }));
      const next = await runNextVideo(show, drawn).catch(fail);
      if (cancelled) return;
      setOutcomes((previous) => ({ ...previous, 'VideoMute(NextVideo)': next }));
    };
    void run();
    return () => {
      cancelled = true;
      if (savedBefore === null) void Storage.remove(VIDEO_MUTE_STORAGE_KEY);
      else void Storage.set(VIDEO_MUTE_STORAGE_KEY, savedBefore);
    };
  }, []);

  if (hidden) return null;
  const names = ['VideoMute(Toggle)', 'VideoMute(NextVideo)'];
  const finished = names.filter((name) => outcomes[name] !== undefined).length;
  const passed = names.filter((name) => outcomes[name] === 'ok').length;

  return (
    <View
      testID="bd12v2459-smoke"
      style={[StyleSheet.absoluteFill, { backgroundColor: theme.colors.background }]}
    >
      <ScrollView
        contentContainerStyle={{ paddingTop: insets.top + 12, paddingBottom: insets.bottom + 48 }}
      >
        <Text style={styles.title}>Mention video-sound store smoke (bd12v2459)</Text>
        {players.map((name) => (
          <Player key={name} name={name} />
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
        <Button testID="bd12v2459-show-app" onPress={() => setHidden(true)}>
          bd12v2459 show app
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
