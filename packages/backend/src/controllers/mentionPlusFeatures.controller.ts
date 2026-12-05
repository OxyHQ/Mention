import {
  FREE_POST_EDIT_MINUTES,
  PLUS_POST_EDIT_MINUTES,
  type MentionPlusFeatures,
} from '@mention/shared-types/post';
import type { OxyAuthRequest } from '@oxy.so/core/server';
import type { Response } from 'express';
import { config } from '../config';
import {
  canUseMentionPlus,
  isOfficialSchedulingAccount,
  mentionPlusEnforced,
} from '../services/accounts/mentionPlusFeatures';

export async function getMentionPlusFeatures(req: OxyAuthRequest, res: Response): Promise<void> {
  const enforced = mentionPlusEnforced();
  const hasPlus = await canUseMentionPlus(req);
  const features: MentionPlusFeatures = {
    accountId: req.user?.id ?? null,
    enforced,
    goldCheckEnabled: config.goldReputationCheckEnabled,
    hasPlus,
    canSchedule: !enforced || hasPlus || isOfficialSchedulingAccount(req),
    editWindowMinutes: hasPlus ? PLUS_POST_EDIT_MINUTES : FREE_POST_EDIT_MINUTES,
  };
  res.set('Cache-Control', 'private, no-store').json(features);
}
