/**
 * What an import consults, behind `QUALITY_SIGNALS`: the stored note of a remote
 * account, for a read too small to show its history. A probation read judges an
 * account from the page it holds; fewer than `imageFarm.minSample` originals
 * there leaves the history unknown, and the note recommendation already computed
 * answers it. A read large enough speaks for itself.
 *
 * Only the discovery backfill consults it (`consultsStoredNotes`,
 * `connectors/shared/admissionPolicy.ts`): nobody opened what it reads. A profile
 * somebody opened or a custom feed they read is chosen content, and a note drops
 * nothing from it. A jury ruling against an account drops none of its posts
 * here: each is judged by what it is.
 *
 * FAIL-OPEN: a note that cannot be read leaves the history unknown.
 */

import { MtnConfig } from '@mention/shared-types';
import { config } from '../../../config';
import { actorAccountNotesQuery } from '../../../db/quality/accountQualityRepository';
import { describeQueryError } from '../../../utils/describeQueryError';
import { logger } from '../../../utils/logger';
import { metrics } from '../../../utils/metrics';
import { withStatementTimeout } from '../../../utils/withStatementTimeout';
import { judgeBatch, type BatchPost } from '../batch';
import type { AuthorImageHistory } from '../imageHistory';
import type { QualityVerdict } from '../judge';
import { QUALITY_STORE_LIMITS } from '../store/limits';
import { Backoff } from '../store/writeBehind';
import { QUALITY_CONSUME_LIMITS } from './limits';
import { recordSignalEffects } from './metrics';

export type StoredHistories = ReadonlyMap<string, AuthorImageHistory>;

const NONE: StoredHistories = new Map();
const reads = new Backoff();

/** Tests only: forget any rest. */
export function resetStoredAuthorHistories(): void {
  reads.recovered();
}

/** The notes of these actors, by URI or DID, in one query. Never rejects. */
export async function loadStoredAuthorHistories(
  actorUris: Iterable<string>,
): Promise<StoredHistories> {
  if (config.quality.signals === 'off' || reads.restingForMs() > 0) return NONE;
  const uris = [...new Set(actorUris)];
  if (uris.length === 0) return NONE;
  try {
    const rows = await withStatementTimeout(QUALITY_CONSUME_LIMITS.readTimeoutMs, (tx) =>
      actorAccountNotesQuery(
        {
          actorUris: uris,
          revision: MtnConfig.feed.recommendationQuality.revision,
          reviewedAfter: new Date(Date.now() - QUALITY_STORE_LIMITS.accountNotes.maxAgeMs),
        },
        tx,
      ),
    );
    reads.recovered();
    return new Map(rows.map(({ uri, ...history }) => [uri, history]));
  } catch (error) {
    if (reads.restingForMs() === 0) reads.struggled();
    metrics.incrementCounter('quality_evidence_unavailable_total', 1, { consumer: 'import' });
    logger.warn('[Quality] account notes unreadable for an import', {
      actors: uris.length,
      ...describeQueryError(error),
    });
    return NONE;
  }
}

/**
 * The judge over one import read. With stored notes in hand, counts the new posts
 * they would turn away, and answers with them under `enforce`.
 */
export function judgeImports(
  items: readonly BatchPost[],
  stored: StoredHistories | undefined,
  isNew: (index: number) => boolean,
): Array<QualityVerdict | undefined> {
  const read = judgeBatch(items);
  const mode = config.quality.signals;
  if (mode === 'off' || !stored?.size) return read;
  const informed = judgeBatch(items, stored);
  recordSignalEffects(
    'import',
    mode,
    informed.flatMap((verdict, index) =>
      isNew(index) && verdict?.verdict === 'junk' && read[index]?.verdict !== 'junk'
        ? [{ effect: 'reject' as const, source: 'account' as const }]
        : [],
    ),
  );
  return mode === 'enforce' ? informed : read;
}
