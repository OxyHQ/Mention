import type { OxyAuthRequest as AuthRequest } from '@oxy.so/core/server';
import type { Request, RequestHandler } from 'express';
import { isEthosNegative } from '../services/ethos/gates';
import { getEthosStanding } from '../services/ethos/standing';
import { extractUrls } from '../utils/extractUrls';

/**
 * Applies `limiter` ONLY to a signed-in account whose Ethos is negative while
 * Oxy's scoring is on. Everyone else, including every account at or above zero,
 * passes straight through under the limits they already had, and so does anyone
 * whose standing cannot be read (`getEthosStanding` answers "open").
 *
 * `applies` narrows it further to the requests the limit is about (a post that
 * links, say).
 */
export function whenEthosNegative(
  limiter: RequestHandler,
  applies: (req: Request) => boolean = () => true,
): RequestHandler {
  return async (req, res, next) => {
    const userId = (req as AuthRequest).user?.id;
    if (!userId || !applies(req)) return next();
    const standing = await getEthosStanding(userId);
    if (!isEthosNegative(standing)) return next();
    return limiter(req, res, next);
  };
}

/** Whether a post-write body (a post, or a thread of them) carries a link in any text it submits. */
export function bodyHasLinks(req: Request): boolean {
  return contentHasUrl(req.body, 0);
}

function contentHasUrl(value: unknown, depth: number): boolean {
  if (depth > 6) return false;
  if (typeof value === 'string') return extractUrls(value, 1).length > 0;
  if (Array.isArray(value)) return value.some((item) => contentHasUrl(item, depth + 1));
  if (value && typeof value === 'object') {
    return Object.values(value).some((item) => contentHasUrl(item, depth + 1));
  }
  return false;
}
