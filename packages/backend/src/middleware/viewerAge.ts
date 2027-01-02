import type { AgeBand } from '@oxy.so/contracts';
import type { OxyAuthRequest, OxyServer } from '@oxy.so/core/server';
import { ageBandOf } from '../utils/ageBand';

/** Reads the signed-in reader's Oxy age band, or `undefined` when they have no date of birth. */
export type ViewerAge = () => Promise<AgeBand | undefined>;

/**
 * Lets a request ask for its reader's Oxy age band (`req.viewerAge`), for whatever it reads that has
 * an age limit (`services/watch/filmCatalog.ts`, `catalogReader`).
 *
 * Oxy gives the band to its own services, and only on the safety session (oxy ADR 0067): the
 * ordinary session check answers without it, which looks the same as a person with no date of birth.
 * The band is asked for only when something with an age limit is read, and once per request, so a
 * route that reads none pays nothing. It rejects when Oxy cannot answer: an age that could not be
 * read is never taken for an unknown one.
 *
 * Call it AFTER the ordinary check, never instead of it: that check is the one that refuses a
 * supervised account. A request with no session of a person (signed out, MCP, a service) gets none.
 */
export function attachViewerAge(req: OxyAuthRequest, oxy: OxyServer): void {
  const { sessionId, accessToken } = req;
  const userId = req.user?.id;
  if (!sessionId || !accessToken || !userId) return;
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
  (req as OxyAuthRequest & { viewerAge?: ViewerAge }).viewerAge = () => (band ??= read());
}
