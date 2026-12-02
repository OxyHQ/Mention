import express, { Router, type Request, type Response } from 'express';
import rateLimit from 'express-rate-limit';
import {
  FileEventVerificationError,
  verifyFileEventSignature,
  type FileEvent,
  type FileWebhookChallenge,
} from '@oxy.so/core/server';
import { config } from '../config';
import { RedisStore } from '../middleware/rateLimitStore';
import { applyFileEvent } from '../services/media/oxyFiles/fileEvents';
import { answerFileHoldersQuery } from '../services/media/oxyFiles/fileHoldersAnswer';
import {
  FILE_HOLDERS_QUERY_EVENT_TYPE,
  FileHoldersQueryVerificationError,
  verifyFileHoldersQuery,
  type FileHoldersQuery,
} from '../services/media/oxyFiles/fileHoldersQuery';
import { hashedIpKey } from '../utils/ipKey';
import { logger } from '../utils/logger';

/**
 * `POST /webhooks/oxy/files`: Oxy telling Mention that a file it uses or owns
 * was deleted, taken down, trashed, restored or changed visibility (ADR 0043
 * D9/D10). What is done about it: `services/media/oxyFiles/fileEvents.ts`.
 *
 * ## The signature is the authentication
 *
 * `oxy-signature: t=<unix>,v1=<HMAC-SHA256(secret, "<t>.<raw body>")>`, checked
 * by `verifyFileEventSignature` over the bytes that ARRIVED — so this router
 * reads the body raw and is mounted BEFORE `express.json()` and every session,
 * admission and CSRF layer in `app.ts`, beside the other two webhooks. Mounted
 * after the JSON parser it would see a consumed stream and refuse every event,
 * which is why `appFactory.test.ts` pins its position.
 *
 * ## The secret, and the one unsigned request
 *
 * The secret is the one Oxy returned when the endpoint was set
 * (`OXY_FILES_WEBHOOK_SECRET`; `…_PREVIOUS` during a rotation). Setting the
 * endpoint is itself verified: Oxy POSTs `{ type: 'webhook.challenge', challenge }`
 * and stores the endpoint only if it is echoed — BEFORE anyone holds the
 * secret. So the challenge is answered whether or not a secret is configured
 * (echoing it grants nothing), and every event is refused with 503 until one is:
 * Oxy retries with backoff, so nothing is lost while it is being provisioned.
 *
 * ## The holders query
 *
 * `oxy-event-type: files.holders_query` is not a file event: Oxy asking, and
 * waiting for the answer, which of its `__federation_media_cache__` files
 * Mention still holds (`services/media/oxyFiles/fileHoldersQuery.ts`). It is
 * dispatched on that header BEFORE the file-event parse, signed the same way,
 * and answered 200 `{ held: [...] }`. Any other answer — 400, 401, 503, 500 —
 * makes Oxy treat every id as held, so a failure here keeps files, never loses
 * them. The lookup runs read-only under a 4 s statement timeout, inside Oxy's 5 s.
 *
 * ## Answers
 *
 * - 200 `{ challenge }`: the endpoint challenge.
 * - 200 `{ held }`: a holders query.
 * - 204: applied, or a duplicate / older event (recorded, nothing to do).
 * - 400: not a file event (or not a holders query). 401: the signature did not verify.
 * - 503: no secret configured yet. 500: applying failed. Oxy retries both.
 */

const MAX_BODY_BYTES = '4mb';

export const oxyFileEventsRateLimiter = rateLimit({
  store: new RedisStore({ prefix: 'rate-limit:oxy-file-events:', windowMs: 60 * 1000 }),
  windowMs: 60 * 1000,
  max: 1200,
  keyGenerator: (req: Request) => hashedIpKey(req),
  message: { error: 'Too Many Requests' },
  standardHeaders: true,
  legacyHeaders: false,
});

type Verified = FileEvent | FileWebhookChallenge;

/** The configured signing secrets: the current one, then the previous one (a rotation). */
function signingSecrets(): string[] {
  return [config.oxyFiles.webhookSecret, config.oxyFiles.webhookPreviousSecret].filter(
    (secret): secret is string => typeof secret === 'string' && secret.length > 0,
  );
}

/** Verify with the current secret, then the previous one (a rotation). */
function verify(raw: Buffer, req: Request): Verified {
  const secrets = signingSecrets();
  if (secrets.length === 0) {
    // Only a challenge verifies without a secret; anything else throws
    // "No signing secret configured".
    return verifyFileEventSignature(raw, req.headers, '');
  }
  let lastError: unknown;
  for (const secret of secrets) {
    try {
      return verifyFileEventSignature(raw, req.headers, secret);
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError;
}

/** Verify a holders query with the current secret, then the previous one. */
function verifyHoldersQuery(raw: Buffer, req: Request): FileHoldersQuery {
  const secrets = signingSecrets();
  if (secrets.length === 0) return verifyFileHoldersQuery(raw, req.headers, '');
  let lastError: unknown;
  for (const secret of secrets) {
    try {
      return verifyFileHoldersQuery(raw, req.headers, secret);
    } catch (error) {
      lastError = error;
      // A body that is not a holders query is that for every secret.
      if (error instanceof FileHoldersQueryVerificationError && error.status === 400) break;
    }
  }
  throw lastError;
}

async function handleHoldersQuery(raw: Buffer, req: Request, res: Response): Promise<void> {
  let query: FileHoldersQuery;
  try {
    query = verifyHoldersQuery(raw, req);
  } catch (error) {
    if (error instanceof FileHoldersQueryVerificationError) {
      if (error.status === 503) {
        logger.error(
          '[FileEvents] holders query refused: OXY_FILES_WEBHOOK_SECRET is not configured',
        );
      } else {
        logger.warn('[FileEvents] holders query refused', { reason: error.message });
      }
      res.status(error.status).json({ error: error.message });
      return;
    }
    throw error;
  }

  try {
    const answer = await answerFileHoldersQuery(query);
    logger.info('[FileEvents] answered a cache holders query', {
      queryId: query.id,
      asked: query.fileIds.length,
      held: answer.held.length,
    });
    res.status(200).json(answer);
  } catch (error) {
    // Oxy keeps every file it asked about when the answer is not a 200.
    logger.error('[FileEvents] could not answer a cache holders query; Oxy keeps every file', {
      queryId: query.id,
      error: error instanceof Error ? error.message : String(error),
    });
    res.status(500).json({ error: 'Could not answer the holders query' });
  }
}

export async function handleFileEvent(req: Request, res: Response): Promise<void> {
  const raw = Buffer.isBuffer(req.body) ? req.body : null;
  if (!raw || raw.length === 0) {
    res.status(400).json({ error: 'Expected a JSON body' });
    return;
  }

  // Not a file event: dispatched on the header, before the file-event parse.
  if (req.get('oxy-event-type') === FILE_HOLDERS_QUERY_EVENT_TYPE) {
    await handleHoldersQuery(raw, req, res);
    return;
  }

  let verified: Verified;
  try {
    verified = verify(raw, req);
  } catch (error) {
    if (error instanceof FileEventVerificationError) {
      if (error.message === 'No signing secret configured') {
        logger.error('[FileEvents] event refused: OXY_FILES_WEBHOOK_SECRET is not configured');
        res.status(503).json({ error: 'File events are not configured yet; retry' });
        return;
      }
      const malformed = /not (UTF-8|JSON|a file event)/.test(error.message);
      logger.warn('[FileEvents] request refused', { reason: error.message });
      res.status(malformed ? 400 : 401).json({ error: error.message });
      return;
    }
    throw error;
  }

  if (verified.type === 'webhook.challenge') {
    logger.info('[FileEvents] answered the endpoint challenge');
    res.status(200).json({ challenge: verified.challenge });
    return;
  }

  try {
    await applyFileEvent(verified);
    res.status(204).end();
  } catch (error) {
    logger.error('[FileEvents] could not apply the event; Oxy will retry', {
      eventId: verified.id,
      error: error instanceof Error ? error.message : String(error),
    });
    res.status(500).json({ error: 'Could not apply the event; retry' });
  }
}

export function createOxyFileEventsRoutes(): Router {
  const router = Router();
  router.post(
    '/oxy/files',
    oxyFileEventsRateLimiter,
    express.raw({ type: 'application/json', limit: MAX_BODY_BYTES }),
    (req, res, next) => {
      handleFileEvent(req, res).catch(next);
    },
  );
  return router;
}
