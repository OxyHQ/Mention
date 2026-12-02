import { FREE_POST_EDIT_MINUTES, PLUS_POST_EDIT_MINUTES } from '@mention/shared-types/post';
import { canUseMentionPlus } from '../../accounts/mentionPlusFeatures';
import type { RequestSafetyContext } from '../../../utils/safetyRequester';

export async function postEditWindowMinutes(req: RequestSafetyContext): Promise<number> {
  return (await canUseMentionPlus(req)) ? PLUS_POST_EDIT_MINUTES : FREE_POST_EDIT_MINUTES;
}
