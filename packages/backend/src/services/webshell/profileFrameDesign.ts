/**
 * The profile design a profile's first frame draws (`prerenderProfile.ts`):
 * its banners (the light one, and the dark one when it has one), read the way the public profile-design route reads it
 * (`routes/profileDesign.ts`: the settings row through `extractPublicProfileData`),
 * so the frame's cover is the cover the app shows. Only reached for a profile the
 * web shell already decided to publish.
 */
import { loadUserSettings } from '../../db/userProfile/userSettingsRepository';
import { extractPublicProfileData } from '../../utils/userSettings';

export async function loadProfileFrameBanners(
  oxyUserId: string,
): Promise<{ banner?: string; bannerDark?: string }> {
  const settings = await loadUserSettings(oxyUserId);
  const design = extractPublicProfileData(settings, oxyUserId);
  return { banner: design.profileHeaderImage, bannerDark: design.profileHeaderImageDark };
}
