/**
 * Smoke screen for the safety-filters signal (#2454), `EXPO_PUBLIC_SMOKE=bd11s2454`: the `.bloom`
 * `SafetyFilters` store (MentionFeedRules) as the privacy screen's sensitive-content toggle drives
 * it, signed out, on fixture cache entries only (nothing reaches the network). The screen, by
 * itself:
 *
 * - Toggle: seeds the app's query client with a fixture search answer, a notifications list and an
 *   unrelated entry, draws a "mounted feed" subscribed to the signal, then flips the filter twice
 *   the way `privacy.bloom` does (`SafetyFilters.shared.changed()`): each flip invalidates the
 *   search and notifications entries (not the unrelated one), tells the mounted feed once, and
 *   makes a feed cache read before it stale while one read after it is not.
 * - Reset: a new viewer (`reset`) has no stale feed cache.
 *
 * Each case draws `smoke:SafetyFilters(<case>) ok` or `smoke:FAIL SafetyFilters(<case>) <why>`;
 * the last line is `smoke:done <passed>/2`. No outbound links. Smoke only, never merged.
 */
import { useEffect, useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Button } from '@oxy.so/bloom/button';
import { useTheme } from '@oxy.so/bloom/theme';

import { queryClient } from '@/lib/queryClient';
import { viewerQueryKeys } from '@/lib/viewerQueryKeys';
import {
  invalidateSafetyFilters,
  isFeedCacheStaleForSafety,
  resetSafetyInvalidation,
  subscribeToSafetyFilterChanges,
} from '@/stores/safetyInvalidation';

export const SMOKE_VIEW_COUNT = 2;

const SEARCH_KEY = viewerQueryKeys.search(null, 'posts', 'bd11-smoke', false);
const NOTIFICATIONS_KEY = viewerQueryKeys.notifications(null);
const OTHER_KEY = ['bd11-smoke', 'not-gated'] as const;

const later = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const invalidated = (key: readonly unknown[]) =>
  queryClient.getQueryState(key)?.isInvalidated === true;

function seedCaches() {
  queryClient.setQueryData(SEARCH_KEY, { posts: [{ id: 'bd11-smoke-post' }] });
  queryClient.setQueryData(NOTIFICATIONS_KEY, { notifications: [] });
  queryClient.setQueryData(OTHER_KEY, { value: 1 });
}

function dropCaches() {
  for (const key of [SEARCH_KEY, NOTIFICATIONS_KEY, OTHER_KEY]) {
    queryClient.removeQueries({ queryKey: key, exact: true });
  }
}

/** A feed on screen: re-reads when the signal moves. */
function MountedFeed({ onSignal }: { onSignal: () => void }) {
  const [signals, setSignals] = useState(0);
  useEffect(
    () =>
      subscribeToSafetyFilterChanges(() => {
        setSignals((count) => count + 1);
        onSignal();
      }),
    [onSignal],
  );
  return <Text style={styles.state}>{`mounted feed told ${signals} time(s)`}</Text>;
}

type Outcome = 'ok' | `fail ${string}`;

async function runToggle(signals: () => number): Promise<Outcome> {
  for (const flip of [1, 2]) {
    seedCaches();
    const readBefore = Date.now() - 1;
    await later(5);
    // privacy.bloom: `if field == "showSensitiveContent" { SafetyFilters.shared.changed() }`.
    invalidateSafetyFilters();
    await later(20);
    if (!invalidated(SEARCH_KEY)) return `fail flip ${flip}: search was not invalidated`;
    if (!invalidated(NOTIFICATIONS_KEY)) {
      return `fail flip ${flip}: notifications were not invalidated`;
    }
    if (invalidated(OTHER_KEY)) return `fail flip ${flip}: an ungated entry was invalidated`;
    if (signals() !== flip)
      return `fail flip ${flip}: the mounted feed was told ${signals()} times`;
    if (!isFeedCacheStaleForSafety(readBefore)) {
      return `fail flip ${flip}: a feed cache read before it is not stale`;
    }
    if (isFeedCacheStaleForSafety(Date.now() + 1)) {
      return `fail flip ${flip}: a feed cache read after it is stale`;
    }
    dropCaches();
  }
  return 'ok';
}

function runReset(): Outcome {
  const readBefore = Date.now() - 1;
  invalidateSafetyFilters();
  if (!isFeedCacheStaleForSafety(readBefore)) return 'fail no change to reset';
  resetSafetyInvalidation();
  if (isFeedCacheStaleForSafety(readBefore)) return 'fail a new viewer still has a stale feed';
  return 'ok';
}

let signalCount = 0;
const onSignal = () => {
  signalCount += 1;
};

export function Bd11s2454SmokeEntry() {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const [outcomes, setOutcomes] = useState<Readonly<Record<string, Outcome>>>({});
  const [hidden, setHidden] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const fail = (error: unknown): Outcome =>
      `fail ${error instanceof Error ? error.message : String(error)}`;
    const run = async () => {
      resetSafetyInvalidation();
      signalCount = 0;
      await later(50); // the mounted feed subscribes first
      const toggle = await runToggle(() => signalCount).catch(fail);
      if (cancelled) return;
      setOutcomes((previous) => ({ ...previous, 'SafetyFilters(Toggle)': toggle }));
      let reset: Outcome;
      try {
        reset = runReset();
      } catch (error) {
        reset = fail(error);
      }
      if (cancelled) return;
      setOutcomes((previous) => ({ ...previous, 'SafetyFilters(Reset)': reset }));
    };
    void run();
    return () => {
      cancelled = true;
      dropCaches();
      resetSafetyInvalidation();
    };
  }, []);

  if (hidden) return null;
  const names = ['SafetyFilters(Toggle)', 'SafetyFilters(Reset)'];
  const finished = names.filter((name) => outcomes[name] !== undefined).length;
  const passed = names.filter((name) => outcomes[name] === 'ok').length;

  return (
    <View
      testID="bd11s2454-smoke"
      style={[StyleSheet.absoluteFill, { backgroundColor: theme.colors.background }]}
    >
      <ScrollView
        contentContainerStyle={{ paddingTop: insets.top + 12, paddingBottom: insets.bottom + 48 }}
      >
        <Text style={styles.title}>Mention safety-filters store smoke (bd11s2454)</Text>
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
              {name === 'SafetyFilters(Toggle)' ? <MountedFeed onSignal={onSignal} /> : null}
            </View>
          );
        })}
        {finished === SMOKE_VIEW_COUNT ? (
          <Text testID="smoke-done" style={styles.caption}>
            {`smoke:done ${passed}/${SMOKE_VIEW_COUNT}`}
          </Text>
        ) : null}
        <Button testID="bd11s2454-show-app" onPress={() => setHidden(true)}>
          bd11s2454 show app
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
