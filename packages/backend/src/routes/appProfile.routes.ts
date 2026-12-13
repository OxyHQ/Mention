import { Router, type Response } from 'express';
import type { OxyAuthRequest as AuthRequest } from '@oxy.so/core/server';
import {
  AppProfileError,
  appProfilePatchSchema,
  readAppProfile,
  updateAppProfile,
} from '../services/accounts/oxyAppProfiles';
import { evictCachedUser } from '../services/accounts/cachedUserEviction';
import { sendErrorResponse, sendSuccessResponse } from '../utils/apiHelpers';
import { ApiError } from '../utils/error';
import { logger } from '../utils/logger';
import { ownerActingFor } from '../utils/safetyRequester';
import type { OxyAuthRequestWithMcp } from '../mcp/middleware/mcpAuth';

/**
 * `/profile/app-profile`: the signed-in person's profile AS MENTION SHOWS IT,
 * and its edit (OxyHQ/oxy ADR 0073).
 *
 * Oxy keeps one profile per person. Mention may hold an override of the display
 * name, avatar, bio and links: per field `{ source: 'oxy' }` shows Oxy's value,
 * `{ source: 'app', value }` Mention's, and a blank override falls back to Oxy.
 * Both routes are about the account the request is signed in as, never a path or
 * body value, and the write is Mention acting for that person on its declared
 * authority (`oxy:app-profiles`, ADR 0066): the same edit a person makes in the
 * app is what the `update-profile` MCP tool makes, under the exact
 * `social.profile.update` capability.
 *
 * Oxy's refusals keep their status and `code` (400 `FIELD_NOT_SUPPORTED_FOR_APP`,
 * 403 `APP_PROFILE_SCOPE_REQUIRED` or `NAME_VERIFIED_LOCKED`, 404
 * `APP_PROFILE_NOT_FOUND`, 409 `APP_PROFILE_VERSION_CONFLICT`) with a message
 * fit to show; anything else is a 502 that names nothing of Oxy's.
 */

const router = Router();

function refuse(res: Response, error: unknown, action: string): Response {
  if (error instanceof AppProfileError) {
    const body = { error: error.code, code: error.code, message: error.message };
    return res.status(error.status).json(body);
  }
  logger.error(`[AppProfile] could not ${action}`, {
    error: error instanceof Error ? error.message : String(error),
  });
  return sendErrorResponse(res, 502, 'APP_PROFILE_UNAVAILABLE', `Could not ${action}. Try again.`);
}

router.get('/', async (req: AuthRequest, res: Response) => {
  const userId = req.user?.id;
  if (!userId) return sendErrorResponse(res, 401, 'UNAUTHORIZED', 'Authentication required');
  res.setHeader('Cache-Control', 'no-store');
  try {
    return sendSuccessResponse(res, 200, await readAppProfile(userId));
  } catch (error) {
    return refuse(res, error, 'read your profile');
  }
});

router.patch('/', async (req: AuthRequest, res: Response) => {
  res.setHeader('Cache-Control', 'no-store');
  const parsed = appProfilePatchSchema.safeParse(req.body);
  if (!parsed.success) {
    return sendErrorResponse(
      res,
      400,
      'INVALID_APP_PROFILE',
      parsed.error.issues[0]?.message ?? 'Invalid profile edit',
    );
  }
  let acting;
  try {
    acting = ownerActingFor(req as OxyAuthRequestWithMcp);
  } catch (error) {
    return error instanceof ApiError
      ? sendErrorResponse(res, error.statusCode, error.code, error.message)
      : sendErrorResponse(res, 401, 'UNAUTHORIZED', 'Authentication required');
  }
  try {
    const profile = await updateAppProfile(acting, parsed.data);
    // The edit is on Oxy; Oxy's own signals reach every task, but this one is
    // answered now, so the next read shows it rather than the cached copy.
    void evictCachedUser(acting.accountId, `app-profile|${profile.version}`).catch((error) =>
      logger.warn('[AppProfile] could not drop the cached profile after an edit', {
        reason: error instanceof Error ? error.message : String(error),
      }),
    );
    return sendSuccessResponse(res, 200, profile);
  } catch (error) {
    return refuse(res, error, 'save your profile');
  }
});

export default router;
