/**
 * The post read a profile view makes of a Bluesky account.
 *
 * It writes the same stamp the periodic sync reads, so with the followed poll
 * backoff enforced it must not stand in for a read it did not make: when the
 * account is followed and owed a read after a wait (a long gap, a catch-up the
 * stream asked for, or a failed read), the view asks for that wide page itself,
 * and a failed or catch-up read is remembered for the periodic sync to repeat.
 */

import type { NetworkConnector } from '@oxy.so/federation';
import { MtnConfig, type PostContent } from '@mention/shared-types';
import { config } from '../../config';
import {
  isAtprotoCatchUpStamp,
  reopenCutAtprotoHistory,
  stampAtprotoRead,
} from '../../db/federation/actorRepository';
import type { FederatedActorRecord } from '../../db/federation/actorRecord';
import { logger } from '../../utils/logger';
import { isFollowedHere } from '../profileViewAdmission';
import { isImportAdmissionEnforced } from '../shared/admissionPolicy';
import {
  type AccountReadOptions,
  type AccountReadResult,
  FOLLOWED_SYNC_DUE_MS,
} from './accountSync';
import { failedAtprotoReads, recordAtprotoReadOutcome } from './failedReads';

/**
 * Read one page of the account and stamp the attempt. `read` carries the page
 * size of a view and whether somebody signed in asked for it
 * (`../shared/admissionPolicy.ts`). Never throws: a failed read is still a
 * completed attempt, so an empty profile stops being `pending`.
 */
export async function readAtprotoAccountOnView(
  actor: Pick<FederatedActorRecord, 'id' | 'uri' | 'lastOutboxSyncAt' | 'outboxBackfill'>,
  connector: Pick<NetworkConnector<PostContent>, 'fetchPosts'> | undefined,
  read: Required<Pick<AccountReadOptions, 'limit' | 'anonymousViewer'>>,
  now: number = Date.now(),
): Promise<void> {
  const startedFrom = actor.lastOutboxSyncAt;
  const watched =
    config.federation.followedPollBackoff === 'enforce' && (await isFollowedHere(actor.uri));
  const failedBefore = watched && Boolean((await failedAtprotoReads(now))?.has(actor.uri));
  const owed =
    watched &&
    (failedBefore ||
      (startedFrom !== undefined && now - startedFrom.getTime() > 2 * FOLLOWED_SYNC_DUE_MS));

  if (connector) {
    let failed = false;
    try {
      const options = {
        ...read,
        limit: owed ? MtnConfig.federation.followedPollBackoff.atproto.pageSize : read.limit,
      };
      const result: AccountReadResult = await connector.fetchPosts(actor.uri, options);
      failed = result.unread === true;
    } catch (error) {
      failed = true;
      logger.warn('[FedSync] atproto backfill failed', {
        error: error instanceof Error ? error.message : String(error),
      });
    }
    const readAgain = failed || (watched && isAtprotoCatchUpStamp(startedFrom));
    if (watched && (readAgain || failedBefore)) {
      await recordAtprotoReadOutcome(actor.uri, readAgain, now);
    }
  }

  // A history walk import admission stopped short, met after it was switched
  // back: this view reopens it, as opening the profile first did.
  const cut =
    actor.outboxBackfill.status === 'complete' && actor.outboxBackfill.cursorUrl !== undefined;

  try {
    if (cut && !isImportAdmissionEnforced()) await reopenCutAtprotoHistory(actor.id);
    await stampAtprotoRead(actor.id, startedFrom);
  } catch (error) {
    logger.warn('[FedSync] failed to stamp post backfill', {
      error: error instanceof Error ? error.message : String(error),
    });
  }
}
