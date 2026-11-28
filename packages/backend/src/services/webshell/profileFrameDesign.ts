/**
 * The profile design a profile's first frame draws (`prerenderProfile.ts`):
 * its banner, read the way the public profile-design route reads it
 * (`routes/profileDesign.ts`: the settings row through `extractPublicProfileData`),
 * so the frame's cover is the cover the app shows. Only reached for a profile the
 * web shell already decided to publish.
 */
import { loadUserSettings } from '../../db/userProfile/userSettingsRepository';
import { extractPublicProfileData } from '../../utils/userSettings';

export async function loadProfileFrameBanner(oxyUserId: string): Promise<string | undefined> {
  const settings = await loadUserSettings(oxyUserId);
  return extractPublicProfileData(settings, oxyUserId).profileHeaderImage;
}
