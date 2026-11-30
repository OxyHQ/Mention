import type { NotificationListItem } from '@/utils/groupNotifications';
import { isPostWarned, type WarnablePost } from '@/utils/postWarning';
import { feedIslandAvatar } from '@/components/Feed/island/feedIslandData';
import { getDescriptor } from '../notificationDescriptors';

/** A translation function, as `i18next`'s `t` is called here. */
type TranslateFn = (key: string, options?: Record<string, unknown>) => string;
import {
  actorLabel,
  buildActorString,
  postContentText,
  postThumbnailUrl,
  type ResolvedActor,
} from '../NotificationItem';

/**
 * The Notifications island's JSON (`Sources/NotificationsIsland/NotificationsData.bloom`, the
 * same shapes): the filter tabs, the rows (a time bucket's header, or a notification with every
 * string already in the reader's language, as `NotificationItem` draws it), the screen's labels
 * and the empty state.
 */
export interface NotificationsIslandTab {
  id: string;
  label: string;
  count: number;
}

export interface NotificationsIslandActor {
  name: string;
  avatar?: string;
}

export type CollabState = 'pending' | 'accepted' | 'declined';

export interface NotificationsIslandRow {
  id: string;
  header?: string;
  type?: string;
  name?: string;
  handle?: string;
  verified?: boolean;
  avatar?: string;
  time?: string;
  channel?: string;
  action?: string;
  preview?: string;
  thumbnail?: string;
  unread?: boolean;
  strip?: NotificationsIslandActor[];
  extra?: number;
  expandable?: boolean;
  expanded?: boolean;
  actors?: NotificationsIslandActor[];
  collab?: CollabState;
  busy?: boolean;
}

export interface NotificationsIslandLabels {
  showAll: string;
  showLess: string;
  accept: string;
  decline: string;
  accepted: string;
  declined: string;
  pokesTitle: string;
  pokesSubtitle: string;
}

export interface NotificationsIslandEmpty {
  title: string;
  subtitle: string;
  sticker?: string;
}

export interface NotificationsIslandProps {
  tabs: NotificationsIslandTab[];
  activeTab: string;
  rows: NotificationsIslandRow[];
  labels: NotificationsIslandLabels;
  empty: NotificationsIslandEmpty;
  refreshing: boolean;
  topInset: number;
  bottomInset: number;
}

type Row = Extract<NotificationListItem, { kind: 'row' }>;

/** A collaboration invite as its host knows it (`useCollabInvite`): its state and post. */
export interface CollabRowState {
  state?: CollabState;
  busy: boolean;
  /** The invited post's content: an invite's preview and picture come from it. */
  content?: unknown;
}

export interface NotificationsIslandRowContext {
  t: TranslateFn;
  relativeTime: (date: Date) => string;
  /** Each actor merged with its cached Oxy user (`mergeActor`), as `NotificationItem` does. */
  resolveActors: (row: Row) => ResolvedActor[];
  /** Whether the reader opened this group's actors (`readerKeys.notificationGroup`). */
  isExpanded: (key: string) => boolean;
  collab: ReadonlyMap<string, CollabRowState>;
}

/** Actors shown in the collapsed strip before "+N" (`COLLAPSED_STRIP_LIMIT`). */
const STRIP_LIMIT = 3;

/** The island's labels (`NotificationItem`'s and the Pokes tab's header). */
export function notificationsIslandLabels(t: TranslateFn): NotificationsIslandLabels {
  return {
    showAll: t('notification.group.showAll', { defaultValue: 'Show all' }),
    showLess: t('notification.group.showLess', { defaultValue: 'Show less' }),
    accept: t('collab.accept', { defaultValue: 'Accept' }),
    decline: t('collab.decline', { defaultValue: 'Decline' }),
    accepted: t('collab.youAccepted', { defaultValue: 'You accepted' }),
    declined: t('collab.youDeclined', { defaultValue: 'You declined' }),
    pokesTitle: t('pokes.seeAllPokes', { defaultValue: 'Poke back & discover people' }),
    pokesSubtitle: t('pokes.seeAllPokesSubtitle', {
      defaultValue: 'Suggested follows, poke history & more',
    }),
  };
}

/** "For Mention News": the channel whose inbox a row arrived in (`NotificationItem`'s). */
function channelText(row: Row, t: TranslateFn): string | undefined {
  const recipient = row.leadNotification.recipientId_populated;
  if (!recipient) return undefined;
  const label =
    recipient.name?.displayName?.trim() ||
    (recipient.username ? `@${recipient.username}` : undefined);
  return label
    ? t('notification.forChannel', { defaultValue: 'For {{channel}}', channel: label })
    : undefined;
}

function islandActor(actor: ResolvedActor, someone: string): NotificationsIslandActor {
  return { name: actorLabel(actor, someone), avatar: feedIslandAvatar(actor.avatar ?? undefined) };
}

/** The island's rows from the screen's (`sectionedItems`), as `NotificationItem` draws each. */
export function notificationsIslandRows(
  items: readonly NotificationListItem[],
  { t, relativeTime, resolveActors, isExpanded, collab }: NotificationsIslandRowContext,
): NotificationsIslandRow[] {
  const someone = t('notification.someone', { defaultValue: 'Someone' });
  return items.map((item): NotificationsIslandRow => {
    // The screen's header is upper-cased (`textCase('uppercase')`).
    if (item.kind === 'header') return { id: item.key, header: item.label.toLocaleUpperCase() };
    const descriptor = getDescriptor(item.type);
    const actors = resolveActors(item);
    const primary = actors[0] ?? { isFederated: false };
    const isWelcome = item.type === 'welcome';
    const single = !item.isGroup && !isWelcome;
    const name = isWelcome
      ? t('notification.welcome.title')
      : item.isGroup
        ? buildActorString(actors, item.totalActors)
        : actorLabel(primary, someone);
    const invite = item.type === 'collab_invite' ? collab.get(item.key) : undefined;
    const lead = item.leadNotification;
    const source = item.type === 'collab_invite' ? invite?.content : lead.post?.content;
    const preview = descriptor.hasPreview
      ? lead.preview?.trim() || postContentText(source)?.trim() || undefined
      : undefined;
    const expanded = isExpanded(item.key);
    const strip =
      item.isGroup && actors.length > 1
        ? actors.slice(0, STRIP_LIMIT).map((a) => islandActor(a, someone))
        : undefined;
    return {
      id: item.key,
      type: item.type,
      name,
      handle: single && primary.displayName && primary.handle ? primary.handle : undefined,
      // Main draws Oxy's trust badge (levels 1–4, #2217); the island's mark stands for any level
      // until the islands draw the badge's levels.
      verified: single && (primary.trustLevel ?? 0) > 0,
      avatar: feedIslandAvatar(primary.avatar ?? undefined),
      time: relativeTime(new Date(item.createdAt)),
      channel: channelText(item, t),
      action: descriptor.actionPhrase(),
      preview,
      // A warned post gets no chip: the row has no way to cover it (NotificationItem, #2250).
      thumbnail: isPostWarned(
        (item.type === 'collab_invite' ? invite : lead.post) as WarnablePost | undefined,
      )
        ? undefined
        : postThumbnailUrl(source),
      unread: item.hasUnread,
      strip,
      extra: strip ? Math.max(0, item.totalActors - strip.length) : 0,
      expandable: item.isGroup && item.expandable,
      expanded,
      actors:
        item.isGroup && item.expandable && expanded
          ? actors.map((a) => islandActor(a, someone))
          : undefined,
      collab: invite?.state,
      busy: invite?.busy ?? false,
    };
  });
}
