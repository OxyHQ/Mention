/** What consulting the stored evidence changed, or in `shadow` would change. */

import { metrics } from '../../../utils/metrics';
import type { QualityConsumer } from './evidence';

export interface SignalEffect {
  /** `reject`: held back. `keep`: cleared. `weigh`: ranked lower. */
  effect: 'reject' | 'keep' | 'weigh';
  source: 'jury' | 'vision' | 'stored_rules' | 'account' | 'viewer';
}

export function recordSignalEffects(
  consumer: QualityConsumer,
  mode: string,
  effects: readonly SignalEffect[],
): void {
  const counts = new Map<string, { effect: SignalEffect; count: number }>();
  for (const effect of effects) {
    const key = `${effect.effect}:${effect.source}`;
    const held = counts.get(key);
    if (held) held.count += 1;
    else counts.set(key, { effect, count: 1 });
  }
  for (const { effect, count } of counts.values()) {
    metrics.incrementCounter('quality_signals_effect_total', count, {
      consumer,
      mode,
      effect: effect.effect,
      source: effect.source,
    });
  }
}
