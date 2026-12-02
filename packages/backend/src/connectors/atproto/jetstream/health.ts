/**
 * Whether the Jetstream subscription is delivering. Read from the saved cursor,
 * which every task can see: only the scheduler leader holds the stream, and the
 * cursor is the newest event whose batch every handler finished. A stream that
 * is down, stalled, behind, or failing to import therefore reads as unhealthy.
 */

import { MtnConfig } from '@mention/shared-types';
import { config } from '../../../config';
import { readJetstreamCursor } from '../../../db/federation/jetstreamCursorRepository';
import { logger } from '../../../utils/logger';

/** The `jetstream_cursors` row the consumer resumes from. */
export const JETSTREAM_STREAM_NAME = 'bluesky';

/** False whenever it cannot be established. */
export async function isJetstreamHealthy(now: number = Date.now()): Promise<boolean> {
  if (!config.atproto.jetstream.enabled) return false;
  try {
    // Unix microseconds (`protocol.ts`).
    const cursor = Number(await readJetstreamCursor(JETSTREAM_STREAM_NAME));
    if (!Number.isSafeInteger(cursor) || cursor <= 0) return false;
    const { maxStreamLagMs } = MtnConfig.federation.followedPollBackoff.atproto;
    return now - cursor / 1_000 <= maxStreamLagMs;
  } catch (error) {
    logger.warn('[jetstream] could not read the stream health', { error: String(error) });
    return false;
  }
}
