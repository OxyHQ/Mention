import { Router, type Response } from 'express';
import type { ProfileMedia } from '../db/userProfile/userSettingsRecord';
import { loadUserSettings } from '../db/userProfile/userSettingsRepository';
import { extractPublicProfileData, redactedProfileDesign } from '../utils/userSettings';
import { sendErrorResponse, sendSuccessResponse, validateRequired } from '../utils/apiHelpers';
import { canViewProfileDesign, ProfileVisibility } from '../utils/privacyHelpers';
import type { OxyAuthRequest as AuthRequest } from '@oxy.so/core/server';
import { logger } from '../utils/logger';
import type { RemoteProfileStats } from '@mention/shared-types/profile';
import type { ProfileLayout } from '@mention/shared-types/profileUrls';
import { loadPublicProfileFacts } from '../services/accounts/publicProfileFacts';
import { loadPublicEthosTotal } from '../services/accounts/publicEthosTotal';
import { isAccountErased } from '../services/accounts/accountErasure/erasedAccounts';
import { hasStoriesOf, highlightsCountOf } from '../services/stories/highlightCount';

const router = Router();

/**
 * Public Profile Design API
 * Returns only public profile appearance/customization data.
 * No authentication required.
 */

interface PublicProfileDesignResponse {
  oxyUserId: string;
  postsCount?: number;
  boostsCount?: number;
  repliesCount?: number;
  /**
   * Oxy's public Ethos total, beside the counts so the profile's stats
   * arrive together. Omitted when Oxy did not supply a total.
   */
  ethosTotal?: number;
  /** @deprecated The former name of {@link ethosTotal}: served with it until every client reads the new one. */
  reputationTotal?: number;
  /**
   * How many story highlights the account keeps, so a client can hold their row's room from the
   * first frame (each reader may see fewer: `GET /stories/highlights/users/:userId` decides).
   */
  highlightsCount?: number;
  /**
   * Only to the owner reading their own profile, and only when true: they have at least one story,
   * up now or in their archive, which is what a highlight is made from (the row's "New").
   */
  hasStories?: true;
  profileHeaderImage?: string;
  /** The banner dark mode shows; omitted when the owner set none (`profileHeaderImage` then serves both schemes). */
  profileHeaderImageDark?: string;
  profileMedia?: ProfileMedia;
  /**
   * How the profile's page is laid out, as its owner chose; omitted when they
   * never chose (the client resolves the kind's default, `resolveProfileLayout`).
   * Sent to every viewer, a private profile's included: it is how the page is
   * drawn, not what it shows.
   */
  profileLayout?: ProfileLayout;
  privacy?: {
    profileVisibility?: 'public' | 'private' | 'followers_only';
    /**
     * Whether search engines may index this profile and its posts. Public by
     * nature: every page of the profile already says it in its `robots` tag.
     */
    searchEngineIndexing?: boolean;
    /** Whether other people can see this account's likes (drives the Likes tab). */
    showLikes?: boolean;
  };
  /**
   * Present only for a federated account: the origin's own totals and join
   * date, each omitted when unknown. See `remoteProfileStats`.
   */
  remote?: RemoteProfileStats;
}

/**
 * GET /api/profile/design/:userId
 * Get public profile design data for a user
 * Respects privacy settings - only returns data if profile is public or viewer has access
 */
router.get('/:userId', async (req: AuthRequest, res: Response) => {
  try {
    const userId = req.params.userId as string;
    const currentUserId = req.user?.id;

    const validationError = validateRequired(userId, 'userId');
    if (validationError) {
      return sendErrorResponse(res, 400, 'Bad Request', validationError);
    }

    // The reads are independent, so they start together. The profile facts and
    // the Ethos total are only READ ahead of the decisions below: they are awaited — and
    // anything from them sent, or any failure of theirs surfaced — only once the
    // erasure and access checks have passed.
    const factsRead = loadPublicProfileFacts(userId);
    factsRead.catch(() => undefined);
    const ethosRead = loadPublicEthosTotal(userId);
    const highlightsRead = highlightsCountOf(userId);
    highlightsRead.catch(() => undefined);
    // The owner's alone (an expired story is private to its author); failing, the profile still
    // answers, without "New".
    const storiesRead =
      currentUserId !== undefined && currentUserId === userId
        ? hasStoriesOf(userId).catch(() => false)
        : Promise.resolve(false);
    const [erased, doc] = await Promise.all([isAccountErased(userId), loadUserSettings(userId)]);

    // An account Oxy told us was deleted has no profile to describe. Without this
    // the route would answer 200 with default settings and zero counts for it,
    // which is what the issue that introduced erasure saw (OxyHQ/Mention#1169).
    if (erased) {
      return sendErrorResponse(res, 404, 'Not Found', 'Profile not found');
    }

    const profileVisibility = doc?.privacy?.profileVisibility || ProfileVisibility.PUBLIC;

    // The shared profile-design rule (`GET /profile/settings/:userId` applies the
    // same one). A viewer without access still learns the profile IS restricted,
    // so the frontend can render the locked state instead of an empty profile.
    if (!(await canViewProfileDesign(userId, currentUserId, profileVisibility))) {
      return sendSuccessResponse(res, 200, {
        ...redactedProfileDesign(userId),
        ...(doc?.profileLayout ? { profileLayout: doc.profileLayout } : {}),
        privacy: { profileVisibility },
      } satisfies PublicProfileDesignResponse);
    }

    // User has access - return full profile design data with privacy info
    const response = extractPublicProfileData(doc, userId) as PublicProfileDesignResponse;

    const [{ counts, remote }, ethosTotal, highlightsCount, hasStories] = await Promise.all([
      factsRead,
      ethosRead,
      highlightsRead,
      storiesRead,
    ]);

    response.postsCount = counts.postsCount;
    response.boostsCount = counts.boostsCount;
    response.repliesCount = counts.repliesCount;
    if (ethosTotal !== undefined) {
      response.ethosTotal = ethosTotal;
      response.reputationTotal = ethosTotal;
    }
    if (highlightsCount > 0) response.highlightsCount = highlightsCount;
    if (hasStories) response.hasStories = true;
    if (remote) response.remote = remote;

    // Report the same resolved policy used by the access check, including the
    // public default when no settings row exists. Missing client privacy then
    // means unresolved/failed data rather than an implicitly public profile.
    response.privacy = {
      profileVisibility,
      searchEngineIndexing: doc?.privacy?.searchEngineIndexing ?? true,
      showLikes: doc?.privacy?.showLikes ?? false,
    };
    return sendSuccessResponse(res, 200, response);
  } catch (error) {
    logger.error('[ProfileDesign] Error fetching profile design:', {
      userId: req.user?.id,
      targetUserId: req.params.userId,
      error,
    });
    return sendErrorResponse(
      res,
      500,
      'Internal Server Error',
      'Failed to fetch profile design data',
    );
  }
});

export default router;
