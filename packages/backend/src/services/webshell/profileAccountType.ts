import { logger } from '../../utils/logger';
import { readAppProfile } from '../accounts/oxyAppProfiles';
import { isFederatedProfile, type OxyProfileData } from './webShellRenderer';

/**
 * A profile with the account type Oxy gives it for Mention, for the schema.org
 * type of its page (`Person` or `Organization`, `schemaOrgProfileType`).
 *
 * The public profile the page is drawn from (`GET /profiles/username/:username`)
 * already shows Mention's own display name, avatar, bio and links
 * (Oxy lays the calling application's override over it); it does not say what
 * kind of account it is. That is `accountType`, an answer of the per-application
 * profile read, so one more Oxy read, made once with the profile (the shell
 * caches the pair) and never for a remote account, which has no override and is
 * always a `Person` (a bridge declares everyone it mirrors a bot).
 *
 * FAIL-OPEN: the type is descriptive. When Oxy cannot say, the page keeps the
 * account's `kind` to decide, exactly as it did before.
 */
export async function withAccountType(profile: OxyProfileData): Promise<OxyProfileData> {
  if (!profile.id || isFederatedProfile(profile)) return profile;
  try {
    const { accountType } = await readAppProfile(profile.id);
    return { ...profile, accountType };
  } catch (error) {
    logger.debug('[webShell] Account type unavailable; the profile keeps its kind', {
      reason: error instanceof Error ? error.message : String(error),
    });
    return profile;
  }
}
