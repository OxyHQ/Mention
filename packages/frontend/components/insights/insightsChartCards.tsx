import type { GemieChartCards } from '@gemies/sdk/ask/lean';
import { type ComponentProps, useEffect, useState } from 'react';
import { loadInsightsScreens } from './loadInsightsScreens';

// A slow chart should not suspend the surrounding chat. Resolve once for all
// visible cards and reuse the components when later messages arrive.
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
