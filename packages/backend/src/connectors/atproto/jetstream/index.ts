/**
 * Bluesky Jetstream ingestion: the handler registry and the consumer's
 * lifecycle. Started and stopped with the scheduler leadership
 * (`runtime/schedulers.ts`), so exactly one task in the fleet holds the
 * subscription — the combined API task today, the dedicated worker once the
 * fleet is split (`MENTION_PROCESS_ROLE`), with no change here.
 *
 * ## Adding a collection
 *
 * Write a {@link JetstreamCollectionHandler} for it and add it to
 * {@link jetstreamHandlers}. That is the whole extension point: the consumer
 * subscribes to every listed collection, batches its commits, retries the
 * commits of a batch whose handler threw one at a time, dead-letters one that
 * keeps failing, and only advances the shared cursor past handled work.
 * A handler receives every commit of its collection from every account and
 * filters itself, idempotently on `commit.uri` (delivery is at-least-once).
 * `deleteStoredAtprotoRecords` (`postHandler.ts`) removes a stored post or boost
 * by its record's AT-URI, for a handler whose deletes mean that.
 */

import { MtnConfig } from '@mention/shared-types';
import { config } from '../../../config';
import {
  readJetstreamCursor,
  writeJetstreamCursor,
} from '../../../db/federation/jetstreamCursorRepository';
import { logger } from '../../../utils/logger';
import {
  JetstreamConsumer,
  type JetstreamCollectionHandler,
  type JetstreamCursorStore,
} from './JetstreamConsumer';
import {
  createFollowJetstreamHandler,
  createKnownBlueskyAccounts,
  createLikeJetstreamHandler,
  createRepostJetstreamHandler,
} from './engagementHandlers';
import { createFollowedBlueskyAccounts } from './followedAccounts';
import { JETSTREAM_STREAM_NAME } from './health';
import { createPostJetstreamHandler } from './postHandler';
import { createRecentDeletions } from './recentDeletions';

export type { JetstreamCollectionHandler } from './JetstreamConsumer';
export type { JetstreamCommit } from './protocol';

/**
 * Every collection the consumer reads, one handler each. Posts first, so a
 * like or repost of a post created in the same batch finds it stored.
 */
export function jetstreamHandlers(): JetstreamCollectionHandler[] {
  const known = createKnownBlueskyAccounts();
  const followed = createFollowedBlueskyAccounts();
  const deletions = createRecentDeletions();
  return [
    createPostJetstreamHandler({ followed, deletions }),
    createLikeJetstreamHandler(known),
    createRepostJetstreamHandler(known, { followed, deletions }),
    createFollowJetstreamHandler(known),
  ];
}

/** The cursor, stored as text in `jetstream_cursors`. */
const cursorStore: JetstreamCursorStore = {
  async read() {
    const saved = await readJetstreamCursor(JETSTREAM_STREAM_NAME);
    const cursor = saved === null ? Number.NaN : Number(saved);
    return Number.isSafeInteger(cursor) && cursor > 0 ? cursor : undefined;
  },
  write: (cursor) => writeJetstreamCursor(JETSTREAM_STREAM_NAME, String(cursor)),
};

let consumer: JetstreamConsumer | undefined;

/** Open the subscription (leader only). A no-op when the connector or the stream is off. */
export function startJetstreamIngestion(): void {
  if (!config.atproto.jetstream.enabled) {
    logger.info('[jetstream] disabled — not subscribing');
    return;
  }
  if (consumer) return;
  consumer = new JetstreamConsumer({
    endpoints: config.atproto.jetstream.urls,
    handlers: jetstreamHandlers(),
    cursors: cursorStore,
    // The lag at which `health.ts` calls the stream unhealthy is the alert.
    maxLagMs: MtnConfig.federation.followedPollBackoff.atproto.maxStreamLagMs,
  });
  const starting = consumer;
  starting.start().catch((err) => {
    // The next leadership acquisition tries again.
    if (consumer === starting) consumer = undefined;
    logger.error('[jetstream] failed to start:', err);
  });
}

/** Close the subscription and save how far it got (leadership lost, or shutdown). */
export async function stopJetstreamIngestion(): Promise<void> {
  const running = consumer;
  consumer = undefined;
  await running?.stop();
}
