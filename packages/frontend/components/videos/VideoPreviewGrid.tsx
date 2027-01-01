import type { ReactElement } from 'react';
import { View } from 'react-native';

/** Fixed grid positions for placeholders while their videos are still unknown. */
export function previewSlots(count: number) {
  return Array.from({ length: count }, (_, i) => `placeholder-${i}`);
}

export function VideoPreviewGrid({ cards, columns }: { cards: ReactElement[]; columns: number }) {
  return (
    <View className="gap-1">
      {Array.from({ length: Math.ceil(cards.length / columns) }, (_, rowIndex) => {
        const start = rowIndex * columns;
        const row = cards.slice(start, start + columns);
        return (
          <View key={row[0].key} className="flex-row gap-0.5">
            {row.map((card) => (
              <View key={card.key} className="min-w-0 flex-1">
                {card}
              </View>
            ))}
            {previewSlots(columns - row.length).map((slot) => (
              <View key={slot} className="flex-1" />
            ))}
          </View>
        );
      })}
    </View>
  );
}
