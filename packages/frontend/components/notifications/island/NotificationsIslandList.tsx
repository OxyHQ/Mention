import { useMemo } from 'react';
import { StyleSheet, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { formatRelativeTime, useBloomLocale } from '@oxy.so/bloom/locale';
import type { NotificationListItem } from '@/utils/groupNotifications';
import { benchMark } from '@/lib/bench';
import {
  BloomIsland,
  islands,
  useIslandIntents,
  useIslandTheme,
} from '@/components/Feed/island/islandHost';
import { type NotificationsIslandProps, notificationsIslandRows } from './notificationsIslandData';

/** The Notifications island's one key: the tab keeps one composition. */
export const NOTIFICATIONS_ISLAND_KEY = 'notifications';

export interface NotificationsIslandListProps {
  items: readonly NotificationListItem[];
  /** A row pressed (`open`) or its avatar (`actor`): the screen marks it read and opens it. */
  onRowIntent: (
    item: Extract<NotificationListItem, { kind: 'row' }>,
    kind: 'open' | 'actor',
  ) => void;
  onEndReached?: () => void;
  topInset?: number;
  bottomInset?: number;
}

/** Notifications' rows drawn by the `NotificationsIsland` Compose island (Bloom ADR 0003). */
export function NotificationsIslandList({
  items,
  onRowIntent,
  onEndReached,
  topInset = 0,
  bottomInset = 0,
}: NotificationsIslandListProps) {
  const { t } = useTranslation();
  const locale = useBloomLocale();
  const key = NOTIFICATIONS_ISLAND_KEY;
  const { colorPreset, scheme, colors } = useIslandTheme(key);

  const json = useMemo(() => {
    const props: NotificationsIslandProps = {
      rows: notificationsIslandRows(items, t, (date) =>
        formatRelativeTime(date, locale, { style: 'short' }),
      ),
      topInset,
      bottomInset,
    };
    const text = JSON.stringify(props);
    benchMark('notifications-props');
    islands?.setProps(key, text);
    return text;
  }, [items, t, locale, topInset, bottomInset]);

  useIslandIntents(key, (intent) => {
    if (intent.kind === 'more') {
      onEndReached?.();
      return;
    }
    if (intent.kind !== 'open' && intent.kind !== 'actor') return;
    const item = items.find((i) => i.kind === 'row' && i.key === intent.postId);
    if (item && item.kind === 'row') onRowIntent(item, intent.kind);
  });

  return (
    <View style={styles.island} collapsable={false}>
      <BloomIsland
        island="NotificationsIsland"
        islandKey={key}
        props={islands ? undefined : json}
        themePreset={colorPreset}
        themeScheme={scheme}
        themeColors={colors}
        style={styles.island}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  island: { flex: 1 },
});
