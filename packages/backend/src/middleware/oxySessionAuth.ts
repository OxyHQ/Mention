import type { SupervisedAction } from '@oxy.so/contracts';
import type { OxyAuthRequest, OxyServer } from '@oxy.so/core/server';
import type { RequestHandler } from 'express';
import { supervisedActionForRequest } from './supervisedAction';
import { attachViewerAge } from './viewerAge';

/**
 * The `oxy.middleware.auth()` mounts every Oxy-session route goes through, built
 * ONCE per server and per supervised action. The only thing a request decides
 * is which audited supervised-content endpoint it is
 * (`supervisedActionForRequest`, a closed set), so it selects a mount rather
 * than building one per request. The accepted service-token audience is the
 * server's own `expectedAudience` (`runtime/oxyClient`).
 *
 * A supervised endpoint's user already carries the age band; on every other route the request can
 * ask for it (`viewerAge.ts`), so no route decides by itself whether its reader has an age.
 */
export function createOxySessionAuth(oxy: OxyServer): RequestHandler {
  const mounts = new Map<SupervisedAction | undefined, RequestHandler>();
  const mountFor = (supervisedAction: SupervisedAction | undefined): RequestHandler => {
    let mount = mounts.get(supervisedAction);
    if (!mount) {
      // A reviewed supervised endpoint validates through Oxy's safety session,
      // which already returns the user: keeping it costs no extra round trip, and
      // it carries the age band the feed's protective defaults read (oxy ADR 0068).
      mount = oxy.middleware.auth(supervisedAction ? { supervisedAction, loadUser: true } : {});
      mounts.set(supervisedAction, mount);
    }
    return mount;
  };
  return (req, res, next) => {
    const supervisedAction = supervisedActionForRequest(req);
    return mountFor(supervisedAction)(req, res, (error?: unknown) => {
      if (error) return next(error);
      if (!supervisedAction) attachViewerAge(req as OxyAuthRequest, oxy);
      next();
    });
  };
}
