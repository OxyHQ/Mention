/**
 * The feed bench's JS heap probe (`EXPO_PUBLIC_BLOOM_FIXTURE=feed` only), for the memory diff of the
 * hot-path bench: when the app goes to the background, it logs Hermes' heap stats as they stand
 * (`BLOOM_BENCH js-heap before-gc …`), forces a full collection with Hermes' `gc()`, and logs them
 * again (`BLOOM_BENCH js-heap after-gc …`), so live objects can be told from uncollected garbage.
 * Nothing runs while the app is in the foreground, so the frames it measures are unaffected.
 *
 * `react-native` is required on the next tick, not at import, so requiring this module from
 * `benchBoot` changes no other module's order.
 */
type HermesStats = Record<string, number>;

function stats(): HermesStats | undefined {
  const hermes = (globalThis as { HermesInternal?: { getInstrumentedStats?: () => HermesStats } })
    .HermesInternal;
  return hermes?.getInstrumentedStats?.();
}

function log(phase: string): void {
  const s = stats();
  if (!s) {
    console.log(`BLOOM_BENCH js-heap ${phase} unavailable`);
    return;
  }
  const kb = (key: string) => Math.round((s[key] ?? 0) / 1024);
  console.log(
    `BLOOM_BENCH js-heap ${phase} allocatedKB=${kb('js_allocatedBytes')} heapKB=${kb('js_heapSize')} ` +
      `externalKB=${kb('js_externalBytes')} mallocKB=${kb('js_mallocSizeEstimate')} ` +
      `totalAllocatedKB=${kb('js_totalAllocatedBytes')} numGCs=${s.js_numGCs ?? 0}`,
  );
}

export function installFeedBenchHeap(): void {
  setTimeout(() => {
    const { AppState } = require('react-native') as typeof import('react-native');
    AppState.addEventListener('change', (state) => {
      if (state !== 'background') return;
      log('before-gc');
      const gc = (globalThis as { gc?: () => void }).gc;
      if (typeof gc === 'function') gc();
      log(typeof gc === 'function' ? 'after-gc' : 'no-gc');
    });
  }, 0);
}
