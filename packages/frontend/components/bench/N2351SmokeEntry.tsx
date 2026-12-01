/**
 * The #2351 smoke screen (`EXPO_PUBLIC_SMOKE=n2351`, mounted by `app/_layout.tsx`): the
 * notifications list exactly as the notifications tab imports it, `@/components/NotificationsList`,
 * resolved by Metro, with sample rows. It proves on a device which platform fork the build
 * resolved. Signed out, the real tab draws a sign-in prompt and never mounts the list.
 *
 * - `smoke:NotificationsList native` when the bare import is the very view
 *   `NotificationsList.native.bloom` exports; `smoke:FAIL NotificationsList resolved <other>`
 *   when it is not. That is main's bug: the base `NotificationsList.tsx` re-exported the web
 *   list, and Metro reached it before any `.bloom` fork.
 * - 300 sample rows (headers and three row types), each a fixed-height line `n2351 row <i>`,
 *   so a fling recycles rows. `n2351 rows drawn: <n>` counts the distinct rows the list has
 *   asked for so far: it grows as the tester scrolls, and on the native list (FlashList) far
 *   fewer row views exist than rows drawn.
 * - Pull-to-refresh: `n2351 refreshes: <n>` counts the list's `onRefresh` calls. The native list
 *   has a refresh control; the web virtualizer has none, so a pull does nothing there.
 * - Near the end the list asks for more (`onEndReached`); `n2351 end reached: <n>` counts it.
 * - The last line is `smoke:done <passed>/1`. It reads no network.
 *
 * Smoke only; never merged.
 */
import { useCallback, useMemo, useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTheme } from '@oxy.so/bloom/theme';
import { Text } from '@oxy.so/bloom/typography';
import { Embed, toElement } from '@oxy.so/bloom-language/core';
import type { NotificationListItem } from '@/utils/groupNotifications';

// As the notifications tab imports it: Metro picks the platform's fork.
import { NotificationsList } from '@/components/NotificationsList';
// The native fork itself, to compare with what the bare import resolved to.
import { NotificationsList as NativeNotificationsList } from '@/components/NotificationsList.native.bloom';

const ROW_COUNT = 300;
const ROW_TYPES = ['like', 'follow', 'reply'] as const;

/** Sample rows: a section header every 25 rows, the rest in three recycling pools. */
function sampleItems(): NotificationListItem[] {
  const items: NotificationListItem[] = [];
  for (let index = 0; index < ROW_COUNT; index += 1) {
    if (index % 25 === 0) {
      items.push({
        kind: 'header',
        key: `n2351-header-${index}`,
        label: `n2351 section ${index / 25}`,
      });
      continue;
    }
    items.push({
      kind: 'row',
      key: `n2351-row-${index}`,
      type: ROW_TYPES[index % ROW_TYPES.length],
      entityId: `n2351-entity-${index}`,
      entityType: 'post',
      hasUnread: index % 7 === 0,
      createdAt: new Date(Date.UTC(2026, 11, 1, 12, 0, 0) - index * 60_000).toISOString(),
      actors: [],
    } as unknown as NotificationListItem);
  }
  return items;
}

export function N2351SmokeEntry() {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const items = useMemo(sampleItems, []);
  const resolved = NotificationsList === NativeNotificationsList ? 'native' : 'other';

  const drawn = useRef(new Set<string>());
  const [drawnCount, setDrawnCount] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshes, setRefreshes] = useState(0);
  const [endReached, setEndReached] = useState(0);

  const renderRow = useCallback((item: NotificationListItem) => {
    if (!drawn.current.has(item.key)) {
      drawn.current.add(item.key);
      // Counted after the draw, not during it.
      queueMicrotask(() => setDrawnCount(drawn.current.size));
    }
    const label =
      item.kind === 'header'
        ? item.label
        : `n2351 row ${item.key.slice('n2351-row-'.length)} (${item.type})`;
    return Embed(
      <View style={styles.row} testID={`n2351-${item.key}`}>
        <Text style={item.kind === 'header' ? styles.caption : undefined}>{label}</Text>
      </View>,
    );
  }, []);

  const onRefresh = useCallback(() => {
    setRefreshing(true);
    setRefreshes((count) => count + 1);
    setTimeout(() => setRefreshing(false), 600);
  }, []);
  const onEndReached = useCallback(() => setEndReached((count) => count + 1), []);

  return (
    <View
      testID="n2351-smoke"
      style={[
        StyleSheet.absoluteFill,
        { backgroundColor: theme.colors.background, paddingTop: insets.top + 12 },
      ]}
    >
      <Text style={styles.title}>Mention #2351 smoke (n2351)</Text>
      <Text testID="n2351-resolved" style={styles.caption}>
        {resolved === 'native'
          ? 'smoke:NotificationsList native'
          : `smoke:FAIL NotificationsList resolved ${resolved}`}
      </Text>
      <Text testID="n2351-counts">
        {`n2351 rows drawn: ${drawnCount} · refreshes: ${refreshes} · end reached: ${endReached}`}
      </Text>
      <View style={styles.list}>
        {toElement(
          NotificationsList({
            restorationKey: 'n2351-smoke',
            items,
            renderRow,
            header: Embed(<Text>n2351 list header</Text>),
            emptyState: Embed(<Text>n2351 empty</Text>),
            tabKey: 'all',
            refreshing,
            onRefresh,
            onEndReached,
            hasMore: true,
            isFetchingMore: false,
          }),
        )}
      </View>
      <Text testID="smoke-done" style={[styles.caption, { paddingBottom: insets.bottom + 8 }]}>
        {`smoke:done ${resolved === 'native' ? 1 : 0}/1`}
      </Text>
    </View>
  );
}

// The smoke kit's look (`smokeKit`'s `smokeStyles`), without the kit: this screen needs no
// signed-in viewer, so it stays clear of the SDK.
const styles = StyleSheet.create({
  title: { fontSize: 20, fontWeight: '700', paddingHorizontal: 16, paddingBottom: 8 },
  caption: { fontFamily: 'monospace', fontSize: 13, paddingHorizontal: 16, paddingBottom: 6 },
  list: { flex: 1 },
  row: { height: 56, justifyContent: 'center', paddingHorizontal: 16 },
});
