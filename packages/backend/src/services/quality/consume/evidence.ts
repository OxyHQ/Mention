/**
 * Reads the stored evidence a page is judged with, behind `QUALITY_SIGNALS`.
 *
 * What it costs the shared database, per page: one primary-key lookup of
 * `post_quality` by the page's posts and one of `account_quality` by its authors,
 * in one short transaction. Jury rulings are read whole and kept for a minute per
 * task, so an appeal is felt within that minute.
 *
 * FAIL-OPEN: evidence that cannot be read is no evidence, and the page is served
 * as it would be with the switch `off`. After a failure the task leaves the
 * database alone, longer each time in a row.
 */

import { MtnConfig } from '@mention/shared-types';
import { config } from '../../../config';
import { findAccountNotes } from '../../../db/quality/accountQualityRepository';
import { findPostVerdicts } from '../../../db/quality/postQualityRepository';
import { standingJurySignalsQuery } from '../../../db/quality/qualitySignalRepository';
import { describeQueryError } from '../../../utils/describeQueryError';
import { LocalTtlCache } from '../../../utils/localTtlCache';
import { logger } from '../../../utils/logger';
import { metrics } from '../../../utils/metrics';
import { withStatementTimeout } from '../../../utils/withStatementTimeout';
import { isRulingInForce } from '../juryRuling';
import { juryStandingOf, type JuryStanding, type StoredVerdict } from '../standing';
import { QUALITY_STORE_LIMITS } from '../store/limits';
import { Backoff } from '../store/writeBehind';
import { QUALITY_CONSUME_LIMITS as limits } from './limits';

export interface QualityEvidence {
  jury: JuryStanding;
  /** Every judge's rows, by post. A post without one is absent. */
  verdicts: ReadonlyMap<string, StoredVerdict[]>;
  /** The notes still good to use: of the current rules and young enough. */
  notes: ReadonlyMap<string, { sample: number; shortCaptionImages: number; junk: number }>;
}

/** Who asked, for the metrics. */
export type QualityConsumer = 'recommendation' | 'search' | 'import' | 'preference';

const reads = new Backoff();
const rulings = new LocalTtlCache<JuryStanding>({ ttlMs: limits.juryTtlMs, maxEntries: 1 });

/** The rulings in force now: lapsed ones, and provisional ones while only observed, say nothing. */
function loadJuryStanding(): Promise<JuryStanding> {
  return rulings.getOrLoad('standing', async () => {
    const now = Date.now();
    const held = await withStatementTimeout(limits.readTimeoutMs, (tx) =>
      standingJurySignalsQuery(
        {
          since: new Date(now - MtnConfig.feed.qualitySignals.juryLapse.finalMs),
          limit: limits.maxRulings,
        },
        tx,
      ),
    );
    const { enforcementMode } = config.crowdSource;
    return juryStandingOf(
      held.filter((ruling) => isRulingInForce(ruling, { now, enforcementMode })),
    );
  });
}

const NO_POSTS: ReadonlySet<string> = new Set();

/**
 * The posts a jury holds as junk, under `enforce`, for what judges posts the
 * screen never saw. The same read the screen makes, kept a minute. Never rejects.
 */
export async function ruledPostIds(): Promise<ReadonlySet<string>> {
  if (config.quality.signals !== 'enforce' || reads.restingForMs() > 0) return NO_POSTS;
  try {
    return (await loadJuryStanding()).posts;
  } catch (error) {
    if (reads.restingForMs() === 0) reads.struggled();
    metrics.incrementCounter('quality_evidence_unavailable_total', 1, {
      consumer: 'recommendation',
    });
    logger.warn('[Quality] jury rulings unreadable', describeQueryError(error));
    return NO_POSTS;
  }
}

/** Tests only: forget the rulings read and any rest. */
export function resetQualityEvidence(): void {
  rulings.delete('standing');
  reads.recovered();
}

/**
 * The evidence for these posts and authors, or `undefined` when it cannot be
 * read. Never rejects.
 */
export async function loadQualityEvidence(
  consumer: QualityConsumer,
  input: { postIds: readonly string[]; authorIds: readonly string[] },
): Promise<QualityEvidence | undefined> {
  if (reads.restingForMs() > 0) {
    metrics.incrementCounter('quality_evidence_unavailable_total', 1, { consumer });
    return undefined;
  }
  try {
    const [jury, page] = await Promise.all([
      loadJuryStanding(),
      withStatementTimeout(limits.readTimeoutMs, async (tx) => ({
        verdicts: await findPostVerdicts(input.postIds, tx),
        notes: await findAccountNotes(input.authorIds, tx),
      })),
    ]);
    reads.recovered();

    const verdicts = new Map<string, StoredVerdict[]>();
    for (const row of page.verdicts) {
      const held = verdicts.get(row.postId);
      if (held) held.push(row);
      else verdicts.set(row.postId, [row]);
    }
    const { revision } = MtnConfig.feed.recommendationQuality;
    const oldest = Date.now() - QUALITY_STORE_LIMITS.accountNotes.maxAgeMs;
    const notes = new Map(
      page.notes
        .filter((note) => note.revision === revision && note.reviewedAt.getTime() > oldest)
        .map((note) => [note.oxyUserId, note]),
    );
    return { jury, verdicts, notes };
  } catch (error) {
    // Reads in flight together fail together: that is one struggle, not many.
    if (reads.restingForMs() === 0) reads.struggled();
    metrics.incrementCounter('quality_evidence_unavailable_total', 1, { consumer });
    logger.warn('[Quality] evidence unreadable; deciding without it', {
      consumer,
      posts: input.postIds.length,
      ...describeQueryError(error),
    });
    return undefined;
  }
}
