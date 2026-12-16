import type { UserSettingsRecord } from '../db/userProfile/userSettingsRecord';
import { resolveBannerUrl } from './mediaResolver';

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

/**
 * The public design DTO carries a FINAL, banner-sized URL. It must go through
 * `resolveBannerUrl` and not `resolveMediaRef(...).url`: the latter's `url` is
 * the no-variant ORIGINAL, so the profile screen was rendering the raw upload
 * (megabytes of camera-roll PNG) into a 170px-tall strip.
 */
function resolveProfileHeaderImage(value: unknown): string | undefined {
  const ref = nonEmptyString(value);
  if (!ref) return undefined;

  return resolveBannerUrl(ref);
}

/**
 * Extracts public profile design data from UserSettings document
 */
export function extractPublicProfileData(
  doc: Partial<UserSettingsRecord> | null | undefined,
  userId: string,
) {
  const customization = doc?.profileCustomization || {};

  return {
    oxyUserId: userId,
    profileHeaderImage: resolveProfileHeaderImage(doc?.profileHeaderImage),
    // The banner dark mode shows, resolved as the light one is; absent when the
    // owner set none, which tells the reader to draw the light banner in both schemes.
    profileHeaderImageDark: resolveProfileHeaderImage(doc?.profileHeaderImageDark),
    // Pinned Syra "profile media" (a song OR a podcast show) — already
    // denormalized + verified at save time, so it is public-safe and
    // rendered/played by viewers as-is. Normalize the stored `null` default to
    // `undefined` so the DTO omits it.
    profileMedia: customization.profileMedia ?? undefined,
    // How the page is laid out, as its owner chose; absent = the kind's default.
    profileLayout: doc?.profileLayout ?? undefined,
  };
}

/**
 * The profile-design DTO with every design field suppressed — what a viewer
 * without profile access receives. Sharing this list means a design field added
 * to {@link extractPublicProfileData} cannot be redacted on one profile surface
 * and forgotten on the other.
 */
export function redactedProfileDesign(userId: string) {
  return {
    oxyUserId: userId,
    appearance: undefined,
    profileHeaderImage: undefined,
    profileHeaderImageDark: undefined,
    profileMedia: undefined,
  };
}

/**
 * Returns the appropriate settings payload for a viewer.
 *
 * Full settings documents include private preferences (for example NSFW opt-in
 * and hidden words) and must only be returned to the settings owner. Other
 * authenticated viewers receive the same public-safe profile data used by
 * profile surfaces.
 *
 * `canViewProfileDesign` is REQUIRED, not optional: the design fields are gated
 * on the target's `privacy.profileVisibility`, and a permissive default is
 * exactly how the next call site would silently reopen the bypass this closed.
 * Resolve it with `canViewProfileDesign` from `utils/privacyHelpers` — the same
 * rule `GET /profile/design/:userId` applies.
 */
export function buildSettingsResponseForViewer(
  doc: Partial<UserSettingsRecord> | null | undefined,
  targetUserId: string,
  viewerUserId: string,
  options: { canViewProfileDesign: boolean },
) {
  if (targetUserId === viewerUserId) {
    return doc;
  }

  if (!options.canViewProfileDesign) {
    return redactedProfileDesign(targetUserId);
  }

  return extractPublicProfileData(doc, targetUserId);
}
