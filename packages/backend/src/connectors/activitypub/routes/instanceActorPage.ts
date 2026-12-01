import type { NextFunction, Request, Response } from 'express';
import { INSTANCE_ACTOR_USERNAME, normalizeActorUsername } from '@oxy.so/federation';

/**
 * Where a page request for the instance actor goes: the site's home page, the
 * `url` that actor advertises, never `/@instance`.
 *
 * The engine's actor route sends every request that does not ask for
 * ActivityPub to `/@<username>`. The instance actor is not an account and has
 * no profile page, so that chain ended in a 404, and Mastodon's
 * `tootctl accounts cull` (a `HEAD` of each actor id, following redirects)
 * reads a 404 as the actor being gone and deletes its copy: 93 such `HEAD`s from
 * as many Mastodon servers on 2026-11-30/12-01. An ActivityPub request is left
 * to the engine, which serves the actor document as before.
 */
export function instanceActorPageRedirect(options: {
  federationEnabled: boolean;
  wantsActivityPub: (accept: string | undefined) => boolean;
  homeUrl: string;
}) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const username = req.params.username;
    if (
      !options.federationEnabled ||
      typeof username !== 'string' ||
      normalizeActorUsername(username) !== INSTANCE_ACTOR_USERNAME ||
      options.wantsActivityPub(req.headers.accept)
    ) {
      next();
      return;
    }
    res.setHeader('Vary', 'Accept');
    res.redirect(302, options.homeUrl);
  };
}
