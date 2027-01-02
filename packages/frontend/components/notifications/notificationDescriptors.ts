import type { Theme } from '@oxy.so/bloom/theme';
import { formatFairBaseUnits } from '@mention/shared-types/tips';
import type { TRawNotification } from '@/types/validation';
import { isRecord } from '@/utils/isRecord';

import type { BloomIconComponent } from '@oxy.so/bloom';
import { RiAtLine } from '@oxy.so/bloom/icons/RiAtLine';
import { RiCalendarLine } from '@oxy.so/bloom/icons/RiCalendarLine';
import { RiChat3Line } from '@oxy.so/bloom/icons/RiChat3Line';
import { RiDoubleQuotesL } from '@oxy.so/bloom/icons/RiDoubleQuotesL';
import { OxyEdit } from '@oxy.so/bloom/icons/OxyEdit';
import { OxyGroupFill } from '@oxy.so/bloom/icons/OxyGroupFill';
import { RiHand } from '@oxy.so/bloom/icons/RiHand';
import { RiHandCoinLine } from '@oxy.so/bloom/icons/RiHandCoinLine';
import { OxyHeart3Fill } from '@oxy.so/bloom/icons/OxyHeart3Fill';
import { OxyLock } from '@oxy.so/bloom/icons/OxyLock';
import { RiShieldCheckLine } from '@oxy.so/bloom/icons/RiShieldCheckLine';
import { RiNotification3Fill } from '@oxy.so/bloom/icons/RiNotification3Fill';
import { OxyRepost } from '@oxy.so/bloom/icons/OxyRepost';
import { OxyUserAddFill } from '@oxy.so/bloom/icons/OxyUserAddFill';

/** A Bloom theme color token — resolved at render time as `theme.colors[token]`. */
export type ColorToken = keyof Theme['colors'];

/** The i18next `t` signature used to build localized notification strings. */
export type TranslateFn = (key: string, options?: Record<string, unknown>) => string;

/**
 * Single source of truth for how each notification `type` renders: its action
 * badge icon, its semantic color token (NEVER a hardcoded hex — resolved through
 * the active Bloom preset/mode), whether it carries a text preview, and the
 * localized action phrase.
 *
 * The row is laid out like a feed post byline: the actor's bold name + `@handle`
 * (or the grouped-actor string) is the first line, and {@link actionPhrase} is
 * the muted second line — so the phrase is NAME-LESS ("liked your post"), never
 * repeating the actor already shown in the byline.
 */
export interface NotificationDescriptor {
  /** Bloom glyph shown inside the small action badge overlaid on the avatar. */
  icon: BloomIconComponent;
  /** Semantic color token for the action badge fill. */
  colorToken: ColorToken;
  /** Whether this type has an associated post whose text is previewed inline. */
  hasPreview: boolean;
  /**
   * Localized, NAME-LESS action phrase rendered as the muted second byline line
   * (e.g. "liked your post", "started following you"). Shared by single and
   * grouped rows — the actor(s) are the bold name above it.
   */
  actionPhrase: (t: TranslateFn, notification?: TRawNotification) => string;
}

/**
 * Fallback descriptor for unknown/unhandled types. Neutral bell icon, brand
 * color, no preview. Mirrors the previous `default` switch arm.
 */
const DEFAULT_DESCRIPTOR: NotificationDescriptor = {
  icon: RiNotification3Fill,
  colorToken: 'primary',
  hasPreview: false,
  actionPhrase: (t) =>
    t('notification.action.default', { defaultValue: 'interacted with your content' }),
};

/**
 * Per-type descriptor map. Colors map the old hardcoded hexes to semantic Bloom
 * tokens: like/boost -> success, reply/poke -> warning, and everything else
 * (mention/follow/quote/post/collab/welcome) -> primary.
 */
const DESCRIPTORS: Record<string, NotificationDescriptor> = {
  event_updated: {
    icon: RiCalendarLine,
    colorToken: 'primary',
    hasPreview: true,
    actionPhrase: (t) =>
      t('events.noticeUpdated', { defaultValue: 'updated an event you are attending' }),
  },
  event_cancelled: {
    icon: RiCalendarLine,
    colorToken: 'warning',
    hasPreview: true,
    actionPhrase: (t) =>
      t('events.noticeCancelled', { defaultValue: 'cancelled an event you are attending' }),
  },
  like: {
    icon: OxyHeart3Fill,
    colorToken: 'success',
    hasPreview: true,
    actionPhrase: (t) => t('notification.action.like', { defaultValue: 'liked your post' }),
  },
  repost: {
    icon: OxyRepost,
    colorToken: 'success',
    hasPreview: true,
    actionPhrase: (t) => t('notification.action.repost', { defaultValue: 'reposted your post' }),
  },
  // The old name of `repost` (docs/repost-rename.md): notifications stored before the rename still
  // carry it until they are rewritten.
  boost: {
    icon: OxyRepost,
    colorToken: 'success',
    hasPreview: true,
    actionPhrase: (t) => t('notification.action.repost', { defaultValue: 'reposted your post' }),
  },
  reply: {
    icon: RiChat3Line,
    colorToken: 'warning',
    hasPreview: true,
    actionPhrase: (t) => t('notification.action.reply', { defaultValue: 'replied to your post' }),
  },
  mention: {
    icon: RiAtLine,
    colorToken: 'primary',
    hasPreview: true,
    actionPhrase: (t) => t('notification.action.mention', { defaultValue: 'mentioned you' }),
  },
  // A direct post addressed to the reader: it opens the conversation like any
  // post notice, and the lock says only its participants can see it.
  private_mention: {
    icon: OxyLock,
    colorToken: 'primary',
    hasPreview: true,
    actionPhrase: (t) =>
      t('notification.action.privateMention', { defaultValue: 'sent you a private mention' }),
  },
  quote: {
    icon: RiDoubleQuotesL,
    colorToken: 'primary',
    hasPreview: true,
    actionPhrase: (t) => t('notification.action.quote', { defaultValue: 'quoted your post' }),
  },
  follow: {
    icon: OxyUserAddFill,
    colorToken: 'primary',
    hasPreview: false,
    actionPhrase: (t) => t('notification.action.follow', { defaultValue: 'started following you' }),
  },
  post: {
    icon: OxyEdit,
    colorToken: 'primary',
    hasPreview: true,
    actionPhrase: (t) => t('notification.action.post', { defaultValue: 'posted a new update' }),
  },
  poke: {
    icon: RiHand,
    colorToken: 'warning',
    hasPreview: false,
    actionPhrase: (t) => t('notification.action.poke', { defaultValue: 'poked you' }),
  },
  // A settled FairCoin tip (`services/tips`); the amount is read from the tip when the inbox is read.
  tip: {
    icon: RiHandCoinLine,
    colorToken: 'success',
    hasPreview: false,
    actionPhrase: (t, notification) =>
      notification?.tip
        ? t('notification.action.tipAmount', {
            amount: formatFairBaseUnits(notification.tip.amountFairBaseUnits),
          })
        : t('notification.action.tip'),
  },
  collab_invite: {
    icon: OxyGroupFill,
    colorToken: 'primary',
    hasPreview: true,
    actionPhrase: (t) =>
      t('collab.actionInvite', { defaultValue: 'invited you to collaborate on a post' }),
  },
  collab_accepted: {
    icon: OxyGroupFill,
    colorToken: 'primary',
    hasPreview: false,
    actionPhrase: (t) =>
      t('collab.actionAccepted', { defaultValue: 'accepted your collaboration invite' }),
  },
  collab_declined: {
    icon: OxyGroupFill,
    colorToken: 'primary',
    hasPreview: false,
    actionPhrase: (t) =>
      t('collab.actionDeclined', { defaultValue: 'declined your collaboration invite' }),
  },
  moderation: {
    icon: RiShieldCheckLine,
    colorToken: 'primary',
    hasPreview: false,
    // New statements can arrive via the socket before the inbox supplies
    // an event. Never guess whether the restriction still holds.
    actionPhrase: (t, notification) => {
      const notice = notification?.moderation;
      switch (isRecord(notice) ? notice.event : undefined) {
        case 'restricted':
          return t('notification.moderation.restricted');
        case 'decided_upheld':
          return t('notification.moderation.decided_upheld');
        case 'decided_overturned':
          return t('notification.moderation.decided_overturned');
        case 'decided_inconclusive':
          return t('notification.moderation.decided_inconclusive');
        case 'lifted':
          return t('notification.moderation.lifted');
        default:
          return t('notification.moderation.updated');
      }
    },
  },
  welcome: {
    icon: RiNotification3Fill,
    colorToken: 'primary',
    hasPreview: false,
    // Welcome has no actor: the byline shows the welcome title and this phrase
    // is the welcome body (see NotificationItem's `isWelcome` branch).
    actionPhrase: (t) => t('notification.welcome.body'),
  },
};

/**
 * Resolves the descriptor for a notification type, falling back to a neutral
 * default for unknown types (no unchecked index access, no `as any`).
 */
export function getDescriptor(type: string): NotificationDescriptor {
  return DESCRIPTORS[type] ?? DEFAULT_DESCRIPTOR;
}
