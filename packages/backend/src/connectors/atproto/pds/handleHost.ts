import type { RequestHandler } from 'express';
import { handlePathSegment } from '@mention/shared-types/handle';
import { handleOfHost } from './handles';
import type { HandleHostAccount } from '../../../db/atproto/accountRepository';
import { logger } from '../../../utils/logger';

/** The one path a handle host serves: atproto's HTTPS handle resolution. */
export const ATPROTO_DID_PATH = '/.well-known/atproto-did';

/** How long Cloudflare and resolvers may keep an answer. */
const ANSWER_MAX_AGE_SECONDS = 300;
/** A miss is kept shorter, so a handle that was just created resolves soon. */
const MISS_MAX_AGE_SECONDS = 60;

export interface BlueskyHandleHostOptions {
  /** The account that holds a handle now, or null. */
  findAccount(handle: string): Promise<HandleHostAccount | null>;
  /** Where people are sent: `https://mention.org`. */
  webOrigin: string;
}

/**
 * Answers every request to an account's handle host, `<label>.mention.earth`
 * (docs/bluesky-native.md#the-edge-mentionearth), and nothing else:
 *
 * - `GET`/`HEAD /.well-known/atproto-did`: the account's DID as `text/plain`
 *   once it has one and is not deactivated; 404 otherwise.
 * - Any other path or method: 301 to the person's profile on mention.org, or to
 *   mention.org's home for a handle nobody holds.
 *
 * No route, page or asset of the app is ever served on a handle host. Every
 * other host (the apex, `api.mention.earth`, mention.org) passes through
 * untouched, which is what keeps this inert until DNS sends a handle host here.
 */
export function blueskyHandleHost(options: BlueskyHandleHostOptions): RequestHandler {
  const webOrigin = options.webOrigin.replace(/\/+$/, '');
  return (req, res, next) => {
    const handle = handleOfHost(req.headers.host);
    if (!handle) {
      next();
      return;
    }
    const resolving =
      req.path === ATPROTO_DID_PATH && (req.method === 'GET' || req.method === 'HEAD');
    options.findAccount(handle).then(
      (account) => {
        if (resolving) {
          // A provisioning account answers too: the PDS verifies the handle
          // through this route before the account becomes active.
          if (account?.did && account.status !== 'deactivated') {
            res
              .status(200)
              .type('text/plain')
              .set('Cache-Control', `public, max-age=${ANSWER_MAX_AGE_SECONDS}`)
              .send(account.did);
            return;
          }
          res
            .status(404)
            .type('text/plain')
            .set('Cache-Control', `public, max-age=${MISS_MAX_AGE_SECONDS}`)
            .send('Not Found');
          return;
        }
        const target = account
          ? `${webOrigin}/@${handlePathSegment(account.username)}`
          : `${webOrigin}/`;
        res.set('Cache-Control', `public, max-age=${ANSWER_MAX_AGE_SECONDS}`).redirect(301, target);
      },
      (error: unknown) => {
        logger.warn('[BlueskyHandleHost] account lookup failed', {
          error: error instanceof Error ? error.message : String(error),
        });
        res.status(503).type('text/plain').set('Cache-Control', 'no-store').send('Unavailable');
      },
    );
  };
}
