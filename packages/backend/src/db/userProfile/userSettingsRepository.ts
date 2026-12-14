/**
 * The ONE read/write path for `user_settings`.
 *
 * ## Why every writer and reader goes through here
 *
 * Four writers (`ensureUserSettings`, the settings PUT, the feed-tuning PUT, the
 * federated banner import) and six readers — `viewerSafety`,
 * `PostHydrationService`, `actorObject`, `ContentAffinityService`,
 * `statistics.controller` and `userSources` — must agree on one table. A
 * writer that misses it means a user's sensitive-content opt-in is written where
 * nothing that enforces it can see it.
 *
 * The failure mode is why this is a repository rather than eleven separate call
 * sites: nothing errors. A preference silently does not take effect, and the
 * only thing that catches that is a read-after-write test — which is what
 * `__tests__/db/userSettingsRepository.test.ts` and the reader suites do.
 *
 * ## The dotted-path map is the dangerous part, and it FAILS LOUD
 *
 * The settings PUT builds a `set`/`unset` map of DOTTED paths
 * (`privacy.showSensitiveContent`, `feedSettings.diversity.enabled`). A dot path
 * handed to drizzle's `set()` is an unknown property that drizzle **silently
 * ignores** — the write does nothing and throws nothing, which is the exact
 * silent failure this module exists to prevent.
 *
 * So {@link SETTINGS_COLUMN_BY_PATH} is an explicit, total map and an unknown
 * path THROWS. A new setting that forgets to register its path fails on its
 * first write instead of being quietly dropped forever.
 */

import { and, eq, inArray, sql } from 'drizzle-orm';
import {
  EXTERNAL_EMBED_SOURCES,
  type ExternalEmbedsSettings,
  type FeedTuning,
} from '@mention/shared-types';
import { getDb, type DatabaseOrTransaction } from '../postgres';
import {
  isExcludedUserTopic,
  withoutExcludedUserTopics,
} from '../../services/topics/excludedUserTopics';
import { userSettings, userSettingsLabelActions } from '../schema/userProfile';
import type { LabelAction, ProfileMedia, UserSettingsRecord } from './userSettingsRecord';
import type { ProfileLayout } from '@mention/shared-types/profileUrls';

type SettingsRow = typeof userSettings.$inferSelect;
type SettingsInsert = typeof userSettings.$inferInsert;
/** Every column a caller may write. `id`/`oxyUserId`/timestamps are ours. */
type WritableColumn = Exclude<keyof SettingsInsert, 'id' | 'oxyUserId' | 'createdAt' | 'updatedAt'>;

/**
 * Dot path → column, for every path any writer can produce.
 *
 * Deliberately explicit rather than derived from a naming convention: the
 * prefixes do not follow one (`privacy.*` → `privacy*`, but
 * `profileCustomization.*` → `profile*`, `notificationPreferences.*` →
 * `notify*`, `feedSettings.diversity.*` → `feed*`), and a convention that is
 * right four times out of five silently drops the fifth.
 *
 * `profileCustomization.profileMedia` and `feedTuning.forYou` are absent on
 * purpose — they are whole OBJECTS spanning several columns each, handled by
 * {@link expandObjectPath}.
 */
export const SETTINGS_COLUMN_BY_PATH: Readonly<Record<string, WritableColumn>> = Object.freeze({
  'appearance.themeMode': 'appearanceThemeMode',
  'appearance.postTextExpand': 'appearancePostTextExpand',
  'appearance.postReadMoreAction': 'appearancePostReadMoreAction',
  'appearance.collapseLongBio': 'appearanceCollapseLongBio',
  'appearance.goldEthosCheck': 'appearanceGoldEthosCheck',

  profileHeaderImage: 'profileHeaderImage',
  profileHeaderImageDark: 'profileHeaderImageDark',
  profileLayout: 'profileLayout',
  fediversePreferredLanguage: 'fediversePreferredLanguage',

  'privacy.profileVisibility': 'privacyProfileVisibility',
  'privacy.showContactInfo': 'privacyShowContactInfo',
  'privacy.allowTags': 'privacyAllowTags',
  'privacy.allowMentions': 'privacyAllowMentions',
  'privacy.showOnlineStatus': 'privacyShowOnlineStatus',
  'privacy.showLikes': 'privacyShowLikes',
  'privacy.hideLikeCounts': 'privacyHideLikeCounts',
  'privacy.hideShareCounts': 'privacyHideShareCounts',
  'privacy.hideReplyCounts': 'privacyHideReplyCounts',
  'privacy.hideSaveCounts': 'privacyHideSaveCounts',
  'privacy.showSensitiveContent': 'privacyShowSensitiveContent',
  'privacy.searchEngineIndexing': 'privacySearchEngineIndexing',
  'privacy.allowBoostsFromOthers': 'privacyAllowBoostsFromOthers',
  'privacy.hideBoostedPosts': 'privacyHideBoostedPosts',
  'privacy.showInTrends': 'privacyShowInTrends',
  'privacy.hiddenWords': 'privacyHiddenWords',
  'privacy.restrictedUsers': 'privacyRestrictedUsers',
  'privacy.labelPreferences.subscribedLabelers': 'privacySubscribedLabelers',

  'channelAccount.signPosts': 'channelAccountSignPosts',

  'profileCustomization.coverPhotoEnabled': 'profileCoverPhotoEnabled',
  'profileCustomization.minimalistMode': 'profileMinimalistMode',

  'interests.tags': 'interestTags',

  'feedSettings.following.sort': 'feedFollowingSort',
  'feedSettings.diversity.enabled': 'feedDiversityEnabled',
  'feedSettings.diversity.sameAuthorPenalty': 'feedSameAuthorPenalty',
  'feedSettings.diversity.sameTopicPenalty': 'feedSameTopicPenalty',
  'feedSettings.diversity.maxConsecutiveSameAuthor': 'feedMaxConsecutiveSameAuthor',
  'feedSettings.recency.halfLifeHours': 'feedRecencyHalfLifeHours',
  'feedSettings.recency.maxAgeHours': 'feedRecencyMaxAgeHours',
  'feedSettings.quality.minEngagementRate': 'feedMinEngagementRate',
  'feedSettings.quality.boostHighQuality': 'feedBoostHighQuality',

  'notificationPreferences.pushEnabled': 'notifyPushEnabled',
  'notificationPreferences.likes': 'notifyLikes',
  'notificationPreferences.boosts': 'notifyReposts',
  'notificationPreferences.follows': 'notifyFollows',
  'notificationPreferences.mentions': 'notifyMentions',
  'notificationPreferences.replies': 'notifyReplies',
  'notificationPreferences.quotes': 'notifyQuotes',

  'externalEmbeds.youtube': 'embedYoutube',
  'externalEmbeds.youtubeShorts': 'embedYoutubeShorts',
  'externalEmbeds.vimeo': 'embedVimeo',
  'externalEmbeds.twitch': 'embedTwitch',
  'externalEmbeds.giphy': 'embedGiphy',
  'externalEmbeds.spotify': 'embedSpotify',
  'externalEmbeds.appleMusic': 'embedAppleMusic',
  'externalEmbeds.soundcloud': 'embedSoundcloud',
  'externalEmbeds.flickr': 'embedFlickr',
  'externalEmbeds.bandcamp': 'embedBandcamp',
});

/**
 * What a column becomes when its path is unset.
 *
 * `NULL` is what "absent" means for a NULLABLE column. A column that is `NOT NULL` with a default cannot express
 * absence at all, so unsetting it restores the DEFAULT — which is the value a
 * user who never set the field reads back. Anything else would make "clear this setting" mean something
 * the user never asked for.
 */
const UNSET_VALUE: Readonly<Partial<Record<WritableColumn, unknown>>> = Object.freeze({
  appearanceThemeMode: 'system',
  appearancePostTextExpand: 'default',
  appearancePostReadMoreAction: 'openPost',
  appearanceCollapseLongBio: true,
  privacyProfileVisibility: 'public',
  privacyShowContactInfo: true,
  privacyAllowTags: true,
  privacyAllowMentions: true,
  privacyShowOnlineStatus: true,
  privacyShowLikes: false,
  privacyHideLikeCounts: false,
  privacyHideShareCounts: false,
  privacyHideReplyCounts: false,
  privacyHideSaveCounts: false,
  privacyShowSensitiveContent: false,
  privacySearchEngineIndexing: true,
  privacyShowInTrends: true,
  profileCoverPhotoEnabled: true,
  profileMinimalistMode: false,
  feedDiversityEnabled: true,
  feedSameAuthorPenalty: 0.95,
  feedSameTopicPenalty: 0.92,
  feedRecencyHalfLifeHours: 24,
  feedRecencyMaxAgeHours: 168,
  feedBoostHighQuality: true,
  feedFollowingSort: 'chronological',
  notifyPushEnabled: true,
  notifyLikes: true,
  notifyReposts: true,
  notifyFollows: true,
  notifyMentions: true,
  notifyReplies: true,
  notifyQuotes: true,
});

/** The columns `profileCustomization.profileMedia` owns, all of them. */
const PROFILE_MEDIA_COLUMNS: readonly WritableColumn[] = [
  'profileMediaType',
  'profileMediaTitle',
  'profileMediaArtworkUrl',
  'profileMediaSyraTrackId',
  'profileMediaArtist',
  'profileMediaPreviewUrl',
  'profileMediaStartSec',
  'profileMediaDurationSec',
  'profileMediaSyraPodcastId',
  'profileMediaAuthor',
  'profileMediaShowUrl',
];

/** The columns `feedTuning.forYou` owns, all of them. */
const FEED_TUNING_COLUMNS: readonly WritableColumn[] = [
  'tuningMinLengthEnabled',
  'tuningMinLength',
  'tuningLowEffortGateEnabled',
  'tuningMinMeaningfulTextLength',
  'tuningNativeEngagementEnabled',
  'tuningMinNativeEngagement',
  'tuningMinQualityEnabled',
  'tuningMinQuality',
  'tuningNoContentWarningEnabled',
];

/** Every profile-media column cleared — one media item REPLACES the other. */
function clearedProfileMedia(): Partial<SettingsInsert> {
  return Object.fromEntries(
    PROFILE_MEDIA_COLUMNS.map((column) => [column, null]),
  ) as Partial<SettingsInsert>;
}

/**
 * Expand a whole-object path into its columns.
 *
 * Both objects here span several columns that a partial write would leave
 * inconsistent — a song's `syraTrackId` surviving on a row that now holds a
 * podcast, say — so each one is written as a COMPLETE set with the other
 * variant's columns cleared. Returns `undefined` when `path` is not one of them.
 */
function expandObjectPath(path: string, value: unknown): Partial<SettingsInsert> | undefined {
  if (path === 'profileCustomization.profileMedia') {
    const cleared = clearedProfileMedia();
    if (value == null) return cleared;
    const media = value as ProfileMedia;
    if (media.type === 'song') {
      return {
        ...cleared,
        profileMediaType: 'song',
        profileMediaTitle: media.title,
        profileMediaArtworkUrl: media.artworkUrl ?? null,
        profileMediaSyraTrackId: media.syraTrackId,
        profileMediaArtist: media.artist,
        profileMediaPreviewUrl: media.previewUrl,
        profileMediaStartSec: media.startSec,
        profileMediaDurationSec: media.durationSec ?? null,
      };
    }
    return {
      ...cleared,
      profileMediaType: 'podcast',
      profileMediaTitle: media.title,
      profileMediaArtworkUrl: media.artworkUrl ?? null,
      profileMediaSyraPodcastId: media.syraPodcastId,
      profileMediaAuthor: media.author ?? null,
      profileMediaShowUrl: media.showUrl,
    };
  }

  if (path === 'feedTuning.forYou') {
    const cleared = Object.fromEntries(
      FEED_TUNING_COLUMNS.map((column) => [column, null]),
    ) as Partial<SettingsInsert>;
    if (value == null) return cleared;
    const tuning = value as NonNullable<FeedTuning['forYou']>;
    return {
      ...cleared,
      tuningMinLengthEnabled: tuning.minLength?.enabled ?? null,
      tuningMinLength: tuning.minLength?.minLength ?? null,
      tuningLowEffortGateEnabled: tuning.lowEffortGate?.enabled ?? null,
      tuningMinMeaningfulTextLength: tuning.lowEffortGate?.minMeaningfulTextLength ?? null,
      tuningNativeEngagementEnabled: tuning.nativeEngagement?.enabled ?? null,
      tuningMinNativeEngagement: tuning.nativeEngagement?.minNativeEngagement ?? null,
      tuningMinQualityEnabled: tuning.minQuality?.enabled ?? null,
      tuningMinQuality: tuning.minQuality?.minQuality ?? null,
      tuningNoContentWarningEnabled: tuning.noContentWarning?.enabled ?? null,
    };
  }

  return undefined;
}

/** Raised when a writer names a path no column is registered for. */
export class UnknownSettingsPathError extends Error {
  constructor(path: string) {
    super(
      `[userSettings] no column registered for "${path}". Register it in ` +
        'SETTINGS_COLUMN_BY_PATH — an unregistered path would be dropped silently.',
    );
    this.name = 'UnknownSettingsPathError';
  }
}

/** Translate one dotted `$set` / `$unset` pair into column values. */
function columnsForPath(path: string, value: unknown, unset: boolean): Partial<SettingsInsert> {
  const expanded = expandObjectPath(path, unset ? null : value);
  if (expanded) return expanded;

  const column = SETTINGS_COLUMN_BY_PATH[path];
  if (!column) throw new UnknownSettingsPathError(path);

  const resolved = unset ? (UNSET_VALUE[column] ?? null) : value;
  // Interests are written from clients that save the whole list: an excluded
  // topic in it is left out, not a reason to refuse the rest of the save.
  if (column === 'interestTags' && Array.isArray(resolved)) {
    return { interestTags: withoutExcludedUserTopics(resolved as string[]) };
  }
  return { [column]: resolved } as Partial<SettingsInsert>;
}

// The feed consumes only these columns. Its hot path never needs profile
// media, appearance, notification preferences or the separate label table.
const feedColumns = {
  tuningMinLengthEnabled: userSettings.tuningMinLengthEnabled,
  tuningMinLength: userSettings.tuningMinLength,
  tuningLowEffortGateEnabled: userSettings.tuningLowEffortGateEnabled,
  tuningMinMeaningfulTextLength: userSettings.tuningMinMeaningfulTextLength,
  tuningNativeEngagementEnabled: userSettings.tuningNativeEngagementEnabled,
  tuningMinNativeEngagement: userSettings.tuningMinNativeEngagement,
  tuningMinQualityEnabled: userSettings.tuningMinQualityEnabled,
  tuningMinQuality: userSettings.tuningMinQuality,
  tuningNoContentWarningEnabled: userSettings.tuningNoContentWarningEnabled,
  interestTags: userSettings.interestTags,
  feedFollowingSort: userSettings.feedFollowingSort,
  feedDiversityEnabled: userSettings.feedDiversityEnabled,
  feedSameAuthorPenalty: userSettings.feedSameAuthorPenalty,
  feedSameTopicPenalty: userSettings.feedSameTopicPenalty,
  feedMaxConsecutiveSameAuthor: userSettings.feedMaxConsecutiveSameAuthor,
  feedRecencyHalfLifeHours: userSettings.feedRecencyHalfLifeHours,
  feedRecencyMaxAgeHours: userSettings.feedRecencyMaxAgeHours,
  feedMinEngagementRate: userSettings.feedMinEngagementRate,
  feedBoostHighQuality: userSettings.feedBoostHighQuality,
  privacyShowSensitiveContent: userSettings.privacyShowSensitiveContent,
  privacyHideBoostedPosts: userSettings.privacyHideBoostedPosts,
};

function feedFields(
  row: Pick<SettingsRow, keyof typeof feedColumns>,
): Pick<UserSettingsRecord, 'interests' | 'feedSettings' | 'feedTuning'> {
  const forYou = {
    ...(row.tuningMinLengthEnabled == null && row.tuningMinLength == null
      ? {}
      : {
          minLength: {
            ...(row.tuningMinLengthEnabled == null ? {} : { enabled: row.tuningMinLengthEnabled }),
            ...(row.tuningMinLength == null ? {} : { minLength: row.tuningMinLength }),
          },
        }),
    ...(row.tuningLowEffortGateEnabled == null && row.tuningMinMeaningfulTextLength == null
      ? {}
      : {
          lowEffortGate: {
            ...(row.tuningLowEffortGateEnabled == null
              ? {}
              : { enabled: row.tuningLowEffortGateEnabled }),
            ...(row.tuningMinMeaningfulTextLength == null
              ? {}
              : { minMeaningfulTextLength: row.tuningMinMeaningfulTextLength }),
          },
        }),
    ...(row.tuningNativeEngagementEnabled == null && row.tuningMinNativeEngagement == null
      ? {}
      : {
          nativeEngagement: {
            ...(row.tuningNativeEngagementEnabled == null
              ? {}
              : { enabled: row.tuningNativeEngagementEnabled }),
            ...(row.tuningMinNativeEngagement == null
              ? {}
              : { minNativeEngagement: row.tuningMinNativeEngagement }),
          },
        }),
    ...(row.tuningMinQualityEnabled == null && row.tuningMinQuality == null
      ? {}
      : {
          minQuality: {
            ...(row.tuningMinQualityEnabled == null
              ? {}
              : { enabled: row.tuningMinQualityEnabled }),
            ...(row.tuningMinQuality == null ? {} : { minQuality: row.tuningMinQuality }),
          },
        }),
    ...(row.tuningNoContentWarningEnabled == null
      ? {}
      : {
          noContentWarning: { enabled: row.tuningNoContentWarningEnabled },
        }),
  };

  return {
    // Read around a stored excluded topic, as the purge may not have reached the row.
    ...(row.interestTags
      ? { interests: { tags: withoutExcludedUserTopics(row.interestTags) } }
      : {}),
    feedSettings: {
      following: { sort: row.feedFollowingSort },
      diversity: {
        enabled: row.feedDiversityEnabled,
        sameAuthorPenalty: row.feedSameAuthorPenalty,
        sameTopicPenalty: row.feedSameTopicPenalty,
        ...(row.feedMaxConsecutiveSameAuthor == null
          ? {}
          : { maxConsecutiveSameAuthor: row.feedMaxConsecutiveSameAuthor }),
      },
      recency: {
        halfLifeHours: row.feedRecencyHalfLifeHours,
        maxAgeHours: row.feedRecencyMaxAgeHours,
      },
      quality: {
        ...(row.feedMinEngagementRate == null
          ? {}
          : { minEngagementRate: row.feedMinEngagementRate }),
        boostHighQuality: row.feedBoostHighQuality,
      },
    },
    ...(Object.keys(forYou).length > 0 ? { feedTuning: { forYou } } : {}),
  };
}

export async function loadFeedSettings(oxyUserId: string, db: DatabaseOrTransaction = getDb()) {
  const [row] = await db
    .select(feedColumns)
    .from(userSettings)
    .where(eq(userSettings.oxyUserId, oxyUserId));
  if (!row) return null;
  return {
    ...feedFields(row),
    privacy: {
      showSensitiveContent: row.privacyShowSensitiveContent,
      hideBoostedPosts: row.privacyHideBoostedPosts,
    },
  };
}

/** Assemble the flat row (plus its label actions) into the nested record. */
function assembleRecord(row: SettingsRow, labelActions: LabelAction[]): UserSettingsRecord {
  const externalEmbeds: ExternalEmbedsSettings = {};
  for (const source of EXTERNAL_EMBED_SOURCES) {
    const column = SETTINGS_COLUMN_BY_PATH[`externalEmbeds.${source}`];
    const value = column ? row[column as keyof SettingsRow] : undefined;
    if (value === 'show' || value === 'hide') externalEmbeds[source] = value;
  }

  // The DISCRIMINATOR decides which variant the shared columns hold. Reading a
  // variant-specific column to decide would surface a replaced item's leftovers.
  let profileMedia: ProfileMedia | null = null;
  if (row.profileMediaType === 'song') {
    profileMedia = {
      type: 'song',
      syraTrackId: row.profileMediaSyraTrackId ?? '',
      title: row.profileMediaTitle ?? '',
      artist: row.profileMediaArtist ?? '',
      ...(row.profileMediaArtworkUrl ? { artworkUrl: row.profileMediaArtworkUrl } : {}),
      previewUrl: row.profileMediaPreviewUrl ?? '',
      startSec: row.profileMediaStartSec ?? 0,
      ...(row.profileMediaDurationSec == null ? {} : { durationSec: row.profileMediaDurationSec }),
    };
  } else if (row.profileMediaType === 'podcast') {
    profileMedia = {
      type: 'podcast',
      syraPodcastId: row.profileMediaSyraPodcastId ?? '',
      title: row.profileMediaTitle ?? '',
      ...(row.profileMediaAuthor ? { author: row.profileMediaAuthor } : {}),
      ...(row.profileMediaArtworkUrl ? { artworkUrl: row.profileMediaArtworkUrl } : {}),
      showUrl: row.profileMediaShowUrl ?? '',
    };
  }

  return {
    oxyUserId: row.oxyUserId,
    appearance: {
      themeMode: row.appearanceThemeMode,
      postTextExpand: row.appearancePostTextExpand,
      postReadMoreAction: row.appearancePostReadMoreAction,
      collapseLongBio: row.appearanceCollapseLongBio,
      goldEthosCheck: row.appearanceGoldEthosCheck ?? undefined,
      goldReputationCheck: row.appearanceGoldEthosCheck ?? undefined,
    },
    ...(row.profileHeaderImage ? { profileHeaderImage: row.profileHeaderImage } : {}),
    ...(row.profileHeaderImageDark ? { profileHeaderImageDark: row.profileHeaderImageDark } : {}),
    ...(row.profileLayout ? { profileLayout: row.profileLayout } : {}),
    privacy: {
      profileVisibility: row.privacyProfileVisibility,
      showContactInfo: row.privacyShowContactInfo,
      allowTags: row.privacyAllowTags,
      allowMentions: row.privacyAllowMentions,
      showOnlineStatus: row.privacyShowOnlineStatus,
      showLikes: row.privacyShowLikes,
      hideLikeCounts: row.privacyHideLikeCounts,
      hideShareCounts: row.privacyHideShareCounts,
      hideReplyCounts: row.privacyHideReplyCounts,
      hideSaveCounts: row.privacyHideSaveCounts,
      showSensitiveContent: row.privacyShowSensitiveContent,
      searchEngineIndexing: row.privacySearchEngineIndexing,
      showInTrends: row.privacyShowInTrends,
      hideBoostedPosts: row.privacyHideBoostedPosts,
      allowBoostsFromOthers: row.privacyAllowBoostsFromOthers,
      ...(row.privacyHiddenWords ? { hiddenWords: row.privacyHiddenWords } : {}),
      ...(row.privacyRestrictedUsers ? { restrictedUsers: row.privacyRestrictedUsers } : {}),
      labelPreferences: {
        subscribedLabelers: row.privacySubscribedLabelers ?? [],
        labelActions,
      },
    },
    profileCustomization: {
      coverPhotoEnabled: row.profileCoverPhotoEnabled,
      minimalistMode: row.profileMinimalistMode,
      profileMedia,
    },
    // ABSENT when the column is NULL, which is what says "this account is not a
    // channel". Defaulting it to `{ signPosts: false }` would make every
    // person's settings read as a channel that does not sign.
    ...(row.channelAccountSignPosts === null || row.channelAccountSignPosts === undefined
      ? {}
      : { channelAccount: { signPosts: row.channelAccountSignPosts } }),
    ...feedFields(row),
    notificationPreferences: {
      pushEnabled: row.notifyPushEnabled,
      likes: row.notifyLikes,
      boosts: row.notifyReposts,
      follows: row.notifyFollows,
      mentions: row.notifyMentions,
      replies: row.notifyReplies,
      quotes: row.notifyQuotes,
    },
    ...(Object.keys(externalEmbeds).length > 0 ? { externalEmbeds } : {}),
    ...(row.fediversePreferredLanguage
      ? { fediversePreferredLanguage: row.fediversePreferredLanguage }
      : {}),
    welcomeCompletedAt: row.welcomeCompletedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/** One user's settings as stored, or `null` when they have never had a row. */
export async function loadUserSettings(
  oxyUserId: string,
  db: DatabaseOrTransaction = getDb(),
): Promise<UserSettingsRecord | null> {
  // The label actions are keyed by the settings row's id, which is reached by a
  // subquery on the account id here rather than by waiting for the row: one
  // round trip of latency for every profile, pinned-post and settings read.
  const [[row], actions] = await Promise.all([
    db.select().from(userSettings).where(eq(userSettings.oxyUserId, oxyUserId)),
    db
      .select({
        labelerId: userSettingsLabelActions.labelerId,
        labelSlug: userSettingsLabelActions.labelSlug,
        action: userSettingsLabelActions.action,
      })
      .from(userSettingsLabelActions)
      .where(
        inArray(
          userSettingsLabelActions.settingsId,
          db
            .select({ id: userSettings.id })
            .from(userSettings)
            .where(eq(userSettings.oxyUserId, oxyUserId)),
        ),
      ),
  ]);
  if (!row) return null;
  return assembleRecord(row, actions);
}

/**
 * The user's settings row, creating it with defaults if absent.
 *
 * Reads first and inserts only on a miss: every account has its row after its
 * first read, so the common case is one read and no write — not an
 * `INSERT … ON CONFLICT` (a row lock and a WAL record) on every settings fetch.
 *
 * Every default lives in the SCHEMA, so an insert of nothing but the id
 * produces exactly the document `ensureUserSettings` used to create — there is
 * no second copy of the defaults here to drift from it.
 */
export async function ensureUserSettings(
  oxyUserId: string,
  db: DatabaseOrTransaction = getDb(),
): Promise<UserSettingsRecord> {
  const existing = await loadUserSettings(oxyUserId, db);
  if (existing) return existing;
  // Two first reads can race here; the conflict clause makes the loser a no-op.
  await db.insert(userSettings).values({ oxyUserId }).onConflictDoNothing({
    target: userSettings.oxyUserId,
  });
  const record = await loadUserSettings(oxyUserId, db);
  if (!record) {
    // Unreachable via the upsert above; a throw is still correct because a
    // caller handed a missing record would write settings nobody can read.
    throw new Error(`[userSettings] row for ${oxyUserId} was not readable after ensure`);
  }
  return record;
}

/**
 * Chips can be pressed concurrently, including from two devices. Change just
 * this membership in Postgres, preserving the other interests and their order.
 */
export async function setInterestTag(
  oxyUserId: string,
  slug: string,
  enabled: boolean,
  db: DatabaseOrTransaction = getDb(),
): Promise<void> {
  const tags = userSettings.interestTags;
  // Selecting an excluded topic is a no-op; clearing one is always allowed.
  if (enabled && isExcludedUserTopic(slug)) return;
  await db
    .insert(userSettings)
    .values({ oxyUserId, interestTags: enabled ? [slug] : [] })
    .onConflictDoUpdate({
      target: userSettings.oxyUserId,
      set: {
        interestTags: enabled
          ? sql`case when ${slug} = any(${tags}) then ${tags} else array_prepend(${slug}::text,${tags}) end`
          : sql`array_remove(${tags}, ${slug}::text)`,
      },
    });
}

/**
 * Record that the account finished (or skipped) `/welcome`. The FIRST stamp
 * wins, so a second device finishing it later does not move the date.
 */
export async function completeWelcome(
  oxyUserId: string,
  db: DatabaseOrTransaction = getDb(),
): Promise<Date> {
  const [row] = await db
    .insert(userSettings)
    .values({ oxyUserId, welcomeCompletedAt: new Date() })
    .onConflictDoUpdate({
      target: userSettings.oxyUserId,
      set: { welcomeCompletedAt: sql`coalesce(${userSettings.welcomeCompletedAt}, now())` },
    })
    .returning({ welcomeCompletedAt: userSettings.welcomeCompletedAt });
  if (!row?.welcomeCompletedAt) {
    throw new Error(`[userSettings] welcome for ${oxyUserId} was not recorded`);
  }
  return row.welcomeCompletedAt;
}

/**
 * Serialize changes to one account's profile visibility against readers that
 * must act on a stable answer until they commit (the shadow evaluation ledger).
 * Writers take it exclusively BEFORE touching the row, which also covers the
 * insert of a row that did not exist; readers take it shared. Writers hold no
 * other lock first, so a reader may take it after its own post locks.
 *
 * Inserts of a default (public) row and deletes of the row change no answer:
 * no row already reads as public, and account erasure and channel deletion
 * remove the account's posts in an earlier phase than its settings row.
 */
export async function lockProfileVisibility(
  tx: DatabaseOrTransaction,
  oxyUserId: string,
  mode: 'write' | 'read',
): Promise<void> {
  const key = `profile-visibility:${oxyUserId}`;
  await tx.execute(
    mode === 'write'
      ? sql`select pg_advisory_xact_lock(hashtext(${key}))`
      : sql`select pg_advisory_xact_lock_shared(hashtext(${key}))`,
  );
}

/** A dotted-path set/unset update, as the settings routes build one. */
export interface UserSettingsUpdate {
  set?: Record<string, unknown>;
  unset?: Record<string, unknown>;
}

/**
 * Apply a dotted update and return the row as it now stands.
 *
 * Upserts, matching the `{ upsert: true, new: true }` every caller used: a user
 * who changes a setting before any row exists must end up with one.
 */
export async function updateUserSettings(
  oxyUserId: string,
  update: UserSettingsUpdate,
  db: DatabaseOrTransaction = getDb(),
): Promise<UserSettingsRecord> {
  let values: Partial<SettingsInsert> = {};
  for (const [path, value] of Object.entries(update.set ?? {})) {
    values = { ...values, ...columnsForPath(path, value, false) };
  }
  for (const path of Object.keys(update.unset ?? {})) {
    values = { ...values, ...columnsForPath(path, undefined, true) };
  }

  if (Object.keys(values).length === 0) return ensureUserSettings(oxyUserId, db);

  const write = async (tx: DatabaseOrTransaction) => {
    if ('privacyProfileVisibility' in values) await lockProfileVisibility(tx, oxyUserId, 'write');
    await tx
      .insert(userSettings)
      .values({ oxyUserId, ...values })
      .onConflictDoUpdate({ target: userSettings.oxyUserId, set: values });
  };
  // The advisory lock is transaction-scoped, so a visibility change needs one.
  if ('privacyProfileVisibility' in values) await db.transaction(write);
  else await write(db);

  const record = await loadUserSettings(oxyUserId, db);
  if (!record) {
    throw new Error(`[userSettings] row for ${oxyUserId} was not readable after update`);
  }
  return record;
}

/**
 * `channel_account.sign_posts` for several accounts in ONE narrow query — the
 * writer-disclosure batch path.
 *
 * Not a full settings read: this sits on feed hydration, which asks about every
 * channel on a page at once. Two columns and one query is what keeps an
 * ordinary page of posts costing nothing for this.
 *
 * A NULL is a real answer — the column is NULL for an account that is not a
 * channel — so the raw value crosses this boundary rather than a boolean. The
 * consent decision itself belongs to `services/accounts/channelWriterDisclosure.ts`,
 * which is the one place allowed to turn a stored value into "name this
 * person"; splitting that across two modules is how the two surfaces that ask
 * it end up disagreeing.
 */
export async function loadChannelSignPostsByIds(
  oxyUserIds: readonly string[],
  db: DatabaseOrTransaction = getDb(),
): Promise<Map<string, boolean | null>> {
  if (oxyUserIds.length === 0) return new Map();
  const rows = await db
    .select({
      oxyUserId: userSettings.oxyUserId,
      signPosts: userSettings.channelAccountSignPosts,
    })
    .from(userSettings)
    .where(inArray(userSettings.oxyUserId, [...oxyUserIds]));
  return new Map(rows.map((row) => [row.oxyUserId, row.signPosts]));
}

/**
 * The layout an account's owner chose for its page, in one narrow read — the
 * public profile page's head and first frame ask it on every render (cached
 * there). `undefined` when they never chose or have no settings row: the page
 * then takes `defaultProfileLayout` (`standard`, a former channel's `publication`).
 */
export async function loadStoredProfileLayout(
  oxyUserId: string,
  db: DatabaseOrTransaction = getDb(),
): Promise<ProfileLayout | undefined> {
  const [row] = await db
    .select({ profileLayout: userSettings.profileLayout })
    .from(userSettings)
    .where(eq(userSettings.oxyUserId, oxyUserId))
    .limit(1);
  return row?.profileLayout ?? undefined;
}

/**
 * The accounts among `oxyUserIds` that turned off `privacy.showOnlineStatus`.
 * No row reads as shown, the column's default.
 */
export async function accountsHidingOnlineStatus(
  oxyUserIds: readonly string[],
): Promise<Set<string>> {
  if (oxyUserIds.length === 0) return new Set();
  const rows = await getDb()
    .select({ oxyUserId: userSettings.oxyUserId })
    .from(userSettings)
    .where(
      and(
        inArray(userSettings.oxyUserId, [...oxyUserIds]),
        eq(userSettings.privacyShowOnlineStatus, false),
      ),
    );
  return new Set(rows.map((row) => row.oxyUserId));
}
