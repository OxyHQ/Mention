/**
 * Smoke screen for batch 39 (#2470), `EXPO_PUBLIC_SMOKE=mc29r2470`: the live feature runtime,
 * now `components/providers/LiveFeatureRuntime.bloom`, loaded and mounted on a release build.
 * Signed out the live-room entry only says "Sign in", so the screen asks for the runtime itself
 * through the app's `useLiveRoom().requestRuntime()`; the app's own `LiveFeatureHost` (in
 * AppProviders) then loads the chunk and mounts it. No room is joined or created and nothing is
 * pressed. The screen, by itself:
 *
 * - Chunk: `import()` of the runtime module resolves with `LiveFeatureRuntime` and
 *   `LiveCreateRoomRuntime`.
 * - Bind: requesting the runtime mounts it, and it binds one SDK room controller (with join and
 *   leave) to Mention's `liveRoomRuntimeController`.
 * - Stable: asking again keeps the same runtime: no second bind, no unbind, no room joined.
 *
 * Each case draws `smoke:LiveRuntime(<case>) ok` or `smoke:FAIL LiveRuntime(<case>) <why>`; the
 * last line is `smoke:done <passed>/3`. No outbound links. Smoke only, never merged.
 */
import { useEffect, useRef, useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Button } from '@oxy.so/bloom/button';
import { useTheme } from '@oxy.so/bloom/theme';

import {
  type LiveRoomRuntimeBridge,
  liveRoomRuntimeController,
  useLiveRoom,
} from '@/context/LiveRoomContext';

export const SMOKE_VIEW_COUNT = 3;

const NAMES = ['LiveRuntime(Chunk)', 'LiveRuntime(Bind)', 'LiveRuntime(Stable)'];

const later = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export function Mc29r2470SmokeEntry() {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const live = useLiveRoom();
  const liveRef = useRef(live);
  liveRef.current = live;
  const [outcomes, setOutcomes] = useState<Record<string, string>>({});
  const [hidden, setHidden] = useState(false);

  useEffect(() => {
    let cancelled = false;
    // Count the runtime's binds by wrapping the controller's own method (put back on leaving).
    const realBind = liveRoomRuntimeController.bindRuntime;
    const bridges: LiveRoomRuntimeBridge[] = [];
    let unbinds = 0;
    liveRoomRuntimeController.bindRuntime = (bridge) => {
      bridges.push(bridge);
      const unbind = realBind(bridge);
      return () => {
        unbinds += 1;
        unbind();
      };
    };

    const waitFor = async (predicate: () => boolean, ms: number) => {
      for (let waited = 0; waited < ms; waited += 50) {
        if (predicate()) return true;
        await later(50);
      }
      return predicate();
    };

    const cases: Record<string, () => Promise<string>> = {
      'LiveRuntime(Chunk)': async () => {
        const runtime = await import('@/components/providers/LiveFeatureRuntime.bloom');
        if (typeof runtime.LiveFeatureRuntime !== 'function') {
          return 'FAIL: LiveFeatureRuntime missing';
        }
        if (typeof runtime.LiveCreateRoomRuntime !== 'function') {
          return 'FAIL: LiveCreateRoomRuntime missing';
        }
        return 'ok';
      },
      'LiveRuntime(Bind)': async () => {
        if (liveRef.current.runtimeRequested) {
          return 'FAIL: the runtime was already requested before the smoke';
        }
        liveRef.current.requestRuntime();
        if (!(await waitFor(() => liveRef.current.runtimeRequested, 2_000))) {
          return 'FAIL: requestRuntime did not mark the runtime requested';
        }
        if (!(await waitFor(() => bridges.length > 0, 15_000))) {
          return 'FAIL: the runtime never bound a room controller';
        }
        if (bridges.length !== 1) return `FAIL: ${bridges.length} binds`;
        const [bridge] = bridges;
        if (
          typeof bridge.joinLiveRoom !== 'function' ||
          typeof bridge.leaveLiveRoom !== 'function'
        ) {
          return 'FAIL: the bound controller has no join/leave';
        }
        return 'ok';
      },
      'LiveRuntime(Stable)': async () => {
        liveRef.current.requestRuntime();
        await later(1_000);
        if (bridges.length !== 1) return `FAIL: ${bridges.length} binds after asking again`;
        if (unbinds !== 0) return `FAIL: ${unbinds} unbinds while mounted`;
        if (!liveRef.current.runtimeRequested) return 'FAIL: the runtime request was dropped';
        if (liveRef.current.activeRoomId !== null) {
          return `FAIL: room ${liveRef.current.activeRoomId} joined`;
        }
        return 'ok';
      },
    };

    const run = async () => {
      for (const name of NAMES) {
        let outcome: string;
        try {
          outcome = await cases[name]();
        } catch (error) {
          outcome = `FAIL: ${error instanceof Error ? error.message : String(error)}`;
        }
        if (cancelled) return;
        if (outcome !== 'ok') console.error(`smoke:FAIL ${name} ${outcome.slice(5)}`);
        setOutcomes((previous) => ({ ...previous, [name]: outcome }));
      }
    };
    void run();
    return () => {
      cancelled = true;
      liveRoomRuntimeController.bindRuntime = realBind;
    };
  }, []);

  if (hidden) return null;
  const finished = NAMES.filter((name) => outcomes[name] !== undefined).length;
  const passed = NAMES.filter((name) => outcomes[name] === 'ok').length;

  return (
    <View
      testID="mc29r2470-smoke"
      style={[StyleSheet.absoluteFill, { backgroundColor: theme.colors.background }]}
    >
      <ScrollView
        contentContainerStyle={{ paddingTop: insets.top + 12, paddingBottom: insets.bottom + 48 }}
      >
        <Text style={styles.title}>Mention live runtime smoke (mc29r2470)</Text>
        {NAMES.map((name) => {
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
        <Button testID="mc29r2470-show-app" onPress={() => setHidden(true)}>
          mc29r2470 show app
        </Button>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  title: { fontSize: 20, fontWeight: '700', paddingHorizontal: 16, paddingBottom: 8 },
  section: { paddingVertical: 12, borderBottomWidth: StyleSheet.hairlineWidth },
  caption: { fontFamily: 'monospace', fontSize: 13, paddingHorizontal: 16, paddingBottom: 6 },
});
