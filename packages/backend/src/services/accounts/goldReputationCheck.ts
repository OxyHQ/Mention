import { trustScoreSchema } from '@oxy.so/contracts';
import { loadUserSettings } from '../../db/userProfile/userSettingsRepository';
import { getServiceOxyClient } from '../../utils/oxyHelpers';
import { hasMentionPlus } from './mentionPlusAccess';

/** Only expose the color of an existing reputation check. */
export async function showsGoldReputationCheck(accountId: string): Promise<boolean> {
  const settings = await loadUserSettings(accountId);
  if (settings?.appearance?.goldReputationCheck === false) return false;

  const account = await getServiceOxyClient().users.get(accountId);
  const score = trustScoreSchema.safeParse(account.trustScore);
  return account.id === accountId && score.success && score.data === 100
    ? hasMentionPlus({ accountId })
    : false;
}
