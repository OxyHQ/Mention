import { isFollowingFeedSort } from '@mention/shared-types/feed';
import { isProfileLayout, type ProfileLayout } from '@mention/shared-types/profileUrls';
import { Router, type Response } from 'express';
import type { ProfileMedia } from '../db/userProfile/userSettingsRecord';
import { deleteUserBehavior } from '../db/userProfile/userBehaviorRepository';
import { and, desc, eq } from 'drizzle-orm';
import { posts } from '../db/schema/posts';
import { findPostRecords } from '../db/posts/postRepository';
import { chronoOrderBy } from '../mtn/feed/CursorBuilder';
import { type ChronoAnchor, chronoKeyset } from '../utils/chronoCursor';

/** Posts assembled per page while streaming a user's data export. */
const EXPORT_PAGE_SIZE = 200;
import { getDb } from '../db/postgres';
import { bookmarks, likes } from '../db/schema/engagement';
// Block and Restrict routes removed - frontend should use Oxy services directly
import type { AccountKind } from '@oxy.so/contracts';
import {
  requireOxyAuth as requireAuth,
  type OxyAuthRequest as AuthRequest,
} from '@oxy.so/core/server';
import { buildSettingsResponseForViewer } from '../utils/userSettings';
import {
  UnknownSettingsPathError,
  completeWelcome,
  setInterestTag,
  ensureUserSettings,
  loadUserSettings,
  updateUserSettings,
} from '../db/userProfile/userSettingsRepository';
import { callerAccountAccess, ensureProfileMediaPublic } from '../utils/oxyHelpers';
import {
  assertCanPublishAsAccount,
  PublishAsAccessError,
} from '../services/accounts/publishAsAccount';
import { canViewProfileDesign } from '../utils/privacyHelpers';
import { qualityExportRecords } from '../services/quality/store/exportRecords';
import { sendErrorResponse, sendSuccessResponse, validateRequired } from '../utils/apiHelpers';
import { getRequiredOxyUserId as getAuthenticatedUserId } from '@oxy.so/core/server';
import type { TrackSummary, PodcastSummary } from '@syra.fm/sdk';
import {
  EXTERNAL_EMBED_SOURCES,
  type EmbedPlayerSource,
  canonicalizeLanguageTag,
} from '@mention/shared-types';
import { syraClient } from '../utils/syraPodcast';
import { federateAsResolvedActor } from '../connectors/outboundFederation';
import { operatedAccountSettingsRateLimiter } from '../middleware/security';
import { logger } from '../utils/logger';
import { removePersonFromTrends } from '../services/trending/trendPeopleRemoval';
import { isExcludedUserTopic } from '../services/topics/excludedUserTopics';
import { queueProfileForIndexNow } from '../services/webshell/indexNow';
import { scheduleAuthorPostPagePurge } from '../services/webshell/postPageEdgePurge';

const router = Router();

/** What a `profileLayout` in a request body is refused with. */
const PROFILE_LAYOUT_ERROR = "profileLayout must be 'standard', 'publication' or null";
/** A `profileLayout` that is neither a layout nor `null`. */
const INVALID_PROFILE_LAYOUT = Symbol('invalid profileLayout');

/**
 * A `profileLayout` from a request body as it is written: a layout, `null` (back
 * to the kind's default), or {@link INVALID_PROFILE_LAYOUT}.
 */
function profileLayoutWrite(value: unknown): ProfileLayout | null | typeof INVALID_PROFILE_LAYOUT {
  if (value === null) return null;
  return isProfileLayout(value) ? value : INVALID_PROFILE_LAYOUT;
}

/**
 * What a banner field of the request writes: the file id to set, `''` to remove
 * the banner (an empty string or `null`), or `undefined` to leave it alone.
 */
function readBannerFileId(value: unknown): string | undefined {
  if (value === null) return '';
  return typeof value === 'string' ? value.trim() : undefined;
}

/**
 * The public Syra preview is a fixed 30-second clip. A profile song's start
 * offset is clamped so the whole window stays inside the track.
 */
const PROFILE_MEDIA_PREVIEW_WINDOW_SEC = 30;

/**
 * Profile Settings API
 * All routes require authentication
 */

// Apply auth middleware to all routes
router.use(requireAuth);

/**
 * GET /api/profile/settings/me
 * Get current user's settings
 */
router.get('/settings/me', async (req: AuthRequest, res: Response) => {
  try {
    const oxyUserId = getAuthenticatedUserId(req);
    const doc = await ensureUserSettings(oxyUserId);
    return sendSuccessResponse(res, 200, doc);
  } catch (err) {
    logger.error('[ProfileSettings] Error fetching my settings:', {
      userId: req.user?.id,
      error: err,
    });
    return sendErrorResponse(res, 500, 'Internal Server Error', 'Failed to fetch settings');
  }
});

// Account-local ranking input. Oxy remains authoritative for catalogue follows.
router.put('/settings/interests', async (req: AuthRequest, res: Response) => {
  const { slug, enabled } = req.body ?? {};
  if (
    typeof slug !== 'string' ||
    !slug.trim() ||
    slug.length > 128 ||
    typeof enabled !== 'boolean'
  ) {
    return sendErrorResponse(res, 400, 'Bad Request', 'Expected a topic slug and enabled flag');
  }
  // An excluded topic is never kept against an account (see `excludedUserTopics`).
  // Turning one off is still answered, so a stale chip can be cleared.
  if (enabled && isExcludedUserTopic(slug)) {
    return sendErrorResponse(res, 400, 'Bad Request', 'This topic cannot be selected');
  }
  await setInterestTag(getAuthenticatedUserId(req), slug.trim().toLowerCase(), enabled);
  return sendSuccessResponse(res, 200, { enabled });
});

/**
 * POST /api/profile/settings/welcome
 * Record that the viewer finished or skipped the first-run `/welcome` flow.
 * Idempotent: the first stamp is kept.
 */
router.post('/settings/welcome', async (req: AuthRequest, res: Response) => {
  try {
    const welcomeCompletedAt = await completeWelcome(getAuthenticatedUserId(req));
    return sendSuccessResponse(res, 200, { welcomeCompletedAt });
  } catch (err) {
    logger.error('[ProfileSettings] Error completing welcome:', {
      userId: req.user?.id,
      error: err,
    });
    return sendErrorResponse(res, 500, 'Internal Server Error', 'Failed to complete welcome');
  }
});

/**
 * GET /api/profile/settings/:userId
 * Get settings by oxy user id
 */
router.get('/settings/:userId', async (req: AuthRequest, res: Response) => {
  try {
    const userId = req.params.userId as string;
    const viewerUserId = getAuthenticatedUserId(req);

    const validationError = validateRequired(userId, 'userId');
    if (validationError) {
      return sendErrorResponse(res, 400, 'Bad Request', validationError);
    }

    const doc =
      userId === viewerUserId ? await ensureUserSettings(userId) : await loadUserSettings(userId);

    // This route serves the SAME profile-design DTO as `GET /profile/design/:userId`,
    // so it applies the SAME visibility rule. Without it a private profile's
    // banner, appearance, customization and pinned profile media were readable
    // here by any authenticated account, while the design route withheld them.
    const canViewDesign = await canViewProfileDesign(
      userId,
      viewerUserId,
      doc?.privacy?.profileVisibility,
    );

    return sendSuccessResponse(
      res,
      200,
      buildSettingsResponseForViewer(doc, userId, viewerUserId, {
        canViewProfileDesign: canViewDesign,
      }),
    );
  } catch (err) {
    logger.error('[ProfileSettings] Error fetching user settings:', {
      userId: req.user?.id,
      targetUserId: req.params.userId,
      error: err,
    });
    return sendErrorResponse(res, 500, 'Internal Server Error', 'Failed to fetch settings');
  }
});

/**
 * GET /api/profile/settings/:userId/channel — the byline setting of a channel the
 * caller OPERATES.
 *
 * The READ half of the route below, and a SEPARATE endpoint from
 * `GET /settings/:userId` on purpose. That route answers a VIEWER's question
 * ("what may I see of this profile's design?") and a channel is never its own
 * viewer — `isDelegatedActAsEligibleKind` refuses `channel`, so no session can ever be
 * minted whose subject is one, so `targetUserId === viewerUserId` is unreachable
 * for a channel and the response is always the public profile-design DTO. That
 * DTO has no `channel` key, so reading `signPosts` back off it yielded `undefined`
 * — an operator who turned the toggle ON found it OFF on their next visit while
 * the stored value, and every post's byline, said otherwise.
 *
 * Answering it here rather than widening that DTO keeps the viewer-facing payload
 * exactly as it was: this field decides whether a human's authorship is disclosed,
 * so it is served only to the people who may CHANGE it, gated unconditionally
 * rather than behind a condition a later edit could fall past.
 *
 * Authorization is deliberately the SAME gate, with the same `channel`-kind
 * precondition, as the write below — whoever may configure how a channel signs is
 * whoever may read how it signs. Asymmetry between the two is what produced the
 * bug it fixes.
 */
router.get(
  '/settings/:userId/channel',
  operatedAccountSettingsRateLimiter,
  async (req: AuthRequest, res: Response) => {
    const targetUserId = req.params.userId as string;
    try {
      const callerId = getAuthenticatedUserId(req);

      const validationError = validateRequired(targetUserId, 'userId');
      if (validationError) {
        return sendErrorResponse(res, 400, 'Bad Request', validationError);
      }

      let authorKind: AccountKind | null;
      try {
        ({ authorKind } = await assertCanPublishAsAccount({
          publishAsOxyUserId: targetUserId,
          callerId,
          accountAccess: callerAccountAccess(req),
        }));
      } catch (error) {
        if (error instanceof PublishAsAccessError) {
          return sendErrorResponse(res, error.status, 'Forbidden', error.message);
        }
        throw error;
      }
      if (authorKind !== 'channel') {
        return sendErrorResponse(res, 400, 'Bad Request', 'That account cannot be published as');
      }

      const settings = await loadUserSettings(targetUserId);

      // `=== true` rather than a truthiness test, and the same read the write half
      // answers with: a channel with no settings row yet has never opted in, and a
      // truthy non-boolean that reached the column outside the schema (a migration,
      // a manual repair) must not read as consent to name a writer.
      return sendSuccessResponse(res, 200, {
        channel: { signPosts: settings?.channelAccount?.signPosts === true },
        // The layout its owner chose for the channel's page, `null` when none was
        // (the page then takes the kind's default, a publication).
        profileLayout: settings?.profileLayout ?? null,
      });
    } catch (err) {
      logger.error('[ProfileSettings] Error fetching operated account settings:', {
        userId: req.user?.id,
        targetUserId,
        error: err,
      });
      return sendErrorResponse(res, 500, 'Internal Server Error', 'Failed to fetch settings');
    }
  },
);

/**
 * PUT /api/profile/settings/:userId — settings of an account the caller OPERATES.
 *
 * A channel account has no login, so nobody can ever authenticate AS one and use
 * `PUT /settings` below: without this route its settings are unreachable and the
 * `signPosts` toggle is a control that writes nowhere. That is the whole reason
 * the route takes an id at all.
 *
 * It is deliberately NOT a general "write someone else's settings" endpoint. The
 * body accepts exactly two fields — `channel.signPosts` (a channel only) and
 * `profileLayout` (how the operated account's page is laid out, `null` back to
 * the kind's default) — and authorization is `assertCanPublishAsAccount`
 * — the same gate the publish path uses, which answers "may this person act for
 * that account" out of Oxy's account graph rather than a Mention-side copy. Using
 * the same gate is what keeps the two answers from drifting: whoever may publish
 * as the channel is whoever may configure how it signs.
 */
router.put(
  '/settings/:userId',
  operatedAccountSettingsRateLimiter,
  async (req: AuthRequest, res: Response) => {
    const targetUserId = req.params.userId as string;
    try {
      const callerId = getAuthenticatedUserId(req);

      const validationError = validateRequired(targetUserId, 'userId');
      if (validationError) {
        return sendErrorResponse(res, 400, 'Bad Request', validationError);
      }

      const body = req.body as
        | { channel?: { signPosts?: unknown }; profileLayout?: unknown }
        | undefined;
      const signPosts = body?.channel?.signPosts;
      const hasSignPosts = signPosts !== undefined;
      const hasLayout = body?.profileLayout !== undefined;
      if (!hasSignPosts && !hasLayout) {
        return sendErrorResponse(
          res,
          400,
          'Bad Request',
          'Send channel.signPosts or profileLayout',
        );
      }
      // Strictly boolean: this decides whether the human who wrote a post is
      // disclosed, so a truthy non-boolean (`"false"` from a form, `1`) must not
      // read as consent to disclose.
      if (hasSignPosts && typeof signPosts !== 'boolean') {
        return sendErrorResponse(res, 400, 'Bad Request', 'channel.signPosts must be a boolean');
      }
      const layout = hasLayout ? profileLayoutWrite(body?.profileLayout) : undefined;
      if (layout === INVALID_PROFILE_LAYOUT) {
        return sendErrorResponse(res, 400, 'Bad Request', PROFILE_LAYOUT_ERROR);
      }

      let authorKind: AccountKind | null;
      try {
        ({ authorKind } = await assertCanPublishAsAccount({
          publishAsOxyUserId: targetUserId,
          callerId,
          accountAccess: callerAccountAccess(req),
        }));
      } catch (error) {
        if (error instanceof PublishAsAccessError) {
          return sendErrorResponse(res, error.status, 'Forbidden', error.message);
        }
        throw error;
      }
      // The gate admits every account the caller may act for — a channel, and also
      // an organization / project / bot. `channel.signPosts` means something on
      // exactly one of those: it decides whether a CHANNEL discloses the human who
      // wrote a post, and `PostHydrationService` reads it only for a `kind:
      // 'channel'` author. So the kind the gate resolved is checked here, which
      // also covers the target being the CALLER'S OWN account (the gate answers
      // that one without resolving anything, so `authorKind` is `null`) — writing
      // the field onto a personal settings row would be storing a control that
      // nothing reads.
      //
      // `profileLayout` is the page of ANY account the caller operates (a channel,
      // an organization, a project…), so it needs only a resolved kind: `null`
      // means the target is the caller's own account, whose layout goes through
      // `PUT /settings` like the rest of their own settings.
      if (authorKind === null || (hasSignPosts && authorKind !== 'channel')) {
        return sendErrorResponse(res, 400, 'Bad Request', 'That account cannot be published as');
      }

      // WIRE `channel`, STORAGE `channelAccount`, and the two are deliberately
      // not renamed into agreement here. `channel.signPosts` is what the client
      // sends and reads (`frontend/services/channelAccountService.ts`), so it is
      // an API contract; `channelAccount.signPosts` is the settings path this
      // repository maps to the `channel_account_sign_posts` column, named apart
      // from the retired `channels` table it used to live beside. Renaming
      // either side to match the other would be a breaking change to the half
      // that is not broken.
      const set: Record<string, unknown> = {};
      const unset: Record<string, ''> = {};
      if (hasSignPosts) set['channelAccount.signPosts'] = signPosts;
      if (layout === null) unset.profileLayout = '';
      else if (layout !== undefined) set.profileLayout = layout;
      const record = await updateUserSettings(targetUserId, { set, unset });
      queueProfileForIndexNow(targetUserId);

      return sendSuccessResponse(res, 200, {
        // Only a channel has a byline; another kind's answer carries none.
        ...(authorKind === 'channel'
          ? { channel: { signPosts: record.channelAccount?.signPosts === true } }
          : {}),
        profileLayout: record.profileLayout ?? null,
      });
    } catch (err) {
      logger.error('[ProfileSettings] Error updating operated account settings:', {
        userId: req.user?.id,
        targetUserId,
        error: err,
      });
      return sendErrorResponse(res, 500, 'Internal Server Error', 'Failed to update settings');
    }
  },
);

/**
 * PUT /api/profile/settings
 * Update current user's settings
 */
router.put('/settings', async (req: AuthRequest, res: Response) => {
  try {
    const oxyUserId = getAuthenticatedUserId(req);
    const {
      appearance,
      profileHeaderImage,
      profileHeaderImageDark,
      privacy,
      profileMedia,
      interests,
      feedSettings,
      notificationPreferences,
      externalEmbeds,
      fediversePreferredLanguage,
      profileLayout,
    } = req.body || {};

    // Dot-notation leaf paths mapped to the value to store. The values are
    // deliberately heterogeneous (scalars, arrays, sub-documents) and are only
    // ever handed to `$set`, never read back here.
    const update: Record<string, unknown> = {};
    const unset: Record<string, ''> = {};
    // The Oxy file ids newly set as the profile banners (if any), light and dark.
    // Captured here so we can promote them to public AFTER the settings persist —
    // profile banners are public-facing media that an anonymous <img> must be able
    // to load.
    const newBannerFileIds: string[] = [];
    // Whether this request changed the profile banner (set OR cleared). The banner
    // is a Mention-owned ActivityPub actor field (`image`), so a change must
    // rebroadcast the actor to remote followers (see below).
    let bannerChanged = false;

    // Dot-notation, same safe pattern as `profileMedia`/`externalEmbeds` below:
    // each field is set at its own leaf path, so a partial `appearance` payload only
    // touches the fields present in the request and leaves every other appearance
    // field untouched. The profile colour is not one of them: it is the Oxy account
    // colour (`users.color`), written to Oxy and gated there.
    if (appearance) {
      if (appearance.themeMode && ['light', 'dark', 'system'].includes(appearance.themeMode)) {
        update['appearance.themeMode'] = appearance.themeMode;
      }
      if (['default', 'more', 'muchMore', 'all'].includes(appearance.postTextExpand)) {
        update['appearance.postTextExpand'] = appearance.postTextExpand;
      }
      if (['openPost', 'expandInline'].includes(appearance.postReadMoreAction)) {
        update['appearance.postReadMoreAction'] = appearance.postReadMoreAction;
      }
      if (typeof appearance.collapseLongBio === 'boolean') {
        update['appearance.collapseLongBio'] = appearance.collapseLongBio;
      }
      // `goldReputationCheck` is the deprecated name older clients still send.
      const goldEthosCheck = appearance.goldEthosCheck ?? appearance.goldReputationCheck;
      if (typeof goldEthosCheck === 'boolean') {
        update['appearance.goldEthosCheck'] = goldEthosCheck;
      }
    }

    // A banner field is a file id to set, or an empty string / null to remove.
    const bannerFileId = readBannerFileId(profileHeaderImage);
    if (bannerFileId !== undefined) {
      if (bannerFileId) {
        update.profileHeaderImage = bannerFileId;
        newBannerFileIds.push(bannerFileId);
      } else {
        unset.profileHeaderImage = '';
      }
      bannerChanged = true;
    }

    // The banner dark mode shows. It is Mention's alone: ActivityPub's actor `image`
    // stays the light banner, so changing it rebroadcasts nothing.
    const darkBannerFileId = readBannerFileId(profileHeaderImageDark);
    if (darkBannerFileId !== undefined) {
      if (darkBannerFileId) {
        update.profileHeaderImageDark = darkBannerFileId;
        newBannerFileIds.push(darkBannerFileId);
      } else {
        unset.profileHeaderImageDark = '';
      }
    }

    // Profile media: an Instagram-style pinned Syra song OR podcast show
    // (mutually exclusive — one field, one value, so setting either type
    // automatically replaces the other). The client sends only an untrusted
    // reference: `{ type:'song', syraTrackId, startSec }`, `{ type:'podcast',
    // syraPodcastId }`, or `null` to clear. We NEVER persist client-supplied
    // metadata: the canonical title/artist/artwork and preview/show URL are
    // resolved server-side from the Syra catalog via @syra.fm/sdk; a song is
    // additionally rejected unless it exposes a public preview.
    if (profileMedia === null) {
      unset['profileCustomization.profileMedia'] = '';
    } else if (profileMedia && typeof profileMedia === 'object' && !Array.isArray(profileMedia)) {
      if (profileMedia.type === 'song') {
        const syraTrackId =
          typeof profileMedia.syraTrackId === 'string' ? profileMedia.syraTrackId.trim() : '';
        if (!syraTrackId) {
          return sendErrorResponse(res, 400, 'Bad Request', 'profileMedia.syraTrackId is required');
        }

        const requestedStartSec =
          typeof profileMedia.startSec === 'number' && Number.isFinite(profileMedia.startSec)
            ? Math.max(0, Math.trunc(profileMedia.startSec))
            : 0;

        let track: TrackSummary;
        try {
          track = await syraClient.getTrack(syraTrackId);
        } catch (err) {
          logger.warn('[ProfileSettings] Failed to resolve Syra track for profile media:', {
            userId: oxyUserId,
            syraTrackId,
            error: err,
          });
          return sendErrorResponse(res, 400, 'Bad Request', 'Unable to resolve the selected song');
        }

        if (track.previewAvailable !== true) {
          return sendErrorResponse(
            res,
            400,
            'Bad Request',
            'The selected song does not have a public preview',
          );
        }

        // Clamp the start offset to [0, max(0, duration - 30)] so the full 30s
        // preview window always stays inside the track.
        const maxStartSec = Math.max(
          0,
          Math.trunc(track.duration) - PROFILE_MEDIA_PREVIEW_WINDOW_SEC,
        );
        const clampedStartSec = Math.min(requestedStartSec, maxStartSec);

        update['profileCustomization.profileMedia'] = {
          type: 'song',
          syraTrackId,
          title: track.title,
          artist: track.artistName,
          artworkUrl: syraClient.artworkUrl(track),
          previewUrl: syraClient.previewUrl(syraTrackId, clampedStartSec),
          startSec: clampedStartSec,
          durationSec: track.duration,
        } satisfies ProfileMedia;
      } else if (profileMedia.type === 'podcast') {
        const syraPodcastId =
          typeof profileMedia.syraPodcastId === 'string' ? profileMedia.syraPodcastId.trim() : '';
        if (!syraPodcastId) {
          return sendErrorResponse(
            res,
            400,
            'Bad Request',
            'profileMedia.syraPodcastId is required',
          );
        }

        let show: PodcastSummary;
        try {
          show = await syraClient.getPodcast(syraPodcastId);
        } catch (err) {
          logger.warn('[ProfileSettings] Failed to resolve Syra podcast for profile media:', {
            userId: oxyUserId,
            syraPodcastId,
            error: err,
          });
          return sendErrorResponse(
            res,
            400,
            'Bad Request',
            'Unable to resolve the selected podcast',
          );
        }

        update['profileCustomization.profileMedia'] = {
          type: 'podcast',
          syraPodcastId,
          title: show.title,
          author: show.author,
          artworkUrl: syraClient.podcastArtworkUrl(show),
          showUrl: syraClient.podcastUrl(syraPodcastId),
        } satisfies ProfileMedia;
      } else {
        return sendErrorResponse(
          res,
          400,
          'Bad Request',
          'profileMedia.type must be "song" or "podcast"',
        );
      }
    }

    if (privacy) {
      const privacyFields = [
        'profileVisibility',
        'showContactInfo',
        'allowTags',
        'allowMentions',
        'showOnlineStatus',
        'showLikes',
        'hideLikeCounts',
        'hideShareCounts',
        'hideReplyCounts',
        'hideSaveCounts',
        'showSensitiveContent',
        'searchEngineIndexing',
        'showInTrends',
        'hideBoostedPosts',
        'allowBoostsFromOthers',
      ] as const;

      privacyFields.forEach((field) => {
        if (typeof privacy[field] === 'boolean') {
          update[`privacy.${field}`] = privacy[field];
        }
      });

      if (
        privacy.profileVisibility &&
        ['public', 'private', 'followers_only'].includes(privacy.profileVisibility)
      ) {
        update['privacy.profileVisibility'] = privacy.profileVisibility;
      }
      // ELEMENTS filtered, not just the container — the same thing
      // `interests.tags` does a dozen lines below, and the reason it does it.
      // Both of these land in a `text[]` column, and `privacy.hiddenWords` is
      // then read by `services/moderation/safety/muteWordMatcher.ts` on EVERY feed page
      // this viewer loads: one non-string element accepted here is not a single
      // bad request, it is a stored value that breaks that viewer's feed until
      // somebody notices and rewrites the row.
      if (Array.isArray(privacy.hiddenWords)) {
        update['privacy.hiddenWords'] = privacy.hiddenWords.filter(
          (word: unknown): word is string => typeof word === 'string',
        );
      }
      if (Array.isArray(privacy.restrictedUsers)) {
        update['privacy.restrictedUsers'] = privacy.restrictedUsers.filter(
          (id: unknown): id is string => typeof id === 'string',
        );
      }
    }

    if (interests) {
      if (interests.tags === null || interests.tags === undefined) {
        // Allow clearing interests
        update['interests.tags'] = [];
      } else if (Array.isArray(interests.tags)) {
        // Validate that all tags are strings
        const validTags = interests.tags.filter(
          (tag: unknown): tag is string => typeof tag === 'string',
        );
        update['interests.tags'] = validTags;
      }
    }

    if (feedSettings) {
      if (feedSettings.following !== undefined) {
        if (!isFollowingFeedSort(feedSettings.following?.sort)) {
          return sendErrorResponse(
            res,
            400,
            'Bad Request',
            'feedSettings.following.sort must be chronological or relevance',
          );
        }
        update['feedSettings.following.sort'] = feedSettings.following.sort;
      }
      // Validate and set diversity settings
      if (feedSettings.diversity) {
        if (typeof feedSettings.diversity.enabled === 'boolean') {
          update['feedSettings.diversity.enabled'] = feedSettings.diversity.enabled;
        }
        if (typeof feedSettings.diversity.sameAuthorPenalty === 'number') {
          const penalty = Math.max(0.5, Math.min(1.0, feedSettings.diversity.sameAuthorPenalty));
          update['feedSettings.diversity.sameAuthorPenalty'] = penalty;
        }
        if (typeof feedSettings.diversity.sameTopicPenalty === 'number') {
          const penalty = Math.max(0.5, Math.min(1.0, feedSettings.diversity.sameTopicPenalty));
          update['feedSettings.diversity.sameTopicPenalty'] = penalty;
        }
        if (typeof feedSettings.diversity.maxConsecutiveSameAuthor === 'number') {
          const maxConsecutive = Math.max(
            1,
            Math.min(10, Math.round(feedSettings.diversity.maxConsecutiveSameAuthor)),
          );
          update['feedSettings.diversity.maxConsecutiveSameAuthor'] = maxConsecutive;
        } else if (feedSettings.diversity.maxConsecutiveSameAuthor === null) {
          unset['feedSettings.diversity.maxConsecutiveSameAuthor'] = '';
        }
      }

      // Validate and set recency settings
      if (feedSettings.recency) {
        if (typeof feedSettings.recency.halfLifeHours === 'number') {
          const halfLife = Math.max(6, Math.min(72, feedSettings.recency.halfLifeHours));
          update['feedSettings.recency.halfLifeHours'] = halfLife;
        }
        if (typeof feedSettings.recency.maxAgeHours === 'number') {
          const maxAge = Math.max(24, Math.min(336, feedSettings.recency.maxAgeHours));
          update['feedSettings.recency.maxAgeHours'] = maxAge;
        }
      }

      // Validate and set quality settings
      if (feedSettings.quality) {
        if (typeof feedSettings.quality.boostHighQuality === 'boolean') {
          update['feedSettings.quality.boostHighQuality'] = feedSettings.quality.boostHighQuality;
        }
        if (typeof feedSettings.quality.minEngagementRate === 'number') {
          const minRate = Math.max(0, Math.min(1, feedSettings.quality.minEngagementRate));
          update['feedSettings.quality.minEngagementRate'] = minRate;
        } else if (feedSettings.quality.minEngagementRate === null) {
          unset['feedSettings.quality.minEngagementRate'] = '';
        }
      }
    }

    if (notificationPreferences) {
      const boolFields = [
        'pushEnabled',
        'likes',
        'boosts',
        'follows',
        'mentions',
        'replies',
        'quotes',
      ] as const;

      boolFields.forEach((field) => {
        if (typeof notificationPreferences[field] === 'boolean') {
          update[`notificationPreferences.${field}`] = notificationPreferences[field];
        }
      });
    }

    // Per-provider external-embed preferences (tri-state: 'show' | 'hide';
    // omitting/clearing a key falls back to "ask on first play"). Each key is
    // validated against the canonical EXTERNAL_EMBED_SOURCES whitelist so the
    // client can never write an arbitrary field: 'show'/'hide' set the dotted
    // path, null unsets it, anything else is ignored silently.
    if (externalEmbeds && typeof externalEmbeds === 'object' && !Array.isArray(externalEmbeds)) {
      const embeds = externalEmbeds as Record<string, unknown>;
      for (const key of Object.keys(embeds)) {
        if (!(EXTERNAL_EMBED_SOURCES as readonly string[]).includes(key)) continue;
        const source = key as EmbedPlayerSource;
        const value = embeds[source];
        if (value === 'show' || value === 'hide') {
          update[`externalEmbeds.${source}`] = value;
        } else if (value === null) {
          unset[`externalEmbeds.${source}`] = '';
        }
      }
    }

    // Global default "primary" post language (Mention-owned; NOT an Oxy identity
    // field). Seeds the composer's default primary variant client-side; a post's
    // actual primary is still per-post `content.variants[0]`. Canonicalized to a
    // BCP-47 tag on write via the shared language module — an invalid /
    // uncanonicalizable value is REJECTED (400) rather than stored as garbage.
    // `null` or an empty/whitespace-only string clears the preference (the client
    // then falls back to its own device/account-locale heuristic).
    if (fediversePreferredLanguage !== undefined) {
      if (
        fediversePreferredLanguage === null ||
        (typeof fediversePreferredLanguage === 'string' && fediversePreferredLanguage.trim() === '')
      ) {
        unset.fediversePreferredLanguage = '';
      } else {
        const canonical = canonicalizeLanguageTag(fediversePreferredLanguage);
        if (canonical === null) {
          return sendErrorResponse(
            res,
            400,
            'Bad Request',
            'fediversePreferredLanguage must be a valid BCP-47 language tag',
          );
        }
        update.fediversePreferredLanguage = canonical;
      }
    }

    // How the account's own page is laid out (`standard` | `publication`); `null`
    // goes back to the default for the account's kind. Anything else is refused
    // rather than stored: the page reads the column without re-validating it.
    if (profileLayout !== undefined) {
      const layout = profileLayoutWrite(profileLayout);
      if (layout === INVALID_PROFILE_LAYOUT) {
        return sendErrorResponse(res, 400, 'Bad Request', PROFILE_LAYOUT_ERROR);
      }
      if (layout === null) unset.profileLayout = '';
      else update.profileLayout = layout;
    }

    const operation: { $set?: Record<string, unknown>; $unset?: Record<string, ''> } = {};
    if (Object.keys(update).length > 0) {
      operation.$set = update;
    }
    if (Object.keys(unset).length > 0) {
      operation.$unset = unset;
    }

    // An unregistered dotted path is the caller's error, not a server fault:
    // this route builds its update map from the REQUEST BODY, so an unknown key
    // is the one place `UnknownSettingsPathError` is reachable from outside.
    // Surfacing it as a 400 that names the path is the whole point of the
    // repository throwing rather than silently dropping the write — a 500 with
    // a stack would tell the caller nothing about which key was wrong.
    let doc;
    try {
      doc =
        Object.keys(operation).length > 0
          ? await updateUserSettings(oxyUserId, { set: operation.$set, unset: operation.$unset })
          : await ensureUserSettings(oxyUserId);
    } catch (error) {
      if (error instanceof UnknownSettingsPathError) {
        return sendErrorResponse(res, 400, 'Bad Request', error.message);
      }
      throw error;
    }

    // Turning "Appear in trends" off takes effect now, not at the next batch: the
    // person's rows and the cached responses that could name them go before this
    // returns. Turning it on needs nothing: the next batch can include them.
    if (update['privacy.showInTrends'] === false) {
      await removePersonFromTrends(oxyUserId);
    }

    // Profile banners are public-facing media: an anonymous <img> on a profile
    // page can't send a bearer token, so a private Oxy asset is denied and the
    // banner never renders. Promote the newly set banner asset to public using
    // the owner's own session token (Oxy's visibility route requires it). This
    // mirrors how Oxy auto-publishes avatars on PUT /users/me; the banner is a
    // Mention-only field, so Mention owns this promotion. Best-effort: it never
    // throws and never blocks the settings update.
    for (const fileId of new Set(newBannerFileIds)) {
      await ensureProfileMediaPublic(req.accessToken, fileId);
    }

    // Outbound federation: the banner is a Mention-owned ActivityPub actor field
    // (`image`), so changing it (set or cleared) rebroadcasts the FULL actor
    // document as an Update(Person) to remote followers, prompting Mastodon to
    // refresh the cached profile. Fire-and-forget through the connector seam (which
    // applies the fediverseSharing gate); never blocks the settings response. NOTE:
    // Oxy-owned actor fields (displayName / avatar / bio) have NO Mention-side write
    // to hook here — propagating those needs a separate Oxy→Mention signal or a
    // periodic actor re-broadcast (documented follow-up).
    // A profile made private or followers-only hides every post page of this
    // account; the edge must stop serving them now, not after `s-maxage`.
    // The job re-reads the account before sweeping. Never throws.
    const profileVisibility = update['privacy.profileVisibility'];
    if (typeof profileVisibility === 'string' && profileVisibility !== 'public') {
      await scheduleAuthorPostPagePurge(oxyUserId);
    }

    queueProfileForIndexNow(oxyUserId);

    if (bannerChanged) {
      federateAsResolvedActor(oxyUserId, 'actor update', (username) => ({
        kind: 'actor.update',
        actorOxyUserId: oxyUserId,
        actorUsername: username,
      }));
    }

    return sendSuccessResponse(res, 200, doc);
  } catch (err) {
    logger.error('[ProfileSettings] Error updating settings:', {
      userId: req.user?.id,
      error: err,
    });
    return sendErrorResponse(res, 500, 'Internal Server Error', 'Failed to update settings');
  }
});

/**
 * DELETE /api/profile/settings/behavior
 * Reset user behavior/preferences
 */
router.delete('/settings/behavior', async (req: AuthRequest, res: Response) => {
  try {
    const oxyUserId = getAuthenticatedUserId(req);
    const deleted = await deleteUserBehavior(oxyUserId);

    return sendSuccessResponse(
      res,
      200,
      { success: true },
      deleted ? 'Personalization data reset successfully' : 'No personalization data to reset',
    );
  } catch (err) {
    logger.error('[ProfileSettings] Error resetting user behavior:', {
      userId: req.user?.id,
      error: err,
    });
    return sendErrorResponse(
      res,
      500,
      'Internal Server Error',
      'Failed to reset personalization data',
    );
  }
});

/**
 * POST /api/profile/export
 * Export the caller's data as newline-delimited JSON (NDJSON).
 *
 * The export is STREAMED in keyset pages, one record per line, so a power
 * user's entire history is never buffered into a single in-memory JSON blob —
 * the previous implementation loaded every post, bookmark, and like at once,
 * which spikes memory (and can OOM the task) for large accounts. Nothing is
 * truncated: every matching document is emitted.
 *
 * Line shape: `{"type":"meta"|"post"|"bookmark"|"like"|"qualitySignal"|"accountQuality"|"settings","data":<doc>}`.
 * A single `meta` line comes first, then all posts, bookmarks, and likes, then
 * the quality signals and the account's quality note, then the settings document.
 */
router.post('/export', async (req: AuthRequest, res: Response) => {
  const oxyUserId = getAuthenticatedUserId(req);

  res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="mention-export-${oxyUserId}.ndjson"`);

  const writeLine = (type: string, data: unknown): void => {
    res.write(`${JSON.stringify({ type, data })}\n`);
  };

  try {
    writeLine('meta', { exportedAt: new Date().toISOString(), userId: oxyUserId });

    // Paged rather than streamed through a cursor: the export is a bounded
    // walk over one author's posts, and each page is assembled from nine tables,
    // so a keyset page is both the cheapest correct shape and the one that keeps
    // a single reader's memory flat.
    let postCursor: ChronoAnchor | undefined;
    for (;;) {
      const scope = eq(posts.oxyUserId, oxyUserId);
      const page = await findPostRecords(
        postCursor ? and(scope, chronoKeyset(posts, postCursor)) : scope,
        {
          orderBy: chronoOrderBy(),
          limit: EXPORT_PAGE_SIZE,
        },
      );
      for (const post of page) {
        writeLine('post', post);
      }
      if (page.length < EXPORT_PAGE_SIZE) break;
      const last = page[page.length - 1];
      postCursor = { createdAt: last.createdAt, id: last.id };
    }
    // Postgres, like the posts above. These two read the abandoned store until
    // the port reached them, and it had stopped receiving engagement when the
    // command service moved — so this
    // export, the artefact a user downloads to have their own data, would have
    // silently omitted every like and bookmark made after the cutover while
    // still listing their posts. An export that is quietly incomplete is worse
    // than one that fails.
    //
    // Paged rather than streamed through a cursor: postgres.js materialises a
    // result set, so an unbounded select would hold every row of a heavy
    // account in memory at once. The keyset is `(created_at, id)` — `created_at`
    // alone is not unique, since every row written in one transaction shares
    // `transaction_timestamp()`, and a bare `created_at` cursor would then skip
    // or repeat rows at a page boundary.
    // Written out per table rather than looped over `[bookmarks, likes]`: the
    // two are different drizzle table types, and a union of them makes the
    // builder's row type unresolvable (TS7022) — recoverable only with a cast
    // that would erase the column types this export writes verbatim.
    let bookmarkCursor: ChronoAnchor | undefined;
    for (;;) {
      const keyset = bookmarkCursor ? chronoKeyset(bookmarks, bookmarkCursor) : undefined;
      const page: (typeof bookmarks.$inferSelect)[] = await getDb()
        .select()
        .from(bookmarks)
        .where(and(eq(bookmarks.userId, oxyUserId), keyset))
        .orderBy(desc(bookmarks.createdAt), desc(bookmarks.id))
        .limit(EXPORT_PAGE_SIZE);
      for (const row of page) writeLine('bookmark', row);
      if (page.length < EXPORT_PAGE_SIZE) break;
      const last = page[page.length - 1];
      bookmarkCursor = { createdAt: last.createdAt, id: last.id };
    }

    let likeCursor: ChronoAnchor | undefined;
    for (;;) {
      const keyset = likeCursor ? chronoKeyset(likes, likeCursor) : undefined;
      const page: (typeof likes.$inferSelect)[] = await getDb()
        .select()
        .from(likes)
        .where(and(eq(likes.userId, oxyUserId), keyset))
        .orderBy(desc(likes.createdAt), desc(likes.id))
        .limit(EXPORT_PAGE_SIZE);
      for (const row of page) writeLine('like', row);
      if (page.length < EXPORT_PAGE_SIZE) break;
      const last = page[page.length - 1];
      likeCursor = { createdAt: last.createdAt, id: last.id };
    }

    for await (const { type, data } of qualityExportRecords(oxyUserId, EXPORT_PAGE_SIZE)) {
      writeLine(type, data);
    }

    const settings = await loadUserSettings(oxyUserId);
    writeLine('settings', settings ?? null);

    res.end();
  } catch (err) {
    logger.error('[ProfileSettings] Error exporting user data:', {
      userId: req.user?.id,
      error: err,
    });
    if (res.headersSent) {
      // The stream already started, so a JSON error body is no longer possible —
      // destroy the socket so the client sees a failed/incomplete download
      // rather than a silently truncated one it would treat as complete.
      res.destroy(err instanceof Error ? err : new Error('export failed'));
      return;
    }
    return sendErrorResponse(res, 500, 'Internal Server Error', 'Failed to export user data');
  }
});

export default router;
