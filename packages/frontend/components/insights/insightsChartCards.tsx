import type { GemieChartCards } from '@gemies/sdk/ask/lean';
import { type ComponentProps, useEffect, useState } from 'react';
import { loadInsightsScreens } from './loadInsightsScreens';

/**
 * The chart cards Alia's sheet draws with (`chartCards` of `@gemies/sdk/ask/lean`): Bloom's
 * `LineChartCard` and `BarListCard`, taken from the insights chunk through its one `import()`
 * (`loadInsightsScreens`). Insights draws with the same cards, so they load once, with whichever
 * comes first, and stay out of the startup chunks: a second chunk holding them would make Expo's
 * web export hoist them into `__common` (`insightsScreens.ts`, `bundle-budgets.json`).
 *
 * A card draws nothing until the chunk has arrived (natively, at once), then the real card with
 * the props it was handed.
 */
let loaded: GemieChartCards | null = null;
let loading: Promise<GemieChartCards> | null = null;

function load(): Promise<GemieChartCards> {
  loading ??= loadInsightsScreens().then(
    (module) => {
      loaded = { LineChartCard: module.LineChartCard, BarListCard: module.BarListCard };
      return loaded;
    },
    (error: unknown) => {
      // Offline or a failed deploy: the next card drawn tries again.
      loading = null;
      throw error;
    },
  );
  return loading;
}

function useLoadedCards(): GemieChartCards | null {
  const [cards, setCards] = useState(loaded);
  useEffect(() => {
    if (cards !== null) return;
    let live = true;
    load().then(
      (next) => {
        if (live) setCards(next);
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [cards]);
  return cards;
}

function LazyLineChartCard(props: ComponentProps<GemieChartCards['LineChartCard']>) {
  const cards = useLoadedCards();
  return cards === null ? null : <cards.LineChartCard {...props} />;
}

function LazyBarListCard(props: ComponentProps<GemieChartCards['BarListCard']>) {
  const cards = useLoadedCards();
  return cards === null ? null : <cards.BarListCard {...props} />;
}

export const insightsChartCards: GemieChartCards = {
  LineChartCard: LazyLineChartCard as GemieChartCards['LineChartCard'],
  BarListCard: LazyBarListCard as GemieChartCards['BarListCard'],
};
