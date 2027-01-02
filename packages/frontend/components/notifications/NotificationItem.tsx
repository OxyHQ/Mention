import { trustScoreOf } from '@/utils/trustScore';
import React, { useCallback, useMemo, useState } from 'react';
import { View, Pressable, Text, StyleSheet } from 'react-native';
import { Image } from 'expo-image';
import { useRouter } from '@/lib/navigation/router';
import { useTranslation } from 'react-i18next';
import { AccountAvatar } from '@/components/ui/AccountAvatar';
import { MEDIA_VARIANT_AVATAR } from '@mention/shared-types/post';
import { Button } from '@oxy.so/bloom/button';
import { OxyCheckboxCircleFill } from '@oxy.so/bloom/icons/OxyCheckboxCircleFill';
import { RiCloseCircleLine } from '@oxy.so/bloom/icons/RiCloseCircleLine';
import { useSurfaceFill, tokens } from '@oxy.so/bloom/styles';
import { SubtleHover } from '@oxy.so/bloom/subtle-hover';
import { useTheme } from '@oxy.so/bloom/theme';
import { toast } from '@oxy.so/bloom/toast';
import { type Store, useStore, withStore } from '@oxy.so/bloom-data';
import { User as UserRecord, type UserRecord as HeldUser } from '@oxy.so/services/ui/client';
import { getNormalizedUserHandle } from '@oxy.so/core';
import { profileHrefForUser } from '@/components/Profile/profileRoute';
import { isRecord } from '@/utils/isRecord';
import { notificationSubjectHref } from '@/utils/notificationRoute';
import type { User } from '@oxy.so/core';
import type { PostUser } from '@mention/shared-types';

import UserName from '../UserName';
import { LinkifiedText } from '../common/LinkifiedText';
import { ProfileHoverCard } from '../ProfileHoverCard';
import { AccountBadge } from '@/components/AccountBadge';
import CollabAcceptSheet from '@/components/Compose/CollabAcceptSheet';
import { RiCheckDoubleLine } from '@oxy.so/bloom/icons/RiCheckDoubleLine';
import { RiDeleteBinLine } from '@oxy.so/bloom/icons/RiDeleteBinLine';
import { getDescriptor, type TranslateFn } from './notificationDescriptors';
import { useUserById } from '@/hooks/useCachedUser';
import { SYSTEM_NOTIFICATION_ACTOR_ID } from '@mention/shared-types/notification';
import { useKnownIdentitySet, type IdentityUpdate } from '@/stores/identityUpdates';
import type { GroupedNotification } from '@/utils/groupNotifications';
import type { NotificationIntent } from '@/types/notificationIntent';
import { normalizeApiError } from '@/utils/apiError';
import { POST_ITEM_SPACING } from '@/styles/shared';
import { formatRelativeTime, useBloomLocale } from '@oxy.so/bloom/locale';
import { presentCancelableSheet } from '@/utils/sheet';
import { showCancelableActionMenu } from '@/components/common/ActionMenu';
import { OwnedSurfaceContent } from '@/components/common/OwnedSurfaceContent';
import type { OwnNotificationSurface } from '@/hooks/useOwnedNotificationSurfaces';
import { feedService } from '@/services/feedService';
import { usePostsStore } from '@/stores/postsStore';
import { readerKeys, useReaderFlag } from '@/stores/readerStateStore';
import { clsx } from 'clsx';
import { createLogger } from '@oxy.so/core/logger';
import { useStorePost } from '@/hooks/useStorePost';
import { useImageTransition } from '@/hooks/useImageTransition';

const logger = createLogger('NotificationItem');

type GroupedActor = GroupedNotification['actors'][number];

// The avatar column mirrors the feed post anatomy (single source of truth:
// POST_ITEM_SPACING). AVATAR_SIZE = 40. The row's horizontal padding (HPAD = 12
// → px-3), vertical padding (VPAD = 12 → py-3) and avatar gap (AVATAR_GAP = 12 →
// mr-3) are expressed as NativeWind classes below so the row reads like a post.
const AVATAR_SIZE = POST_ITEM_SPACING.AVATAR_SIZE;

const BADGE_ICON_SIZE = 12;
// The action badge FILL is themed (`theme.colors[colorToken]`); this white glyph
// sits on top of that saturated fill for contrast across every preset/mode. A
// named constant, not a stray magic hex.
const BADGE_GLYPH_COLOR = '#ffffff';

const STACK_AVATAR_SIZE = 24;
// Compact media chip on the trailing edge of a row whose post carries an image.
const THUMBNAIL_SIZE = 48;
// Actors shown in the collapsed avatar strip before collapsing into "+N".
const COLLAPSED_STRIP_LIMIT = 3;

/**
 * An actor resolved for display: the raw grouped actor merged with its cached
 * Oxy `User` (when warm). Splits the identity into a ghost-guarded `displayName`
 * and a normalized `handle` so the byline can render the name bold and the
 * `@handle` muted, exactly like the feed's `PostHeader`.
 */
interface ResolvedActor {
  /** The actor's Oxy account id, ABSENT when the notification carried none. */
  id?: string;
  /**
   * The actor's display name, ABSENT when nothing resolved one — the byline then
   * falls to `@handle` and finally to a neutral label. It is never a raw id:
   * the server's `toPopulatedActor` drops a visual field equal to the account's
   * own id, and `groupNotifications` no longer substitutes the id for a missing
   * name, so no id-shaped-text check is needed anywhere on this path.
   */
  displayName?: string;
  /** Raw Oxy username (for the collab `PostUser` shape). */
  username?: string;
  /** Normalized handle (no leading `@`) for profile routing + the muted line. */
  handle?: string;
  avatar?: string | null;
  trustScore?: number;
  isFederated: boolean;
  /** Oxy account kind, so a channel actor carries the channel marker. */
  kind?: PostUser['kind'];
  character?: unknown;
  color?: string | null;
}

/**
 * The cached Oxy user a row merges over its raw actor, plus whatever a profile
 * edit made in this session says about that person.
 *
 * `Partial` because an edit alone is a valid answer: a grouped actor the screen
 * never prewarmed has no cache entry, and the overlay is still a better source
 * than the copy the notification arrived with.
 */
type CachedIdentity = Partial<
  Pick<
    User,
    | 'id'
    | 'username'
    | 'name'
    | 'avatar'
    | 'trustScore'
    | 'isFederated'
    | 'instance'
    | 'federation'
    // What the account IS, which decides the marker beside its name. A profile
    // edit never changes it, so it only ever arrives from the cache entry.
    | 'kind'
    | 'character'
    | 'color'
  >
>;

/** Normalized profile handle (local `username`, federated `username@instance`). */
function normalizedHandle(
  username: string | undefined | null,
  cached: CachedIdentity | undefined,
): string | undefined {
  const handle = getNormalizedUserHandle({
    username: username ?? null,
    instance: cached?.instance ?? null,
    isFederated: cached?.isFederated ?? null,
    federation: cached?.federation ?? null,
  });
  return handle ?? undefined;
}

/**
 * Merge a raw grouped actor with its cached Oxy `User` (when present). Cached
 * fields win — restoring the proven fallback the old row had via the prewarmed
 * user cache — with the raw actor as the floor.
 */
function isOptional(value: unknown, type: 'boolean' | 'number' | 'string' | 'object'): boolean {
  return value === undefined || value === null || typeof value === type;
}

/** Whether a held record's loosely typed fields are what this row reads them as. */
function isCachedIdentity(record: HeldUser): record is HeldUser & CachedIdentity {
  return (
    isOptional(record.trustScore, 'number') &&
    isOptional(record.isFederated, 'boolean') &&
    isOptional(record.instance, 'string') &&
    isOptional(record.federation, 'object') &&
    isOptional(record.kind, 'string') &&
    isOptional(record.color, 'string')
  );
}

/** The account's held copy of a person (the SDK's `User`), read once without subscribing. */
function readUser(store: Store, id: string): CachedIdentity | undefined {
  const record = withStore(store, () => UserRecord.get(id));
  return record && isCachedIdentity(record) ? record : undefined;
}

/**
 * The best identity known for one actor: the prewarmed cache entry, with a
 * profile edit made in this session laid over it.
 *
 * The edit is ALREADY in that cache entry — `lib/actorCache` put it there — so
 * for the reactive primary this changes nothing. It matters for the grouped
 * actors, whose cache read is not reactive: passing the overlay makes the value
 * correct AND makes the memo that computes it depend on something that actually
 * changes when a profile is edited, which is the only reason it re-runs at all.
 */
function correctedIdentity(
  cached: CachedIdentity | undefined,
  known: IdentityUpdate | undefined,
): CachedIdentity | undefined {
  if (!known) return cached;
  return { ...cached, ...known };
}

function mergeActor(
  actor: GroupedActor | undefined,
  cached: CachedIdentity | undefined,
): ResolvedActor {
  const username = cached?.username ?? actor?.username;
  return {
    id: actor?.id ?? cached?.id,
    // No id-shaped-name guard: neither source can be an id any more. The cache
    // carries a real display name or none, and `groupNotifications` no longer
    // substitutes the actor id for a missing one.
    displayName: (cached?.name?.displayName ?? actor?.name)?.trim() || undefined,
    username,
    handle: normalizedHandle(username, cached),
    avatar: cached?.avatar ?? actor?.avatar ?? undefined,
    trustScore: trustScoreOf(cached) ?? trustScoreOf(actor),
    isFederated: cached?.isFederated === true,
    kind: cached?.kind ?? actor?.kind,
    character: cached && Object.hasOwn(cached, 'character') ? cached.character : actor?.character,
    color: cached && Object.hasOwn(cached, 'color') ? cached.color : actor?.color,
  };
}

/** Human label for an actor: display name, else `@handle`, else neutral "Someone". */
function actorLabel(actor: ResolvedActor, someone: string): string {
  if (actor.displayName) return actor.displayName;
  if (actor.handle) return `@${actor.handle}`;
  return someone;
}

/** Build the "Alice, Bob and 3 more" actor clause for grouped bylines. */
function buildActorString(actors: ResolvedActor[], totalActors: number, t: TranslateFn): string {
  const someone = t('notification.someone', { defaultValue: 'Someone' });
  const names = actors.map((a) => actorLabel(a, someone));
  const first = names[0] ?? someone;
  const second = names[1] ?? someone;
  const remaining = totalActors - names.length;

  if (names.length === 1 && remaining === 0) return first;
  if (names.length === 2 && remaining === 0) {
    return t('notification.group.two_actors', {
      actor1: first,
      actor2: second,
      defaultValue: '{{actor1}} and {{actor2}}',
    });
  }
  if (remaining > 0) {
    return t('notification.group.many_actors', {
      actors: names.slice(0, 2).join(', '),
      count: remaining,
      defaultValue: '{{actors}} and {{count}} more',
    });
  }
  return names.join(', ');
}

/** Text preview source from an embedded/hydrated post's `content`. */
function postContentText(content: unknown): string | undefined {
  if (typeof content === 'string') return content;
  if (content && typeof content === 'object') {
    const text = (content as { text?: unknown }).text;
    if (typeof text === 'string') return text;
  }
  return undefined;
}

/** Reads a non-empty string field off a loosely-typed embedded media object. */
function mediaField(item: Record<string, unknown>, key: string): string | undefined {
  const value = item[key];
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

/**
 * The first renderable image on an embedded/hydrated post's `content`, or
 * `undefined` when the post carries no displayable media.
 *
 * The embedded post comes from `PostHydrationService`, so its media items
 * already hold ready-to-render URLs — the precedence here (`thumbUrl` →
 * `posterUrl` → `url`) matches the feed's media grid. Nothing extra is fetched.
 * A video contributes only its still frame: its `url` is the playable stream,
 * never an image. Fails soft (no chip) when nothing resolves.
 */
function postThumbnailUrl(content: unknown): string | undefined {
  if (!content || typeof content !== 'object') return undefined;
  const media = (content as { media?: unknown }).media;
  if (!Array.isArray(media)) return undefined;
  for (const entry of media) {
    if (!entry || typeof entry !== 'object') continue;
    const item = entry as Record<string, unknown>;
    const still = mediaField(item, 'thumbUrl') ?? mediaField(item, 'posterUrl');
    const url = item.type === 'video' ? still : (still ?? mediaField(item, 'url'));
    if (url) return url;
  }
  return undefined;
}

/**
 * Lightweight text preview of the related post — the same `LinkifiedText`
 * primitive the feed uses, WITHOUT mounting a `PostItem` (no per-row engagement
 * hooks or SQLite reads). Renders nothing when there is no text.
 */
const NotificationPreview: React.FC<{ text: string }> = ({ text }) => (
  <LinkifiedText
    text={text}
    numberOfLines={2}
    className="text-muted-foreground text-sm leading-5"
  />
);

/** Collapsed stacked-avatar strip (up to 3 + "+N") for grouped rows. */
const AvatarStrip: React.FC<{ actors: ResolvedActor[]; totalActors: number }> = ({
  actors,
  totalActors,
}) => {
  const shown = actors.slice(0, COLLAPSED_STRIP_LIMIT);
  const extra = totalActors - shown.length;
  return (
    <View className="flex-row items-center">
      {shown.map((actor, index) => (
        // `zIndex` is the only per-item dynamic value (stack order) — everything
        // else is NativeWind. The -8px overlap for every avatar after the first
        // is `-ml-2`.
        <View
          // Position, not identity: an actor with no id shares `undefined` with
          // every other, and two such actors in one strip would collide on the
          // key. The strip is a fixed slice of a stable array, so the index IS
          // the stable identity here.
          key={actor.id ?? `slot-${index}`}
          className={clsx(index > 0 && '-ml-2')}
          style={{ zIndex: shown.length - index }}
        >
          <View className="border-2 border-background rounded-full">
            <AccountAvatar
              account={actor}
              source={actor.avatar}
              size={STACK_AVATAR_SIZE}
              variant={MEDIA_VARIANT_AVATAR}
            />
          </View>
        </View>
      ))}
      {extra > 0 ? (
        <View className="-ml-2">
          <View className="w-7 h-7 rounded-full border-2 bg-primary border-background items-center justify-center">
            <Text className="text-primary-foreground text-[9px] font-bold">+{extra}</Text>
          </View>
        </View>
      ) : null}
    </View>
  );
};

const ACTION_ICON_SIZE = 20;

interface NotificationItemProps {
  item: GroupedNotification;
  /** Marks the given notification ids read (single -> `[id]`, group -> all ids). */
  onMarkAsRead: (ids: string[], intent?: NotificationIntent) => void;
  /** Deletes the given notification ids (single -> `[id]`, group -> all ids). */
  onDelete: (ids: string[], intent?: NotificationIntent) => void;
  captureIntent: () => NotificationIntent | null;
  isCurrentIntent: (intent: NotificationIntent) => boolean;
  ownNotificationSurface: OwnNotificationSurface;
}

const NotificationItemComponent: React.FC<NotificationItemProps> = ({
  item,
  onMarkAsRead,
  onDelete,
  captureIntent,
  isCurrentIntent,
  ownNotificationSurface,
}) => {
  const imageFade = useImageTransition(150);
  const router = useRouter();
  const { t } = useTranslation();
  const locale = useBloomLocale();
  const theme = useTheme();
  const surfaceFill = useSurfaceFill();
  const dataStore = useStore();
  // Shared post cache (SQLite/memory) that every feed + the post detail read from.
  // Accepting/declining an invite mutates the post's authorship, so the updated
  // post must be propagated here — updating only the React Query post-detail cache
  // leaves the timeline/profile rendering the pre-collaboration copy.
  const cachePosts = usePostsStore((s) => s.cachePosts);

  const descriptor = getDescriptor(item.type);
  const primaryActor = item.actors[0];
  const hasUnread = item.hasUnread;
  const isGroup = item.isGroup;
  const isWelcome = item.type === 'welcome';
  const isModeration = item.type === 'moderation';
  const notice =
    isModeration && isRecord(item.leadNotification.moderation)
      ? item.leadNotification.moderation
      : undefined;
  const summary =
    typeof notice?.contentSummary === 'string' ? notice.contentSummary.trim() : undefined;
  const isCollabInvite = item.type === 'collab_invite';
  const postId = String(item.leadNotification.entityId ?? '');
  const someone = t('notification.someone', { defaultValue: 'Someone' });

  // The reader opened this group's actor list: held by the GROUP
  // (`readerStateStore`), not the row. The list recycles rows by notification
  // type, so a row-held boolean opened the next group of that type, and an
  // opened group folded shut when the reader scrolled away and back.
  const [expanded, toggleExpanded] = useReaderFlag(readerKeys.notificationGroup(item.key));
  // An invite action in flight, stamped with the post it is for so a recycled
  // row never shows another notification's request as its own.
  const [actionLoadingFor, setActionLoadingFor] = useState<string | null>(null);
  const actionLoading = actionLoadingFor !== null && actionLoadingFor === postId;

  // Resolve the PRIMARY actor from the Oxy user cache reactively (the screen
  // prewarms it via `prewarmUsersByIds`). Cached fields are merged over the raw
  // `actors[0]`, so names + real avatars appear even when the backend's
  // `actorId_populated` is empty. An actor with no id cannot be looked up; the
  // system actor below is synthetic. All other IDs are passed through without an
  // id-SHAPE test, which used to exclude accounts created with uuid v7.
  const primaryOxyId = primaryActor?.id;
  // System notifications name a synthetic actor, not an Oxy account.
  const cachedPrimary = useUserById(
    primaryOxyId === SYSTEM_NOTIFICATION_ACTOR_ID ? undefined : primaryOxyId,
  );
  const knownIdentities = useKnownIdentitySet(item.actors.map((actor) => actor.id));
  const resolvedPrimary = useMemo(
    () =>
      mergeActor(
        primaryActor,
        correctedIdentity(cachedPrimary, knownIdentities.get(primaryActor?.id ?? '')),
      ),
    [primaryActor, cachedPrimary, knownIdentities],
  );

  // Grouped strip / expanded list: best-effort resolve each id from the SAME
  // prewarmed cache (non-reactive read; re-runs when the reactive primary lands,
  // which coincides with the bulk cache write).
  //
  //
  // A profile edited in this session is laid over each of them. The edit is
  // already IN the cache read below (`lib/actorCache` put it there), so this is
  // not about the value — it is about this memo re-running at all: editing a
  // grouped actor who is not `actors[0]` changes nothing else it watches.
  const resolvedActors = useMemo(
    () =>
      item.actors.map((actor, index) =>
        index === 0
          ? resolvedPrimary
          : mergeActor(
              actor,
              // An actor with no id has no cache entry and no edit to lay over
              // it; reading the cache under an `undefined` id would ask for a
              // record that cannot exist.
              actor.id
                ? correctedIdentity(readUser(dataStore, actor.id), knownIdentities.get(actor.id))
                : undefined,
            ),
      ),
    [item.actors, resolvedPrimary, dataStore, knownIdentities],
  );

  // Collab invites carry no backend preview — read the invited post through the
  // shared posts store, fresh, since the invite state may postdate a cached copy.
  const collabPost = useStorePost(postId, { enabled: isCollabInvite, fresh: true });

  // Whether THIS viewer's invite is still actionable, read from the invited post's
  // authoritative `viewerState` (derived server-side from the post's authorship —
  // the single source of truth). While the post is loading, or once the viewer no
  // longer has view access (a declined private post), none of these are true and
  // the row shows no actionable UI. Accept/decline update the post cache below, so
  // these flip reactively without a manual refresh.
  const collabViewerState = collabPost?.viewerState;
  const collabInvitePending = collabViewerState?.collabInvitePending === true;
  const collabAccepted = collabViewerState?.isCollaborator === true;
  // The viewer holds a collaborator entry that is neither pending nor accepted →
  // they responded by declining the invite.
  const collabDeclined =
    collabViewerState?.viewerRole === 'collaborator' && !collabInvitePending && !collabAccepted;

  const badgeColor = theme.colors[descriptor.colorToken];
  const timeLabel = formatRelativeTime(new Date(item.createdAt), locale, { style: 'short' });
  const actionText = descriptor.actionPhrase(t, item.leadNotification);

  // The CHANNEL whose inbox this arrived in, when it is not the viewer's own.
  // A channel has no session, so its operators read it through theirs — and the
  // action phrases are written in the first person ("liked your post"), which is
  // only true of a channel row once the row says whose it is.
  //
  // It names the channel and nothing more. Which operator WROTE the post behind
  // it is not on this payload by design, so no arrangement of this line can
  // disclose it.
  const channelLabel = useMemo(() => {
    const recipient = item.leadNotification.recipientId_populated;
    if (!recipient) return undefined;
    // No id-guard here either. `toPopulatedActor` on the server builds this
    // field through `safeVisualValue`, which drops any value EQUAL to the
    // account's own id and falls back to "Unknown user" — it compares against
    // the id it holds rather than guessing from the text's shape, so the client
    // has nothing left to re-check.
    const displayName = recipient.name?.displayName?.trim();
    if (displayName) return displayName;
    return recipient.username ? `@${recipient.username}` : undefined;
  }, [item.leadNotification.recipientId_populated]);

  const channelText = channelLabel
    ? t('notification.forChannel', { defaultValue: 'For {{channel}}', channel: channelLabel })
    : undefined;

  // System messages name their service, never a synthetic sender.
  const bylineName = useMemo(() => {
    if (isWelcome) return t('notification.welcome.title');
    if (isModeration) return t('notification.moderation.title');
    if (isGroup) return buildActorString(resolvedActors, item.totalActors, t);
    return actorLabel(resolvedPrimary, someone);
  }, [
    isWelcome,
    isModeration,
    isGroup,
    resolvedActors,
    item.totalActors,
    resolvedPrimary,
    someone,
    t,
  ]);

  // Only a single person with a real display name gets the muted
  // trailing "@handle" + verified/federated affixes (post-byline treatment).
  const isSingleActor = !isGroup && !isWelcome && !isModeration;
  const hasDisplayName = isSingleActor && !!resolvedPrimary.displayName;
  const showHandleLine = hasDisplayName && !!resolvedPrimary.handle;

  const accessibilityLabel = [
    isWelcome || isModeration ? `${bylineName}. ${actionText}` : `${bylineName} ${actionText}`,
    channelText,
    summary,
  ]
    .filter(Boolean)
    .join('. ');

  const previewText = useMemo(() => {
    if (!descriptor.hasPreview) return undefined;
    const backend = item.leadNotification.preview?.trim();
    if (backend) return backend;
    const source = isCollabInvite ? collabPost?.content : item.leadNotification.post?.content;
    return postContentText(source)?.trim() || undefined;
  }, [
    descriptor.hasPreview,
    item.leadNotification.preview,
    item.leadNotification.post,
    isCollabInvite,
    collabPost,
  ]);

  // Media chip: shown whenever the referenced post already carries an image on
  // the notification (the backend embeds a hydrated post for `type:'post'`) —
  // it complements the text preview rather than replacing it. No extra fetch.
  const thumbnailUrl = useMemo(() => {
    const source = isCollabInvite ? collabPost?.content : item.leadNotification.post?.content;
    return postThumbnailUrl(source);
  }, [item.leadNotification.post, isCollabInvite, collabPost]);

  const handlePress = useCallback(() => {
    const intent = captureIntent();
    if (!intent || !isCurrentIntent(intent)) return;
    if (hasUnread) onMarkAsRead(item.notificationIds, intent);
    const { type, entityType, entityId } = item;
    const href =
      notificationSubjectHref({ type, entityType, entityId }) ??
      (entityType === 'profile' ? profileHrefForUser(resolvedPrimary) : null);
    if (href && isCurrentIntent(intent)) router.push(href);
  }, [captureIntent, hasUnread, isCurrentIntent, item, onMarkAsRead, resolvedPrimary, router]);

  // Long-press opens a small action sheet offering "Mark as read" (only when the
  // row is unread) and a destructive "Delete". Dismissing the sheet is the
  // implicit cancel. Tapping a row acts, then closes the sheet.
  const handleLongPress = useCallback(() => {
    const intent = captureIntent();
    if (!intent) return;
    void ownNotificationSurface(intent, (signal, onClosed) =>
      showCancelableActionMenu({
        signal,
        onClosed,
        label: t('common.options', { defaultValue: 'Options' }),
        groups: [
          hasUnread
            ? [
                {
                  icon: (
                    <RiCheckDoubleLine
                      width={ACTION_ICON_SIZE}
                      height={ACTION_ICON_SIZE}
                      fill={theme.colors.textSecondary}
                    />
                  ),
                  label: t('notification.mark_read', { defaultValue: 'Mark as read' }),
                  onPress: () => onMarkAsRead(item.notificationIds, intent),
                },
              ]
            : [],
          [
            {
              icon: (
                <RiDeleteBinLine
                  width={ACTION_ICON_SIZE}
                  height={ACTION_ICON_SIZE}
                  fill={theme.colors.error}
                />
              ),
              label: t('notification.delete', { defaultValue: 'Delete' }),
              color: theme.colors.error,
              onPress: () => onDelete(item.notificationIds, intent),
            },
          ],
        ],
      }),
    );
  }, [
    hasUnread,
    theme.colors.textSecondary,
    theme.colors.error,
    t,
    onMarkAsRead,
    onDelete,
    item.notificationIds,
    captureIntent,
    ownNotificationSurface,
  ]);

  const openActorProfile = useCallback(
    (actor: ResolvedActor) => {
      const intent = captureIntent();
      if (!intent || !isCurrentIntent(intent)) return;
      const href = profileHrefForUser(actor);
      if (href && isCurrentIntent(intent)) router.push(href);
    },
    [captureIntent, isCurrentIntent, router],
  );

  /**
   * The inviter as the canonical `PostUser`, or ABSENT when the actor carried no
   * id. `PostUser.id` is required because a real account always has one, and an
   * empty string in its place would be the same sentinel this path just stopped
   * telling itself: every consumer would have to decide whether the id it holds
   * is real. An invite with no identified inviter cannot be acted on, so the
   * sheet does not open — see `openAcceptSheet`.
   */
  const inviter = useMemo<PostUser | undefined>(() => {
    const id = resolvedPrimary.id;
    if (!id) return undefined;
    return {
      id,
      username: resolvedPrimary.username,
      name: { displayName: resolvedPrimary.displayName ?? bylineName },
      avatar: resolvedPrimary.avatar ?? null,
    };
  }, [resolvedPrimary, bylineName]);

  /** Resolves `true` once the invite is accepted. */
  const runAccept = useCallback(
    async (intent: NotificationIntent): Promise<boolean> => {
      if (!postId || !isCurrentIntent(intent)) return false;
      setActionLoadingFor(postId);
      try {
        const result = await feedService.acceptCollabInvite(postId, intent.viewerId);
        if (!isCurrentIntent(intent)) return false;
        if (!result.success) throw new Error('Collaboration was not accepted');
        if (result.post) {
          // The shared posts store is this row's source of truth (drives the
          // resolved state) and every feed's + the post detail's, so the
          // collaboration shows everywhere without a manual refresh.
          cachePosts([result.post]);
        }
        onMarkAsRead(item.notificationIds, intent);
        toast(
          t('collab.acceptedToast', { defaultValue: "You're now a collaborator on this post" }),
          {
            type: 'success',
          },
        );
        return true;
      } catch (error) {
        if (!isCurrentIntent(intent) || normalizeApiError(error).code === 'VIEWER_CHANGED')
          return false;
        logger.error('Failed to accept collab invite', error);
        toast(t('collab.acceptFailed', { defaultValue: 'Failed to accept invite' }), {
          type: 'error',
        });
        return false;
      } finally {
        setActionLoadingFor((current) => (current === postId ? null : current));
      }
    },
    [postId, cachePosts, onMarkAsRead, item.notificationIds, t, isCurrentIntent],
  );

  /** Resolves `true` once the invite is declined. */
  const runDecline = useCallback(
    async (intent: NotificationIntent): Promise<boolean> => {
      if (!postId || !isCurrentIntent(intent)) return false;
      setActionLoadingFor(postId);
      try {
        const result = await feedService.declineCollabInvite(postId, intent.viewerId);
        if (!isCurrentIntent(intent)) return false;
        if (!result.success) throw new Error('Collaboration was not declined');
        if (result.post) {
          // Flip this row to the resolved state and reflect the declined status on
          // any cached copy of the post (private posts return no post here, in which
          // case the actionable UI is simply dropped — the viewer lost view access).
          cachePosts([result.post]);
        }
        onMarkAsRead(item.notificationIds, intent);
        return true;
      } catch (error) {
        if (!isCurrentIntent(intent) || normalizeApiError(error).code === 'VIEWER_CHANGED')
          return false;
        logger.error('Failed to decline collab invite', error);
        toast(t('collab.declineFailed', { defaultValue: 'Failed to decline invite' }), {
          type: 'error',
        });
        return false;
      } finally {
        setActionLoadingFor((current) => (current === postId ? null : current));
      }
    },
    [postId, cachePosts, onMarkAsRead, item.notificationIds, t, isCurrentIntent],
  );

  const openAcceptSheet = useCallback(() => {
    if (!inviter) return;
    const intent = captureIntent();
    if (!intent) return;
    void ownNotificationSurface(intent, (signal, onClosed) =>
      presentCancelableSheet(
        (surface) => (
          <OwnedSurfaceContent signal={signal}>
            <CollabAcceptSheet
              inviter={inviter}
              onAccept={async () => {
                if (signal.aborted) return;
                if (!isCurrentIntent(intent)) return surface.dismiss();
                if ((await runAccept(intent)) || !isCurrentIntent(intent)) surface.dismiss();
              }}
              onDecline={async () => {
                if (signal.aborted) return;
                if (!isCurrentIntent(intent)) return surface.dismiss();
                if ((await runDecline(intent)) || !isCurrentIntent(intent)) surface.dismiss();
              }}
              onClose={() => surface.dismiss()}
            />
          </OwnedSurfaceContent>
        ),
        { signal, onClosed },
      ),
    );
  }, [inviter, runAccept, runDecline, captureIntent, isCurrentIntent, ownNotificationSurface]);

  const showStrip = isGroup && resolvedActors.length > 1 && !expanded;

  // A Pressable with the button role is a real <button> on web. Keep the row
  // action beside its controls (trust badge, links, group and invitation actions).
  // Select the structure before the actor and invite hydrate to preserve focus.
  const separateGestures = !isWelcome && !isModeration;
  const trustScore =
    isSingleActor && !resolvedPrimary.isFederated ? resolvedPrimary.trustScore : undefined;
  const hasInlineActions = !!(trustScore || previewText);

  const mainContent = (
    <>
      {showStrip ? <AvatarStrip actors={resolvedActors} totalActors={item.totalActors} /> : null}

      {/* Byline: bold name + muted @handle + federated badge + "· time". */}
      <View className="flex-row items-end gap-2">
        {/* Same hover target as a post byline. Only for a SINGLE actor: a
                  grouped byline reads "Alice, Bob and 3 more", so previewing one
                  of them from the whole phrase would be arbitrary. */}
        <ProfileHoverCard
          username={isSingleActor ? resolvedPrimary.handle : undefined}
          style={{ minWidth: 0, flexShrink: 1 }}
        >
          <View className="flex-row items-end flex-shrink min-w-0">
            <UserName
              name={bylineName}
              trustScore={trustScore}
              accountId={isModeration ? undefined : resolvedPrimary.id}
              style={{ container: { flexShrink: 1 } }}
            />
            {showHandleLine ? (
              <Text
                className="text-muted-foreground text-[15px] leading-5"
                style={{ flexShrink: 10, minWidth: 0 }}
                numberOfLines={1}
                ellipsizeMode="tail"
              >
                {` @${resolvedPrimary.handle}`}
              </Text>
            ) : null}
            {isSingleActor ? (
              <AccountBadge
                isFederated={resolvedPrimary.isFederated}
                kind={resolvedPrimary.kind}
                size={13}
                containerClassName="self-center ml-1"
              />
            ) : null}
          </View>
        </ProfileHoverCard>
        {timeLabel ? (
          <Text className="text-muted-foreground text-[15px] leading-5 shrink-0 web:whitespace-nowrap">
            {'·'} {timeLabel}
          </Text>
        ) : null}
      </View>

      {channelText ? (
        <Text className="text-muted-foreground text-[13px] leading-4" numberOfLines={1}>
          {channelText}
        </Text>
      ) : null}

      {actionText ? (
        <Text className="text-muted-foreground text-[15px] leading-5" numberOfLines={2}>
          {actionText}
        </Text>
      ) : null}

      {summary ? (
        <Text className="text-foreground text-[15px] leading-5" numberOfLines={2}>
          {summary}
        </Text>
      ) : null}
      {previewText ? <NotificationPreview text={previewText} /> : null}
    </>
  );

  const avatarContent = isModeration ? (
    <View
      className="rounded-full bg-primary/10 items-center justify-center"
      style={{ width: AVATAR_SIZE, height: AVATAR_SIZE }}
    >
      <descriptor.icon width={22} height={22} fill={badgeColor} />
    </View>
  ) : (
    <>
      <ProfileHoverCard username={resolvedPrimary.handle}>
        <AccountAvatar
          account={resolvedPrimary}
          source={resolvedPrimary.avatar}
          size={AVATAR_SIZE}
          variant={MEDIA_VARIANT_AVATAR}
        />
      </ProfileHoverCard>
      <View
        className="absolute -bottom-0.5 -right-0.5 w-5 h-5 rounded-full border-2 border-background items-center justify-center"
        style={{ backgroundColor: badgeColor }}
      >
        <descriptor.icon
          width={BADGE_ICON_SIZE}
          height={BADGE_ICON_SIZE}
          fill={BADGE_GLYPH_COLOR}
        />
      </View>
    </>
  );

  // Row anatomy copied (NOT imported) from PostItem + PostHeader: a full-width,
  // edge-to-edge Pressable (background + bottom border span the whole width, the
  // group-hover wash matches the feed) with the horizontal padding living INSIDE
  // via the px-3 wrapper — exactly how PostHeader insets its content. Unread rows
  // get the same subtle primary tint the feed uses for emphasis.
  //
  // A read row is opaque in the colour of the column it sits in; an unread one
  // replaces that with the tint (`tailwind-merge` dropped `bg-card` for exactly
  // the same reason when both were classes), so the two stay exclusive.
  const rowContent = (
    <>
      <SubtleHover />
      <View className="px-3" pointerEvents={separateGestures ? 'box-none' : undefined}>
        <View
          className="flex-row items-start justify-between"
          pointerEvents={separateGestures ? 'box-none' : undefined}
        >
          {/* Avatar column: avatar + themed action-badge overlay. */}
          {separateGestures ? (
            <Pressable
              className="relative mr-3"
              onPress={handlePress}
              onLongPress={handleLongPress}
              accessible={false}
              tabIndex={-1}
              accessibilityElementsHidden
              importantForAccessibility="no-hide-descendants"
            >
              {avatarContent}
            </Pressable>
          ) : (
            <View className="relative mr-3">{avatarContent}</View>
          )}

          {/* Content column — mirrors PostHeader's flex-1 name/handle/time byline
              plus the muted action phrase and the text preview. */}
          <View className="flex-1 gap-1" pointerEvents={separateGestures ? 'box-none' : undefined}>
            {separateGestures ? (
              <Pressable
                className="gap-1"
                onPress={handlePress}
                onLongPress={handleLongPress}
                accessible={false}
                tabIndex={-1}
                accessibilityElementsHidden={!hasInlineActions}
                importantForAccessibility={hasInlineActions ? 'no' : 'no-hide-descendants'}
              >
                {mainContent}
              </Pressable>
            ) : (
              mainContent
            )}

            {isGroup && item.expandable ? (
              <View className="mt-1 gap-2">
                {expanded ? (
                  <View className="gap-2">
                    {resolvedActors.map((actor, index) => (
                      <ProfileHoverCard
                        key={actor.id ?? `slot-${index}`}
                        username={actor.handle}
                        style={{ maxWidth: '100%' }}
                      >
                        <Pressable
                          onPress={(event) => {
                            event.stopPropagation();
                            openActorProfile(actor);
                          }}
                          className="flex-row items-center gap-2"
                          accessibilityRole="button"
                          accessibilityLabel={actorLabel(actor, someone)}
                        >
                          <AccountAvatar
                            account={actor}
                            source={actor.avatar}
                            size={STACK_AVATAR_SIZE}
                            variant={MEDIA_VARIANT_AVATAR}
                          />
                          <UserName
                            name={actorLabel(actor, someone)}
                            variant="small"
                            style={{ container: { flexShrink: 1 } }}
                          />
                        </Pressable>
                      </ProfileHoverCard>
                    ))}
                  </View>
                ) : null}
                <Pressable
                  onPress={(event) => {
                    event.stopPropagation();
                    toggleExpanded();
                  }}
                  hitSlop={tokens.hitSlop.md}
                  accessibilityRole="button"
                  aria-expanded={expanded}
                >
                  <Text className="text-primary text-sm font-semibold">
                    {expanded
                      ? t('notification.group.showLess', { defaultValue: 'Show less' })
                      : t('notification.group.showAll', { defaultValue: 'Show all' })}
                  </Text>
                </Pressable>
              </View>
            ) : null}

            {/* Accept/Decline are shown ONLY while the invite is genuinely pending.
                Once the viewer has responded, the row shows a resolved label
                instead — so a handled invite is never actionable again. */}
            {isCollabInvite && collabInvitePending ? (
              <View className="flex-row gap-2 mt-2">
                <Button
                  style={{ flex: 1 }}
                  onPress={openAcceptSheet}
                  disabled={actionLoading}
                  stopPropagation
                >
                  {t('collab.accept', { defaultValue: 'Accept' })}
                </Button>
                <Button
                  appearance="subtle"
                  tone="neutral"
                  style={{ flex: 1 }}
                  stopPropagation
                  onPress={() => {
                    const intent = captureIntent();
                    if (intent) void runDecline(intent);
                  }}
                  disabled={actionLoading}
                >
                  {t('collab.decline', { defaultValue: 'Decline' })}
                </Button>
              </View>
            ) : null}

            {isCollabInvite && collabAccepted ? (
              <View
                className="flex-row items-center gap-1.5 mt-1"
                pointerEvents={separateGestures ? 'none' : undefined}
              >
                <OxyCheckboxCircleFill width={16} height={16} fill={theme.colors.success} />
                <Text className="text-muted-foreground text-[15px] leading-5">
                  {t('collab.youAccepted', { defaultValue: 'You accepted' })}
                </Text>
              </View>
            ) : null}

            {isCollabInvite && collabDeclined ? (
              <View
                className="flex-row items-center gap-1.5 mt-1"
                pointerEvents={separateGestures ? 'none' : undefined}
              >
                <RiCloseCircleLine width={16} height={16} fill={theme.colors.textSecondary} />
                <Text className="text-muted-foreground text-[15px] leading-5">
                  {t('collab.youDeclined', { defaultValue: 'You declined' })}
                </Text>
              </View>
            ) : null}
          </View>

          {/* Trailing media chip — a compact square still of the post's first
              image, mirroring the feed's thumb variant. Decorative: the row's
              own accessibilityLabel already describes the notification. */}
          {thumbnailUrl ? (
            <Image
              source={{ uri: thumbnailUrl }}
              className="bg-muted self-center ml-3 rounded-lg"
              style={{ width: THUMBNAIL_SIZE, height: THUMBNAIL_SIZE }}
              contentFit="cover"
              transition={imageFade}
              cachePolicy="memory-disk"
              accessibilityElementsHidden
              importantForAccessibility="no"
              pointerEvents={separateGestures ? 'none' : undefined}
            />
          ) : null}
          {hasUnread ? (
            <View
              className="w-2 h-2 rounded-full bg-primary self-center ml-2"
              pointerEvents={separateGestures ? 'none' : undefined}
            />
          ) : null}
        </View>
      </View>
    </>
  );
  const rowClass = clsx('group w-full border-b border-border py-3', hasUnread && 'bg-primary/5');
  const rowStyle = hasUnread ? undefined : { backgroundColor: surfaceFill };
  if (separateGestures) {
    return (
      <View className={rowClass} style={rowStyle}>
        <Pressable
          style={StyleSheet.absoluteFill}
          onPress={handlePress}
          onLongPress={handleLongPress}
          accessibilityRole="button"
          accessibilityLabel={accessibilityLabel}
        />
        {rowContent}
      </View>
    );
  }
  return (
    <Pressable
      className={rowClass}
      style={rowStyle}
      onPress={handlePress}
      onLongPress={handleLongPress}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
    >
      {rowContent}
    </Pressable>
  );
};

// Memoized: a realtime patch to one notification (or a parent re-render) must not
// re-render every row — the parent passes a stable `item` and a memoized
// `onMarkAsRead`.
export const NotificationItem = React.memo(NotificationItemComponent);

export default NotificationItem;
