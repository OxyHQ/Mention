import { NotificationSkeleton } from '@/components/notifications/NotificationSkeleton';
import type React from 'react';
import { useCallback } from 'react';
import { VirtualList } from '@oxy.so/bloom/list';
import type { NotificationListItem } from '@/utils/groupNotifications';
import { Embed, VStack, toElement } from '@oxy.so/bloom-language';
import {
  NotificationsIslandList,
  type NotificationsIslandScreen,
} from '@/components/notifications/island/NotificationsIslandList';

/** The rows as the `NotificationsIsland` Compose island (Bloom ADR 0003), behind the feed's flag. */
const ISLAND_NOTIFICATIONS = process.env.EXPO_PUBLIC_BLOOM_ISLAND_FEED === '1';

export interface NotificationsListProps {
  /** Web layout identity; native keeps its existing list lifecycle. */
  restorationKey: string;
  items: NotificationListItem[];
  renderRow: (item: NotificationListItem) => React.ReactElement;
  header: React.ReactElement | null;
  emptyState: React.ReactElement;
  /** Re-keys the list when the active tab changes (mirrors the previous `key`). */
  tabKey: string;
  refreshing: boolean;
  onRefresh: () => void;
  /** Fired when the list nears its end and another page can be loaded. */
  onEndReached?: () => void;
  /** Gates the load-more trigger — no next page ⇒ no trigger. */
  hasMore?: boolean;
  /** True while the next page is in flight (renders a footer skeleton). */
  isFetchingMore?: boolean;
  /**
   * What the Notifications island needs from the screen (its tabs, empty state and row actions).
   * With it, and the island flag, the island draws the whole list: the header, the rows, the
   * empty state and pull to refresh.
   */
  island?: NotificationsIslandScreen;
}

const EMPTY_CONTENT = { flexGrow: 1 } as const;
const LIST_STYLE = { flex: 1 } as const;

/**
 * NATIVE notifications list: a `VirtualList`, the notifications Screen's
 * scroller.
 */
export function NotificationsList({
  items,
  renderRow,
  header,
  emptyState,
  tabKey,
  refreshing,
  onRefresh,
  onEndReached,
  hasMore,
  isFetchingMore,
  island,
}: NotificationsListProps) {
  const renderItem = useCallback(
    ({ item }: { item: NotificationListItem }) => renderRow(item),
    [renderRow],
  );
  const getItemKey = useCallback((item: NotificationListItem) => item.key, []);
  // Distinct recycling pool per row shape: section headers recycle among
  // themselves; notification rows recycle by their notification type.
  const getItemType = useCallback(
    (item: NotificationListItem) => (item.kind === 'header' ? 'header' : item.type),
    [],
  );

  const handleEndReached = useCallback(() => {
    if (hasMore && onEndReached) {
      onEndReached();
    }
  }, [hasMore, onEndReached]);

  // The island draws the whole list (Bloom ADR 0003): the filter tabs and the Pokes header in its
  // header slot, the rows, the empty state and pull to refresh.
  if (ISLAND_NOTIFICATIONS && island) {
    return (
      <NotificationsIslandList
        items={items}
        screen={island}
        refreshing={refreshing}
        onRefresh={onRefresh}
        onEndReached={handleEndReached}
      />
    );
  }

  const listFooter = isFetchingMore
    ? toElement(VStack(Embed(<NotificationSkeleton count={2} />)).padding('vertical', 'lg'))
    : null;

  return toElement(
    VStack(
      Embed(
        <VirtualList
          screen={{}}
          data={items}
          keyExtractor={getItemKey}
          renderItem={renderItem}
          getItemType={getItemType}
          ListHeaderComponent={header}
          ListEmptyComponent={emptyState}
          ListFooterComponent={listFooter}
          onEndReached={handleEndReached}
          onEndReachedThreshold={0.5}
          refreshing={refreshing}
          onRefresh={onRefresh}
          scrollbar="never"
          // No fill of its own. The list used to paint `colors.background`,
          // which is darker than the panel fill every other tab shows
          // through (Bloom's `StackScene` / `useSurfaceFill`), so the Notifications
          // body read as a different surface from its own header.
          //
          // Empty, the content grows to the viewport: the empty state is
          // the whole page, and a pull that starts anywhere on it reaches
          // the refresh control instead of landing below a short content box.
          contentContainerStyle={items.length === 0 ? EMPTY_CONTENT : undefined}
          style={LIST_STYLE}
          drawDistance={400}
          key={`notifications-${tabKey}`}
        />,
      ),
    )
      .frame({ minHeight: 'none' })
      .grow(),
  );
}
