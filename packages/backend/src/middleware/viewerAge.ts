import type { AgeBand } from '@oxy.so/contracts';
import type { OxyAuthRequest, OxyServer } from '@oxy.so/core/server';
import type { RequestHandler } from 'express';
import { ageBandOf } from '../utils/ageBand';

/** Reads the signed-in reader's Oxy age band, or `undefined` when they have no date of birth. */
export type ViewerAge = () => Promise<AgeBand | undefined>;

/** The part of a request that says who is reading, once `createViewerAge` has run. */
export interface ViewerAgeRequest {
  user?: object | null;
  viewerAge?: ViewerAge;
}

/**
 * Lets every request ask for its reader's Oxy age band (`req.viewerAge`), for whatever it reads that
 * has an age limit. Read it with `viewerAgeBand`, or `catalogReader` for films.
 *
 * Mounted ONCE, after every middleware that can sign a request in (`appRoutes.ts`): the app-wide
 * rate limiter resolves the session first (`createOxyRateLimit`) and the session check then has
 * nothing left to do, so an age loaded inside either one is missing whenever the other ran.
 *
 * Oxy gives the band to its own services, and only on the safety session (oxy ADR 0067): the
 * ordinary session check answers without it, which looks the same as a person with no date of birth.
 * The band is asked for only when something with an age limit is read, and once per request, so a
 * route that reads none pays nothing. It rejects when Oxy cannot answer: an age that could not be
 * read is never taken for an unknown one.
 *
 * It authenticates nobody: the ordinary check before it is the one that refuses a supervised
 * account. A request with no session of a person (signed out, MCP, a service) gets none, and a
 * reviewed supervised endpoint's user already carries the band.
 */
export function createViewerAge(oxy: OxyServer): RequestHandler {
  return (request, _res, next) => {
    const req = request as OxyAuthRequest & ViewerAgeRequest;
    const { sessionId, accessToken } = req;
    const userId = req.user?.id;
    if (!sessionId || !accessToken || !userId) return next();
    let band: Promise<AgeBand | undefined> | undefined;
    const read: ViewerAge = async () => {
      const session = await oxy.session.validate(sessionId, {
        accessToken,
        supervisedAction: 'content',
      });
      if (!session.valid || session.user?.id !== userId) {
        throw new Error('The safety session is not the one this request was authenticated with');
      }
      return ageBandOf({ ageBand: session.user.ageBand });
    };
    req.viewerAge = () => (band ??= read());
    next();
  };
}

/** The reader's age band: the one their session already carries, else the one Oxy gives. */
export async function viewerAgeBand(req: ViewerAgeRequest): Promise<AgeBand | undefined> {
  return ageBandOf(req.user as Record<string, unknown> | null | undefined) ?? req.viewerAge?.();
}
