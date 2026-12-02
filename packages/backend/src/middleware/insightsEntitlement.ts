import type { OxyAuthRequest } from '@oxy.so/core/server';
import type { RequestHandler } from 'express';
import { config } from '../config';
import { hasMentionPlus } from '../services/accounts/mentionPlusAccess';
import { ApiError } from '../utils/error';
import { declaredActingFor, personActingFor } from '../utils/safetyRequester';

export const requireInsightsEntitlement: RequestHandler = async (request, _response, next) => {
  if (!config.insights.plusRequired) return next();

  const req = request as OxyAuthRequest;
  const accountId = req.user?.id;
  if (!accountId) return next(new ApiError(401, 'Sign in required'));
  const subject = declaredActingFor(req) ?? personActingFor(req, accountId);
  if (subject.accountId !== accountId) return next(new ApiError(403, 'Account access denied'));
  if (config.insights.officialAccountIds.has(accountId)) return next();

  try {
    if (await hasMentionPlus(subject)) return next();
  } catch {
    return next(new ApiError(503, 'Could not verify Mention Plus access. Try again shortly.'));
  }

  return next(new ApiError(403, 'Advanced insights require Mention Plus', 'MENTION_PLUS_REQUIRED'));
};
