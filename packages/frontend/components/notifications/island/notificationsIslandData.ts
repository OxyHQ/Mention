import type { NotificationListItem } from '@/utils/groupNotifications';
import { feedIslandAvatar } from '@/components/Feed/island/feedIslandData';
import { getDescriptor, type TranslateFn } from '../notificationDescriptors';
import {
  buildActorString,
  postContentText,
  postThumbnailUrl,
  type ResolvedActor,
} from '../NotificationItem';

/**
 * A row of the Notifications island (`Sources/NotificationsIsland/NotificationsData.bloom`'s
 * `NotificationRow`, the same JSON): a time bucket's header, or a notification with every string
 * already in the reader's language, as `NotificationItem` draws it.
 */
export interface NotificationsIslandRow {
  id: string;
  header?: string;
  type?: string;
  name?: string;
  handle?: string;
  verified?: boolean;
  avatar?: string;
  time?: string;
  action?: string;
  preview?: string;
  thumbnail?: string;
  unread?: boolean;
}

export interface NotificationsIslandProps {
  rows: NotificationsIslandRow[];
  topInset: number;
  bottomInset: number;
}

type RelativeTime = (date: Date) => string;

/**
 * The island's rows from the screen's (`sectionedItems`): headers as they are, each notification
 * group as `NotificationItem`'s byline, action phrase, preview and picture. The actors are the
 * group's own (P1); `NotificationItem` also merges each with the cached Oxy user.
 */
export function notificationsIslandRows(
  items: readonly NotificationListItem[],
  t: TranslateFn,
  relativeTime: RelativeTime,
): NotificationsIslandRow[] {
  return items.map((item): NotificationsIslandRow => {
    // The screen's header is upper-cased (`textCase('uppercase')`).
    if (item.kind === 'header') return { id: item.key, header: item.label.toLocaleUpperCase() };
    const descriptor = getDescriptor(item.type);
    const actors: ResolvedActor[] = item.actors.map((a) => ({
      id: a.id,
      displayName: a.name?.trim() || undefined,
      username: a.username,
      handle: a.username?.replace(/^@/, ''),
      avatar: a.avatar,
      verified: false,
      isFederated: false,
      kind: a.kind,
      color: a.color,
    }));
    const primary = actors[0];
    const single = !item.isGroup && item.type !== 'welcome';
    const name =
      item.type === 'welcome'
        ? t('notification.welcome.title')
        : buildActorString(actors.slice(0, Math.max(1, actors.length)), item.totalActors, t);
    const lead = item.leadNotification;
    const preview = descriptor.hasPreview
      ? lead.preview?.trim() || postContentText(lead.post?.content)?.trim() || undefined
      : undefined;
    return {
      id: item.key,
      type: item.type,
      name,
      handle: single && primary?.displayName && primary.handle ? primary.handle : undefined,
      avatar: feedIslandAvatar(primary?.avatar ?? undefined),
      time: relativeTime(new Date(item.createdAt)),
      action: descriptor.actionPhrase(t),
      preview,
      thumbnail: postThumbnailUrl(lead.post?.content),
      unread: item.hasUnread,
    };
  });
}
