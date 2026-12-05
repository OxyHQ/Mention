import type { OxyAuthRequest } from '@oxy.so/core/server';
import type { RequestHandler } from 'express';
import { mentionPlusEnforced, requireMentionPlus } from '../services/accounts/mentionPlusFeatures';
import { ApiError } from '../utils/error';

export const requireInsightsEntitlement: RequestHandler = async (request, _response, next) => {
  if (!mentionPlusEnforced()) return next();

  const req = request as OxyAuthRequest;
  if (!req.user?.id) throw new ApiError(401, 'Sign in required');
  await requireMentionPlus(req, 'Advanced insights require Mention Plus');
  next();
};
