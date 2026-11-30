/**
 * The notifications bench (`EXPO_PUBLIC_BLOOM_FIXTURE=1`, `lib/benchFixture`): Notifications as the
 * tab draws it, from a seeded file, for one reader that is no account. It is the same
 * `NotificationsList` the tab renders, so the build's `EXPO_PUBLIC_BLOOM_ISLAND_FEED` picks the
 * Compose island or React Native's rows (`NotificationItem`) exactly as it does there, with the
 * same filter tabs over them. Nothing here signs in, reads the network or writes anywhere: the
 * row actions only change this screen's own state.
 */
import { useCallback, useMemo, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTranslation } from 'react-i18next';
import { Text, VStack, toElement } from '@oxy.so/bloom-language';
import { Tabs, TabsTrigger } from '@oxy.so/bloom/tabs';
import { NotificationsList } from '@/components/NotificationsList';
import { NotificationItem } from '@/components/notifications/NotificationItem';
import type { NotificationsIslandScreen } from '@/components/notifications/island/NotificationsIslandList';
import type { NotificationIntent } from '@/types/notificationIntent';
import type { TRawNotification } from '@/types/validation';
import { groupNotifications, type NotificationListItem } from '@/utils/groupNotifications';
import { benchMark } from '@/lib/bench';
import fixture from './notifications.fixture.json';

type Row = Extract<NotificationListItem, { kind: 'row' }>;
type Seeded = Omit<TRawNotification, 'createdAt'> & { ageMinutes: number };

const TAB_TYPES: Record<string, readonly string[] | undefined> = {
  mentions: ['mention', 'private_mention', 'reply', 'quote'],
  follows: ['follow'],
  likes: ['like', 'boost'],
  posts: ['post'],
  pokes: ['poke'],
};
const TAB_IDS = ['all', 'mentions', 'follows', 'likes', 'posts', 'pokes'] as const;

/** The seeded notifications, dated from launch (`ageMinutes` before it). */
function seeded(now: number): TRawNotification[] {
  return (fixture.notifications as unknown as Seeded[]).map(
    ({ ageMinutes, ...n }) =>
      ({ ...n, createdAt: new Date(now - ageMinutes * 60_000).toISOString() }) as TRawNotification,
  );
}

const INTENT: NotificationIntent = { viewerId: 'bench-viewer', epoch: 1 };
const captureIntent = () => INTENT;
const isCurrentIntent = () => true;
/** No surface opens over the bench; a menu or sheet's work is this screen's own. */
const ownNotificationSurface: NotificationsIslandScreen['ownNotificationSurface'] = async (
  _intent,
  present,
) => present(new AbortController().signal, () => {});

export function NotificationsBench() {
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const [all, setAll] = useState(() => seeded(Date.now()));
  const [activeTab, setActiveTab] = useState<string>('all');
  const [refreshing, setRefreshing] = useState(false);

  const markRead = useCallback((ids: string[]) => {
    const set = new Set(ids);
    setAll((list) => list.map((n) => (set.has(n._id) ? { ...n, read: true } : n)));
  }, []);
  const remove = useCallback((ids: string[]) => {
    const set = new Set(ids);
    setAll((list) => list.filter((n) => !set.has(n._id)));
  }, []);
  const refresh = useCallback(() => {
    setRefreshing(true);
    setTimeout(() => setRefreshing(false), 300);
  }, []);

  const items = useMemo<NotificationListItem[]>(() => {
    const types = TAB_TYPES[activeTab];
    const shown = types ? all.filter((n) => types.includes(n.type)) : all;
    const startOfToday = new Date(new Date().setHours(0, 0, 0, 0)).getTime();
    const out: NotificationListItem[] = [];
    let bucket: string | null = null;
    for (const row of groupNotifications(shown)) {
      const next = new Date(row.createdAt).getTime() >= startOfToday ? 'today' : 'this_week';
      if (next !== bucket) {
        bucket = next;
        out.push({
          kind: 'header',
          key: `section:${next}`,
          label: t(`notification.section.${next}`, {
            defaultValue: next === 'today' ? 'Today' : 'This week',
          }),
        });
      }
      out.push({ kind: 'row', ...row });
    }
    benchMark('fixture-items');
    return out;
  }, [all, activeTab, t]);

  const tabs = useMemo(
    () =>
      TAB_IDS.map((id) => {
        const types = TAB_TYPES[id];
        const count = all.filter((n) => !n.read && (!types || types.includes(n.type))).length;
        return {
          id,
          label: t(`notifications.tabs.${id}`, {
            defaultValue: id[0]?.toUpperCase() + id.slice(1),
          }),
          count,
        };
      }),
    [all, t],
  );

  const renderRow = useCallback(
    (item: NotificationListItem) =>
      item.kind === 'header' ? (
        // The screen's section header (`renderNotification`).
        toElement(
          VStack(
            Text(item.label)
              .foreground('muted')
              .font('sm')
              .weight('semibold')
              .textCase('uppercase')
              .leading('24px'),
          )
            .padding('horizontal', 'md')
            .padding('bottom', 'xs')
            .padding('top', 'md'),
        )
      ) : (
        <NotificationItem
          item={item}
          onMarkAsRead={markRead}
          onDelete={remove}
          captureIntent={captureIntent}
          isCurrentIntent={isCurrentIntent}
          ownNotificationSurface={ownNotificationSurface}
        />
      ),
    [markRead, remove],
  );

  const island = useMemo<NotificationsIslandScreen>(
    () => ({
      tabs,
      activeTab,
      onTab: setActiveTab,
      onPokes: () => {},
      empty: { title: 'Nothing here yet', subtitle: '', sticker: 'notificationsAll' },
      onRowIntent: (row: Row) => markRead(row.notificationIds),
      onMarkAsRead: markRead,
      onDelete: remove,
      captureIntent,
      isCurrentIntent,
      ownNotificationSurface,
    }),
    [tabs, activeTab, markRead, remove],
  );

  const header = (
    <Tabs value={activeTab} onValueChange={setActiveTab} variant="underline">
      {tabs.map((tab) => (
        <TabsTrigger key={tab.id} value={tab.id} label={tab.label} count={tab.count} />
      ))}
    </Tabs>
  );

  return (
    <View style={[styles.screen, { paddingTop: insets.top }]}>
      <NotificationsList
        restorationKey={`bench-${activeTab}`}
        items={items}
        renderRow={renderRow}
        header={header}
        emptyState={<View />}
        tabKey={activeTab}
        refreshing={refreshing}
        onRefresh={refresh}
        island={island}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
});
