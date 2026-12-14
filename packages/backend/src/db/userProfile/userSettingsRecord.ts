import type { FollowingFeedSort } from '@mention/shared-types';
import type { ProfileLayout } from '@mention/shared-types/profileUrls';
/**
 * `UserSettingsRecord` — the ONE shape a user's settings have once they leave
 * the database.
 *
 * ## Why this type lives in the storage layer
 *
 * The type every consumer depends on lives beside the repository that assembles
 * it, never beside a model.
 *
 * The shape is deliberately STABLE:
 * `extractPublicProfileData` and `buildSettingsResponseForViewer` build wire
 * DTOs straight off it, and the wire format does not change. So the nesting stays even though the table is
 * flat — the repository assembles it, exactly as `postRecord.ts` does for a
 * post's nine tables.
 *
 * ## Most groups are always present
 *
 * Most of these columns are `NOT NULL`
 * with a default, so `appearance`, `privacy`, `profileCustomization`,
 * `notificationPreferences` and `feedSettings` are always present on a loaded
 * record. So no reader needs an "is the subdoc there at all?" branch — and it is why a reader must not treat absence as "unset": a user
 * who never opened settings reads back the DEFAULTS.
 */

import type { ExternalEmbedsSettings, FeedTuning } from '@mention/shared-types';

export type ThemeMode = 'light' | 'dark' | 'system' | 'adaptive';

/**
 * How much of a post's body text shows before truncating with a "read more"
 * link in feeds. Mention-only display preference applied client-side. `all`
 * disables in-feed truncation entirely.
 */
export type PostTextExpand = 'default' | 'more' | 'muchMore' | 'all';

/** Behavior when tapping a truncated post's "Read more" link. */
export type PostReadMoreAction = 'openPost' | 'expandInline';

export interface AppearanceSettings {
  themeMode: ThemeMode;
  postTextExpand?: PostTextExpand;
  postReadMoreAction?: PostReadMoreAction;
  collapseLongBio?: boolean;
  goldEthosCheck?: boolean;
  /** @deprecated The former name of {@link goldEthosCheck}: served with it until every client reads the new one. */
  goldReputationCheck?: boolean;
}

export interface LabelAction {
  labelerId: string;
  labelSlug: string;
  action: 'hide' | 'warn' | 'blur' | 'show';
}

export interface LabelPreferences {
  subscribedLabelers: string[];
  labelActions: LabelAction[];
}

export interface PrivacySettings {
  profileVisibility: 'public' | 'private' | 'followers_only';
  showContactInfo?: boolean;
  allowTags?: boolean;
  allowMentions?: boolean;
  showOnlineStatus?: boolean;
  /**
   * Whether other people can see what this account has liked (the profile's Likes
   * tab and the post liker lists). Default `false`: likes are private to their owner.
   */
  showLikes?: boolean;
  hideLikeCounts?: boolean;
  hideShareCounts?: boolean;
  hideReplyCounts?: boolean;
  hideSaveCounts?: boolean;
  /**
   * Whether the viewer opts IN to seeing sensitive / NSFW content in discovery
   * surfaces (For You, Explore) and ranked feeds. Default `false` keeps every
   * feed safe-for-work; when `true` the centralized sensitivity gate is relaxed
   * for this viewer so flagged posts surface (still carrying their sensitive flag
   * so clients can blur / show a content warning).
   */
  showSensitiveContent?: boolean;
  /**
   * Whether search engines may index the profile and its posts. Default
   * `true`. `false` is an opt-out from search results, not from visibility:
   * the pages still render for everyone, marked `noindex`, and leave the
   * sitemap.
   */
  searchEngineIndexing?: boolean;
  /**
   * Whether the account may be shown as a trending person because others mention
   * it. Default `true`. `false` removes it from the trends at once. A minor or a
   * private account is never shown whatever this says (Oxy decides that).
   */
  showInTrends?: boolean;
  hideBoostedPosts?: boolean;
  allowBoostsFromOthers?: boolean;
  hiddenWords?: string[];
  restrictedUsers?: string[];
  labelPreferences?: LabelPreferences;
}

/**
 * A Syra track pinned to the profile (Instagram-style "profile song"). The
 * metadata is denormalized server-side from the canonical Syra catalog at save
 * time (never trusted from the client) so viewers can render the song row and
 * play its 30s preview without a round-trip to Syra.
 */
export interface ProfileMediaSong {
  type: 'song';
  syraTrackId: string;
  title: string;
  artist: string;
  artworkUrl?: string;
  previewUrl: string;
  startSec: number;
  durationSec?: number;
}

/**
 * A Syra podcast SHOW pinned to the profile. Like {@link ProfileMediaSong}, the
 * metadata is denormalized server-side from the canonical Syra catalog at save
 * time (never trusted from the client) so viewers can render the show card and
 * deep-link into the Syra app without a round-trip to Syra.
 */
export interface ProfileMediaPodcast {
  type: 'podcast';
  syraPodcastId: string;
  title: string;
  author?: string;
  artworkUrl?: string;
  showUrl: string;
}

/**
 * The single media item pinned to a profile — EITHER a song OR a podcast show,
 * never both. The two shapes are discriminated by `type`; storing one
 * automatically replaces the other (this is the mutual exclusion).
 *
 * Both variants share one set of columns, so the discriminator is the ONLY
 * thing that says which of them the row holds. A reader that inspects
 * `syraTrackId` instead of `type` sees a stale song's leftovers on a row that
 * now holds a podcast.
 */
export type ProfileMedia = ProfileMediaSong | ProfileMediaPodcast;

export interface ProfileCustomization {
  coverPhotoEnabled?: boolean;
  minimalistMode?: boolean;
  profileMedia?: ProfileMedia | null;
}

export interface InterestsSettings {
  tags?: string[];
}

export interface NotificationPreferences {
  pushEnabled: boolean;
  likes: boolean;
  boosts: boolean;
  follows: boolean;
  mentions: boolean;
  replies: boolean;
  quotes: boolean;
}

export interface FeedSettings {
  following: { sort: FollowingFeedSort };
  diversity: {
    enabled: boolean;
    sameAuthorPenalty: number;
    sameTopicPenalty: number;
    maxConsecutiveSameAuthor?: number;
  };
  recency: {
    halfLifeHours: number;
    maxAgeHours: number;
  };
  quality: {
    minEngagementRate?: number;
    boostHighQuality: boolean;
  };
}

/**
 * Settings that apply only when the account these settings belong to IS a
 * channel.
 *
 * A channel is becoming a real Oxy account, and settings are keyed on
 * `oxy_user_id` — which a channel account has — so this is the one place a
 * per-channel preference can live. It cannot live in Oxy: Oxy owns identity and
 * has no concept of signing a post, and Mention-owned settings do not belong
 * there.
 */
export interface ChannelAccountSettings {
  /**
   * Whether a post published by this channel also NAMES the person who wrote it
   * (rendered as a "by <writer>" line beneath the channel's byline; the writer
   * itself is stored on `posts.written_by_oxy_user_id`).
   *
   * `false` is the default, matching `channels.sign_posts` — a channel post is
   * anonymous behind the channel unless its owner says otherwise. Getting the
   * default backwards would publish every writer's identity by omission.
   */
  signPosts: boolean;
}

/** A user's settings, assembled. */
export interface UserSettingsRecord {
  oxyUserId: string;
  appearance: AppearanceSettings;
  profileHeaderImage?: string;
  /** The banner dark mode shows; ABSENT when the owner set none (the light banner then serves both). */
  profileHeaderImageDark?: string;
  /**
   * How the profile's page is laid out, as its owner chose. ABSENT when they
   * never chose: the page then takes `defaultProfileLayout` (`standard`, a
   * former channel's `publication`), which is why the default is not stored.
   */
  profileLayout?: ProfileLayout;
  privacy: PrivacySettings;
  profileCustomization: ProfileCustomization;
  /**
   * ABSENT unless this account is a channel — the presence of the object is
   * what distinguishes a channel account from a person. See `channel_account_sign_posts` in the schema.
   */
  channelAccount?: ChannelAccountSettings;
  interests?: InterestsSettings;
  feedSettings: FeedSettings;
  /**
   * Mention-local per-user FEED TUNING — the viewer's overrides on their OWN
   * For You discovery gate. NOT stored in Oxy: this is feed-behavior tuning,
   * not identity. Validated against the shared `FOR_YOU_TUNING_MODULES` spec on
   * write, so the columns only round-trip the shape.
   */
  feedTuning?: FeedTuning;
  notificationPreferences: NotificationPreferences;
  /**
   * Per-provider preference for whether third-party media embeds auto-load
   * their inline player. Absent providers default to "ask on first play".
   */
  externalEmbeds?: ExternalEmbedsSettings;
  /**
   * The user's global default "primary" post language — a canonical BCP-47 tag.
   * Mention-owned (NOT an Oxy identity field): it seeds the composer's default
   * primary language variant client-side.
   */
  fediversePreferredLanguage?: string;
  /**
   * When the account finished or skipped `/welcome`; `null` until then. Always
   * present, so a client can tell "not yet" from a server that predates the flow.
   * Owner-only.
   */
  welcomeCompletedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}
