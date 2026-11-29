import React, { useCallback, useMemo } from 'react';
import { Platform, Pressable, StyleSheet, View } from 'react-native';
import { BloomImage } from '@oxy.so/bloom/image';
import { useRouter } from '@/lib/navigation/router';
import { useTranslation } from 'react-i18next';
import { AccountAvatar } from '@/components/ui/AccountAvatar';
import { MEDIA_VARIANT_AVATAR } from '@mention/shared-types/post';
import { RiCheckboxCircleFill } from '@oxy.so/bloom/icons/RiCheckboxCircleFill';
import { RiCloseCircleLine } from '@oxy.so/bloom/icons/RiCloseCircleLine';
import { useSurfaceFill } from '@oxy.so/bloom/styles';
import { hoverGroupProps, SubtleHover } from '@oxy.so/bloom/subtle-hover';
import { createTokenStyles, tokenAlpha, useTheme } from '@oxy.so/bloom/theme';
import { type Store, useStore, withStore } from '@oxy.so/bloom-data';
import { User as UserRecord } from '@oxy.so/services/ui/client';
import { getNormalizedUserHandle } from '@oxy.so/core';
import { profileHrefForUser } from '@/components/Profile/profileRoute';
import { notificationSubjectHref } from '@/utils/notificationRoute';
import type { User } from '@oxy.so/core';
import type { PostUser } from '@mention/shared-types';

import UserName from '../UserName';
import { LinkifiedText } from '../common/LinkifiedText';
import { ProfileHoverCard } from '../ProfileHoverCard';
import { AccountBadge } from '@/components/AccountBadge';
import { getDescriptor, type TranslateFn } from './notificationDescriptors';
import { showNotificationMenu, useCollabInvite } from './notificationRowActions';
import { useUserById } from '@/hooks/useCachedUser';
import { SYSTEM_NOTIFICATION_ACTOR_ID } from '@mention/shared-types/notification';
import { useKnownIdentitySet, type IdentityUpdate } from '@/stores/identityUpdates';
import type { GroupedNotification } from '@/utils/groupNotifications';
import type { NotificationIntent } from '@/types/notificationIntent';
import { POST_ITEM_SPACING } from '@/styles/shared';
import { formatRelativeTime, useBloomLocale } from '@oxy.so/bloom/locale';
import type { OwnNotificationSurface } from '@/hooks/useOwnedNotificationSurfaces';
import { readerKeys, useReaderFlag } from '@/stores/readerStateStore';

import {
  Button,
  Embed,
  HStack,
  Icon,
  RawText,
  Text as LText,
  VStack,
  defineTokens,
  toElement,
  VStack as LVStack,
  toElement as LtoElement,
  defineModifier,
  type StackView,
} from '@oxy.so/bloom-language';

/** The account's held copy of a person (the SDK's `User`), read once without subscribing. */
export function readUser(store: Store, id: string): User | undefined {
  return withStore(store, () => UserRecord.get(id)) as User | undefined;
}

/** The byline's name keeps its width; the handle beside it gives way. */
const NAME_HOLDS_WIDTH = defineModifier((v) => v.shrink('never'));

type GroupedActor = GroupedNotification['actors'][number];

// The avatar column mirrors the feed post anatomy (single source of truth:
// POST_ITEM_SPACING). AVATAR_SIZE = 40. The row's horizontal and vertical
// padding and the avatar gap (12 each) match the post's, so the row reads like
// a post.
const AVATAR_SIZE = POST_ITEM_SPACING.AVATAR_SIZE;

// The action badge FILL is themed (the descriptor's colour role); this white glyph
// sits on top of that saturated fill for contrast across every preset/mode. A
// named constant, not a stray magic hex.
const badgeTokens = defineTokens({ color: { glyph: '#ffffff' } });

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
export interface ResolvedActor {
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
  verified: boolean;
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
    | 'verified'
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
export function correctedIdentity(
  cached: User | undefined,
  known: IdentityUpdate | undefined,
): CachedIdentity | undefined {
  if (!known) return cached;
  return { ...cached, ...known };
}

export function mergeActor(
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
    verified: cached?.verified === true,
    isFederated: cached?.isFederated === true,
    kind: cached?.kind ?? actor?.kind,
    character: cached && Object.hasOwn(cached, 'character') ? cached.character : actor?.character,
    color: cached && Object.hasOwn(cached, 'color') ? cached.color : actor?.color,
  };
}

/** Human label for an actor: display name, else `@handle`, else neutral "Someone". */
export function actorLabel(actor: ResolvedActor, someone: string): string {
  if (actor.displayName) return actor.displayName;
  if (actor.handle) return `@${actor.handle}`;
  return someone;
}

/** Build the "Alice, Bob and 3 more" actor clause for grouped bylines. */
export function buildActorString(
  actors: ResolvedActor[],
  totalActors: number,
  t: TranslateFn,
): string {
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
export function postContentText(content: unknown): string | undefined {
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
export function postThumbnailUrl(content: unknown): string | undefined {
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
const NotificationPreview: React.FC<{ text: string }> = ({ text }) =>
  text
    ? toElement(
        RawText(Embed(<LinkifiedText inline text={text} />))
          .foreground('muted')
          .font('14')
          .leading('20px')
          .lines(2),
      )
    : null;

/** Collapsed stacked-avatar strip (up to 3 + "+N") for grouped rows. */
const AvatarStrip: React.FC<{ actors: ResolvedActor[]; totalActors: number }> = ({
  actors,
  totalActors,
}) => {
  const shown = actors.slice(0, COLLAPSED_STRIP_LIMIT);
  const extra = totalActors - shown.length;
  return toElement(
    HStack(
      shown.map((actor, index) =>
        // The stack order (`zIndex`) is the only per-item computed value. Every
        // avatar after the first overlaps the one before by 8px.
        VStack(
          VStack(
            Embed(
              <AccountAvatar
                account={actor}
                source={actor.avatar}
                size={STACK_AVATAR_SIZE}
                variant={MEDIA_VARIANT_AVATAR}
              />,
            ),
          )
            .border('background', 'thick')
            .corner('infinite'),
        )
          .when(index > 0, (v) => v.margin('left', '-sm'))
          .zIndex(shown.length - index)
          // Position, not identity: an actor with no id shares `undefined` with
          // every other, and two such actors in one strip would collide on the
          // key. The strip is a fixed slice of a stable array, so the index IS
          // the stable identity here.
          .id(actor.id ?? `slot-${index}`),
      ),
      extra > 0
        ? VStack(
            VStack(RawText('+', extra).foreground('onPrimary').font('9').weight('bold'))
              .frame({ width: '28', height: '28' })
              .background('primary')
              .border('background', 'thick')
              .corner('infinite')
              .align('center')
              .justify('center'),
          ).margin('left', '-sm')
        : null,
    ).align('center'),
  );
};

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
  const router = useRouter();
  const { t } = useTranslation();
  const locale = useBloomLocale();
  const theme = useTheme();
  const rowTokens = useRowTokens();
  const surfaceFill = useSurfaceFill();
  const dataStore = useStore();

  const descriptor = getDescriptor(item.type);
  const primaryActor = item.actors[0];
  const hasUnread = item.hasUnread;
  const isGroup = item.isGroup;
  const isWelcome = item.type === 'welcome';
  const isCollabInvite = item.type === 'collab_invite';
  const postId = String(item.leadNotification.entityId ?? '');
  const someone = t('notification.someone', { defaultValue: 'Someone' });

  // The reader opened this group's actor list: held by the GROUP
  // (`readerStateStore`), not the row. The list recycles rows by notification
  // type, so a row-held boolean opened the next group of that type, and an
  // opened group folded shut when the reader scrolled away and back.
  const [expanded, toggleExpanded] = useReaderFlag(readerKeys.notificationGroup(item.key));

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

  const timeLabel = formatRelativeTime(new Date(item.createdAt), locale, { style: 'short' });
  const actionText = descriptor.actionPhrase(t);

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

  // The bold byline name: grouped -> "María and 3 others"; welcome -> the welcome
  // title; single -> the resolved display name (or @handle floor).
  const bylineName = useMemo(() => {
    if (isWelcome) return t('notification.welcome.title');
    if (isGroup) return buildActorString(resolvedActors, item.totalActors, t);
    return actorLabel(resolvedPrimary, someone);
  }, [isWelcome, isGroup, resolvedActors, item.totalActors, resolvedPrimary, someone, t]);

  // Only a single, non-welcome actor with a real display name gets the muted
  // trailing "@handle" + verified/federated affixes (post-byline treatment).
  const isSingleActor = !isGroup && !isWelcome;
  const hasDisplayName = isSingleActor && !!resolvedPrimary.displayName;
  const showHandleLine = hasDisplayName && !!resolvedPrimary.handle;

  const accessibilityLabel = [
    isWelcome ? `${bylineName}. ${actionText}` : `${bylineName} ${actionText}`,
    channelText,
  ]
    .filter(Boolean)
    .join('. ');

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

  // A collaboration invite's state and answers (`useCollabInvite`, shared with the island's host).
  const collab = useCollabInvite({
    postId,
    enabled: isCollabInvite,
    notificationIds: item.notificationIds,
    inviter,
    t,
    onMarkAsRead,
    captureIntent,
    isCurrentIntent,
    ownNotificationSurface,
  });
  const collabPost = collab.post;
  const collabInvitePending = collab.pending;
  const collabAccepted = collab.accepted;
  const collabDeclined = collab.declined;
  const actionLoading = collab.busy;
  const { openAcceptSheet } = collab;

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

  // Long-press opens the row's menu (mark as read, delete): `showNotificationMenu`.
  const handleLongPress = useCallback(
    () =>
      showNotificationMenu({
        notificationIds: item.notificationIds,
        hasUnread,
        t,
        errorColor: theme.colors.error,
        onMarkAsRead,
        onDelete,
        captureIntent,
        ownNotificationSurface,
      }),
    [
      hasUnread,
      theme.colors.error,
      t,
      onMarkAsRead,
      onDelete,
      item.notificationIds,
      captureIntent,
      ownNotificationSurface,
    ],
  );

  const openActorProfile = useCallback(
    (actor: ResolvedActor) => {
      const intent = captureIntent();
      if (!intent || !isCurrentIntent(intent)) return;
      const href = profileHrefForUser(actor);
      if (href && isCurrentIntent(intent)) router.push(href);
    },
    [captureIntent, isCurrentIntent, router],
  );

  const showStrip = isGroup && resolvedActors.length > 1 && !expanded;

  // The invite's post state arrives asynchronously. Select the structure by the
  // notification type so loading or resolving the invite does not replace the
  // accessible row while it has focus.
  const separateGestures = isCollabInvite;

  const mainContent = (
    <>
      {showStrip ? <AvatarStrip actors={resolvedActors} totalActors={item.totalActors} /> : null}

      {/* Byline: bold name + muted @handle + federated badge + "· time". */}
      {toElement(
        HStack(
          /* Same hover target as a post byline. Only for a SINGLE actor: a
                        grouped byline reads "Alice, Bob and 3 more", so previewing one
                        of them from the whole phrase would be arbitrary. */ Embed(
            <ProfileHoverCard
              username={isSingleActor ? resolvedPrimary.handle : undefined}
              style={{ minWidth: 0 }}
            >
              {toElement(
                HStack(
                  UserName({
                    name: bylineName,
                    verified: isSingleActor && resolvedPrimary.verified,
                    look: NAME_HOLDS_WIDTH,
                  }),
                  showHandleLine
                    ? RawText(` @${resolvedPrimary.handle}`)
                        .foreground('muted')
                        .font('md')
                        .leading('20px')
                        .frame({ minWidth: 'none' })
                        .shrink('first')
                        .lines(1)
                    : null,
                  isSingleActor
                    ? AccountBadge({
                        isFederated: resolvedPrimary.isFederated,
                        kind: resolvedPrimary.kind,
                        size: '13',
                        look: BADGE_PLACEMENT,
                      })
                    : null,
                )
                  .frame({ minWidth: 'none' })
                  .align('end')
                  .shrink('normal'),
              )}
            </ProfileHoverCard>,
          ),
          timeLabel
            ? RawText('·', ' ', timeLabel)
                .foreground('muted')
                .font('md')
                .leading('20px')
                .shrink('never')
                .noWrap()
            : null,
        )
          .align('end')
          .spacing('sm'),
      )}

      {channelText
        ? toElement(RawText(channelText).foreground('muted').font('sm').leading('16px').lines(1))
        : null}

      {actionText
        ? toElement(RawText(actionText).foreground('muted').font('md').leading('20px').lines(2))
        : null}

      {previewText ? <NotificationPreview text={previewText} /> : null}
    </>
  );

  const avatarContent = (
    <>
      <ProfileHoverCard username={resolvedPrimary.handle}>
        <AccountAvatar
          account={resolvedPrimary}
          source={resolvedPrimary.avatar}
          size={AVATAR_SIZE}
          variant={MEDIA_VARIANT_AVATAR}
        />
      </ProfileHoverCard>
      {toElement(
        VStack(Icon(descriptor.icon).size('xs').foreground(badgeTokens.color.glyph))
          .position({ bottom: '-2xs', right: '-2xs' })
          .frame({ width: 'xl', height: 'xl' })
          .background(descriptor.colorToken)
          .border('background', 'thick')
          .corner('infinite')
          .align('center')
          .justify('center'),
      )}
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
  // With separate gestures the row's own press is a layer under the columns, so the avatar and
  // the text take the same press and long press themselves: hidden from assistive technology
  // and out of the focus order (the layer is the row's one named button). React Native's
  // hiding props are native-only; react-native-web drops them, so the web writes none.
  const hiddenPress = (column: StackView) =>
    column
      .onPress(handlePress)
      .onLongPress(handleLongPress)
      .accessibilityElement(false)
      .focusable(false)
      .when('native', (v) => v.accessibilityHidden());

  const rowContent = (
    <>
      <SubtleHover />
      {LtoElement(
        LVStack(
          HStack(
            /* Avatar column: avatar + themed action-badge overlay. */ separateGestures
              ? hiddenPress(VStack(Embed(avatarContent)).margin('right', 'md'))
              : VStack(Embed(avatarContent)).margin('right', 'md'),
            /* Content column — mirrors PostHeader's flex-1 name/handle/time byline
                    plus the muted action phrase and the text preview. */ LVStack(
              separateGestures
                ? hiddenPress(VStack(Embed(mainContent)).spacing('xs'))
                : Embed(mainContent),
              Embed(
                isGroup && item.expandable
                  ? toElement(
                      VStack(
                        expanded
                          ? VStack(
                              Embed(
                                resolvedActors.map((actor, index) => (
                                  <ProfileHoverCard
                                    key={actor.id ?? `slot-${index}`}
                                    username={actor.handle}
                                  >
                                    {toElement(
                                      HStack(
                                        Embed(
                                          <AccountAvatar
                                            account={actor}
                                            source={actor.avatar}
                                            size={STACK_AVATAR_SIZE}
                                            variant={MEDIA_VARIANT_AVATAR}
                                          />,
                                        ),
                                        UserName({ name: actorLabel(actor, someone), size: 'sm' }),
                                      )
                                        .align('center')
                                        .spacing('sm')
                                        .onPress((event) => {
                                          event.stopPropagation();
                                          openActorProfile(actor);
                                        })
                                        .role('button'),
                                    )}
                                  </ProfileHoverCard>
                                )),
                              ),
                            ).spacing('sm')
                          : null,
                        VStack(
                          RawText(
                            expanded
                              ? t('notification.group.showLess', { defaultValue: 'Show less' })
                              : t('notification.group.showAll', { defaultValue: 'Show all' }),
                          )
                            .foreground('primary')
                            .font('14')
                            .leading('20px')
                            .weight('semibold'),
                        )
                          .onPress((event) => {
                            event.stopPropagation();
                            toggleExpanded();
                          })
                          .hitSlop('md')
                          .role('button'),
                      )
                        .margin('top', 'xs')
                        .spacing('sm'),
                    )
                  : null,
              ),
              /* Accept/Decline are shown ONLY while the invite is genuinely pending.
                      Once the viewer has responded, the row shows a resolved label
                      instead — so a handled invite is never actionable again. */ Embed(
                isCollabInvite && collabInvitePending
                  ? toElement(
                      HStack(
                        Button(LText(t('collab.accept', { defaultValue: 'Accept' })))
                          .flex('1')
                          .onPress(openAcceptSheet)
                          .disabled(actionLoading)
                          .stopPropagation(),
                        Button(LText(t('collab.decline', { defaultValue: 'Decline' })))
                          .style('subtle')
                          .tint('neutral')
                          .flex('1')
                          .stopPropagation()
                          .onPress(collab.decline)
                          .disabled(actionLoading),
                      )
                        .spacing('sm')
                        .margin('top', 'sm'),
                    )
                  : null,
              ),
              Embed(
                isCollabInvite && collabAccepted
                  ? toElement(
                      HStack(
                        Icon(RiCheckboxCircleFill).size('sm').foreground('success'),
                        RawText(t('collab.youAccepted', { defaultValue: 'You accepted' }))
                          .foreground('muted')
                          .font('md')
                          .leading('20px'),
                      )
                        .align('center')
                        .spacing('6')
                        .margin('top', 'xs')
                        .when(separateGestures, (v) => v.allowsHitTesting(false)),
                    )
                  : null,
              ),
              Embed(
                isCollabInvite && collabDeclined
                  ? toElement(
                      HStack(
                        Icon(RiCloseCircleLine).size('sm').foreground('muted'),
                        RawText(t('collab.youDeclined', { defaultValue: 'You declined' }))
                          .foreground('muted')
                          .font('md')
                          .leading('20px'),
                      )
                        .align('center')
                        .spacing('6')
                        .margin('top', 'xs')
                        .when(separateGestures, (v) => v.allowsHitTesting(false)),
                    )
                  : null,
              ),
            )
              .spacing('xs')
              .flex('1')
              .allowsHitTesting(separateGestures ? 'children' : undefined),
            /* Trailing media chip — a compact square still of the post's first
                    image, mirroring the feed's thumb variant. Decorative: the row's
                    own accessibilityLabel already describes the notification. */ Embed(
              thumbnailUrl ? (
                <BloomImage
                  source={{ uri: thumbnailUrl }}
                  style={[rowTokens.thumbnail, rowStyles.thumbnail]}
                  contentFit="cover"
                  transition={150}
                  cachePolicy="memory-disk"
                  accessibilityElementsHidden
                  importantForAccessibility="no"
                  pointerEvents={separateGestures ? 'none' : undefined}
                />
              ) : null,
            ),
            Embed(
              hasUnread
                ? toElement(
                    VStack()
                      .frame({ width: 'sm', height: 'sm' })
                      .background('primary')
                      .corner('infinite')
                      .alignSelf('center')
                      .margin('left', 'sm')
                      .when(separateGestures, (v) => v.allowsHitTesting(false)),
                  )
                : null,
            ),
          )
            .align('start')
            .justify('between')
            .allowsHitTesting(separateGestures ? 'children' : undefined),
        )
          .padding('horizontal', 'md')
          .allowsHitTesting(separateGestures ? 'children' : undefined),
      )}
    </>
  );
  // The row is the hover group its SubtleHover wash answers.
  const rowStyle = [rowTokens.row, hasUnread ? rowTokens.unread : { backgroundColor: surfaceFill }];
  if (separateGestures) {
    return (
      <View style={rowStyle} {...hoverGroupProps}>
        {LtoElement(
          LVStack()
            .position({ top: 'none', right: 'none', bottom: 'none', left: 'none' })
            .onPress(handlePress)
            .onLongPress(handleLongPress)
            .role('button')
            .label(accessibilityLabel),
        )}
        {rowContent}
      </View>
    );
  }
  return (
    <Pressable
      style={rowStyle}
      {...hoverGroupProps}
      onPress={handlePress}
      onLongPress={handleLongPress}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
    >
      {rowContent}
    </Pressable>
  );
};

// The row's frame: full width, a hairline below, and the subtle primary tint of
// an unread row (a read row takes the fill of the column it sits in). The
// trailing still's fill, place and corner are the web's alone: expo-image hands
// a class to its web container only.
const useRowTokens = createTokenStyles((t) => ({
  row: { width: '100%', borderBottomWidth: 1, borderColor: t.border, paddingVertical: 12 },
  unread: { backgroundColor: tokenAlpha(t.primary, 0.05) },
  thumbnail: Platform.select({
    web: { backgroundColor: t.muted, alignSelf: 'center', marginLeft: 12, borderRadius: 16 },
    default: {},
  }),
}));

// The row's inner layout, as React Native views: each passes touches through
// to the row's own press layer when the row separates its gestures.
const rowStyles = StyleSheet.create({
  thumbnail: { width: THUMBNAIL_SIZE, height: THUMBNAIL_SIZE },
});

// Memoized: a realtime patch to one notification (or a parent re-render) must not
// re-render every row — the parent passes a stable `item` and a memoized
// `onMarkAsRead`.

export const NotificationItem = React.memo(NotificationItemComponent);

/** The identity marker sits centred on the name line, 4pt after the name. */
const BADGE_PLACEMENT = defineModifier((v) => v.alignSelf('center').margin('left', 'xs'));
