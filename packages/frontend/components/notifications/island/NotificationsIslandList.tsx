import { memo, useCallback, useEffect, useMemo, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { formatRelativeTime, useBloomLocale } from '@oxy.so/bloom/locale';
import { useTheme } from '@oxy.so/bloom/theme';
import { useEntities } from '@oxy.so/bloom-data';
import { User as UserRecord } from '@oxy.so/services/ui/client';
import { useSticker } from '@oxy.so/stickers/react';
import type { User } from '@oxy.so/core';
import type { PostUser } from '@mention/shared-types';
import { SYSTEM_NOTIFICATION_ACTOR_ID } from '@mention/shared-types/notification';
import type { NotificationListItem } from '@/utils/groupNotifications';
import { benchLog, benchMark } from '@/lib/bench';
import { useRouter } from '@/lib/navigation/router';
import { EMPTY_STATE_STICKERS, type EmptyStateStickerName } from '@/lib/stickers';
import { profileHrefForUser } from '@/components/Profile/profileRoute';
import type { OwnNotificationSurface } from '@/hooks/useOwnedNotificationSurfaces';
import { useKnownIdentitySet } from '@/stores/identityUpdates';
import { readerKeys, setReaderFlag, useReaderStateStore } from '@/stores/readerStateStore';
import type { NotificationIntent } from '@/types/notificationIntent';
import {
  BloomIsland,
  islands,
  useIslandIntents,
  useIslandTheme,
} from '@/components/Feed/island/islandHost';
import {
  NOTIFICATIONS_ISLAND_KEY,
  rememberNotificationsIslandProps,
} from './prepareNotificationsIsland';
import { correctedIdentity, mergeActor, type ResolvedActor } from '../NotificationItem';
import {
  type NotificationIdsAction,
  showNotificationMenu,
  useCollabInvite,
} from '../notificationRowActions';
import {
  type CollabRowState,
  type NotificationsIslandProps,
  type NotificationsIslandTab,
  notificationsIslandLabels,
  notificationsIslandRows,
} from './notificationsIslandData';

export { NOTIFICATIONS_ISLAND_KEY };

type Row = Extract<NotificationListItem, { kind: 'row' }>;

/**
 * What the island needs from the screen: its filter tabs, the Pokes tab's header, the empty state
 * of the chosen tab, and the row actions `NotificationItem` is handed.
 */
export interface NotificationsIslandScreen {
  /** The filter tabs and their unread counts; none when the reader cannot use the private API. */
  tabs: NotificationsIslandTab[];
  activeTab: string;
  onTab: (id: string) => void;
  /** The Pokes tab's header row. */
  onPokes: () => void;
  empty: { title: string; subtitle: string; sticker: EmptyStateStickerName };
  /** A row pressed (`open`) or its avatar (`actor`): mark it read and open it, or the actor. */
  onRowIntent: (item: Row, kind: 'open' | 'actor') => void;
  onMarkAsRead: NotificationIdsAction;
  onDelete: NotificationIdsAction;
  captureIntent: () => NotificationIntent | null;
  isCurrentIntent: (intent: NotificationIntent) => boolean;
  ownNotificationSurface: OwnNotificationSurface;
}

export interface NotificationsIslandListProps {
  items: readonly NotificationListItem[];
  screen: NotificationsIslandScreen;
  refreshing?: boolean;
  onRefresh?: () => void;
  onEndReached?: () => void;
  topInset?: number;
  bottomInset?: number;
}

/** A row's actor ids that name an Oxy account (not the system's synthetic actor). */
function accountIds(row: Row): string[] {
  return row.actors
    .map((a) => a.id)
    .filter((id): id is string => Boolean(id) && id !== SYSTEM_NOTIFICATION_ACTOR_ID);
}

/** The inviter as the canonical `PostUser`, or absent when the actor carried no id. */
function inviterOf(actor: ResolvedActor | undefined, name: string): PostUser | undefined {
  if (!actor?.id) return undefined;
  return {
    id: actor.id,
    username: actor.username,
    name: { displayName: actor.displayName ?? name },
    avatar: actor.avatar ?? null,
  };
}

interface InviteHandlers {
  accept: () => void;
  decline: () => void;
}

/**
 * One collaboration invite's state and answers (`useCollabInvite`) for a row the island draws:
 * it draws nothing, reports the state to the list, and holds the answers the island's intents run.
 */
const CollabInviteBridge = memo(function CollabInviteBridge({
  row,
  inviter,
  screen,
  onState,
  handlers,
}: {
  row: Row;
  inviter: PostUser | undefined;
  screen: NotificationsIslandScreen;
  onState: (key: string, state: CollabRowState | undefined) => void;
  handlers: Map<string, InviteHandlers>;
}) {
  const { t } = useTranslation();
  const invite = useCollabInvite({
    postId: String(row.leadNotification.entityId ?? ''),
    enabled: true,
    notificationIds: row.notificationIds,
    inviter,
    t,
    onMarkAsRead: screen.onMarkAsRead,
    captureIntent: screen.captureIntent,
    isCurrentIntent: screen.isCurrentIntent,
    ownNotificationSurface: screen.ownNotificationSurface,
  });
  const state = invite.pending
    ? 'pending'
    : invite.accepted
      ? 'accepted'
      : invite.declined
        ? 'declined'
        : undefined;
  const content = invite.post?.content;
  useEffect(() => {
    onState(row.key, { state, busy: invite.busy, content });
  }, [onState, row.key, state, invite.busy, content]);
  useEffect(() => () => onState(row.key, undefined), [onState, row.key]);
  useEffect(() => {
    handlers.set(row.key, { accept: invite.openAcceptSheet, decline: invite.decline });
    return () => {
      handlers.delete(row.key);
    };
  }, [handlers, row.key, invite.openAcceptSheet, invite.decline]);
  return null;
});

/**
 * Notifications drawn by the `NotificationsIsland` Compose island (Bloom ADR 0003): the filter
 * tabs and the Pokes header in its header slot, the rows, the empty state and pull to refresh.
 * What the reader does comes back as intents and runs `NotificationItem`'s own actions.
 */
export function NotificationsIslandList({
  items,
  screen,
  refreshing = false,
  onRefresh,
  onEndReached,
  topInset = 0,
  bottomInset = 0,
}: NotificationsIslandListProps) {
  const { t } = useTranslation();
  const locale = useBloomLocale();
  const theme = useTheme();
  const router = useRouter();
  const key = NOTIFICATIONS_ISLAND_KEY;
  const { colorPreset, scheme, colors } = useIslandTheme(key);

  const rows = useMemo(() => items.filter((i): i is Row => i.kind === 'row'), [items]);

  // Each actor merged with its cached Oxy user, as `NotificationItem` does: subscribed, so a
  // user the screen prewarms (`prewarmUsersByIds`) or an edited profile redraws its rows.
  const ids = useMemo(() => [...new Set(rows.flatMap(accountIds))], [rows]);
  const users = useEntities(UserRecord, ids) as readonly (User | undefined)[];
  const knownIdentities = useKnownIdentitySet(ids);
  const resolved = useMemo(() => {
    const byId = new Map<string, User>();
    ids.forEach((id, i) => {
      const user = users[i];
      if (user) byId.set(id, user);
    });
    const out = new Map<string, ResolvedActor[]>();
    for (const row of rows) {
      out.set(
        row.key,
        row.actors.map((actor) =>
          mergeActor(
            actor,
            actor.id && actor.id !== SYSTEM_NOTIFICATION_ACTOR_ID
              ? correctedIdentity(byId.get(actor.id), knownIdentities.get(actor.id))
              : undefined,
          ),
        ),
      );
    }
    return out;
  }, [rows, ids, users, knownIdentities]);

  // The groups the reader opened, held by the group (`readerStateStore`), as the row's are.
  const flags = useReaderStateStore((s) => s.flags);

  // The collaboration invites' states, reported by their bridges.
  const [collab, setCollab] = useState<ReadonlyMap<string, CollabRowState>>(() => new Map());
  const onCollabState = useCallback((rowKey: string, state: CollabRowState | undefined) => {
    setCollab((current) => {
      const before = current.get(rowKey);
      if (
        before?.state === state?.state &&
        before?.busy === state?.busy &&
        before?.content === state?.content
      )
        return current;
      const next = new Map(current);
      if (state) next.set(rowKey, state);
      else next.delete(rowKey);
      return next;
    });
  }, []);
  // The invites' answers, by row: one Map for the list's life, written by the bridges.
  const [inviteHandlers] = useState(() => new Map<string, InviteHandlers>());
  const invites = useMemo(() => rows.filter((r) => r.type === 'collab_invite'), [rows]);

  const { data: sticker } = useSticker(EMPTY_STATE_STICKERS[screen.empty.sticker]);

  const json = useMemo(() => {
    const props: NotificationsIslandProps = {
      tabs: screen.tabs,
      activeTab: screen.activeTab,
      rows: notificationsIslandRows(items, {
        t,
        relativeTime: (date) => formatRelativeTime(date, locale, { style: 'short' }),
        resolveActors: (row) => resolved.get(row.key) ?? [],
        isExpanded: (rowKey) => flags.has(readerKeys.notificationGroup(rowKey)),
        collab,
      }),
      labels: notificationsIslandLabels(t),
      empty: {
        title: screen.empty.title,
        subtitle: screen.empty.subtitle,
        sticker: sticker?.fallback.url,
      },
      refreshing,
      topInset,
      bottomInset,
    };
    const text = JSON.stringify(props);
    benchMark('notifications-props');
    islands?.setProps(key, text);
    // The tab bar's press-in hands these back before the next visit (`prepareNotificationsIsland`).
    if (islands) rememberNotificationsIslandProps(text);
    return text;
  }, [
    items,
    screen.tabs,
    screen.activeTab,
    screen.empty,
    sticker,
    resolved,
    flags,
    collab,
    refreshing,
    t,
    locale,
    topInset,
    bottomInset,
  ]);

  useIslandIntents(key, (intent) => {
    switch (intent.kind) {
      case 'more':
        onEndReached?.();
        return;
      case 'refresh':
        benchLog('notifications-refresh');
        onRefresh?.();
        return;
      case 'tab':
        screen.onTab(intent.href);
        return;
      case 'pokes':
        screen.onPokes();
        return;
    }
    const row = rows.find((r) => r.key === intent.postId);
    if (!row) return;
    switch (intent.kind) {
      case 'open':
      case 'actor':
        screen.onRowIntent(row, intent.kind);
        return;
      case 'menu':
        showNotificationMenu({
          notificationIds: row.notificationIds,
          hasUnread: row.hasUnread,
          t,
          errorColor: theme.colors.error,
          onMarkAsRead: screen.onMarkAsRead,
          onDelete: screen.onDelete,
          captureIntent: screen.captureIntent,
          ownNotificationSurface: screen.ownNotificationSurface,
        });
        return;
      case 'toggle': {
        const flag = readerKeys.notificationGroup(row.key);
        setReaderFlag(flag, !useReaderStateStore.getState().flags.has(flag));
        return;
      }
      case 'actorAt': {
        const actor = resolved.get(row.key)?.[intent.index];
        const opened = screen.captureIntent();
        if (!actor || !opened || !screen.isCurrentIntent(opened)) return;
        const href = profileHrefForUser(actor);
        if (href) router.push(href);
        return;
      }
      case 'accept':
        inviteHandlers.get(row.key)?.accept();
        return;
      case 'decline':
        inviteHandlers.get(row.key)?.decline();
        return;
    }
  });

  return (
    <View style={styles.island} collapsable={false}>
      {invites.map((row) => (
        <CollabInviteBridge
          key={row.key}
          row={row}
          inviter={inviterOf(resolved.get(row.key)?.[0], row.actors[0]?.name ?? '')}
          screen={screen}
          onState={onCollabState}
          handlers={inviteHandlers}
        />
      ))}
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
