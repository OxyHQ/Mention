import type { ReactNode } from 'react';
import { Platform, View } from 'react-native';

const stopPress = {
  onClick: (event: { stopPropagation(): void }) => event.stopPropagation(),
};

/**
 * Wraps the content of a menu that hangs from a pressable row.
 *
 * On web the menu is painted in a portal, outside the row, but React bubbles its
 * clicks along the component tree: without this, choosing an item also pressed the
 * row under it. Deleting a post from a profile opened the deleted post, and "Not
 * interested" opened the trend it hid. Native presses do not bubble.
 */
export function MenuPressBoundary({ children }: { children: ReactNode }) {
  if (Platform.OS !== 'web') return children;
  return (
    <View className="absolute" {...stopPress}>
      {children}
    </View>
  );
}
