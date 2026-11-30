/**
 * Account notes kept in `account_quality` behind `QUALITY_STORE`. A note is
 * computed when somebody needs the account's history (`./accountHistory.ts`),
 * written later, and then left alone until it is due ({@link noteIsDue}), in
 * `shadow` as in `enforce`. Under `enforce` a fresh note answers that need without
 * reading the posts again.
 */

import { MtnConfig } from '@mention/shared-types';
import { config } from '../../../config';
import {
  deleteAccountNotes,
  findAccountNotes,
  writeAccountNotes,
  type AccountNoteRow,
} from '../../../db/quality/accountQualityRepository';
import { describeQueryError } from '../../../utils/describeQueryError';
import { logger } from '../../../utils/logger';
import { metrics } from '../../../utils/metrics';
import { withStatementTimeout } from '../../../utils/withStatementTimeout';
import { noteIsDue, type AccountReading } from '../accountNote';
import { isImageFarmHistory, type AuthorImageHistory } from '../imageHistory';
import { QUALITY_STORE_LIMITS } from './limits';
import { Backoff, WriteBehind, type WriteResult } from './writeBehind';

const limits = QUALITY_STORE_LIMITS.accountNotes;

export interface TimedReading extends AccountReading {
  readAt: Date;
}

/**
 * What a reading is for. `demand`: somebody needed the account's history, and the
 * note held answers that need until it is `maxAgeMs` old. `review`: the
 * quiet-hours review renews it earlier.
 */
export type ReadingOccasion = 'demand' | 'review';

/**
 * Write these readings now, replacing only the notes that are due
 * ({@link noteIsDue}), `maxRows` rows at most. An account below the judge's
 * minimum sample is new here: it has no note, and loses one that is due.
 *
 * On `demand`, a reading beside a note `enforce` would still trust is counted by
 * whether that note would have judged the account differently.
 */
export async function writeAccountReadings(
  readings: ReadonlyMap<string, TimedReading>,
  occasion: ReadingOccasion,
  maxRows: number = Number.POSITIVE_INFINITY,
): Promise<WriteResult> {
  const { revision, imageFarm } = MtnConfig.feed.recommendationQuality;
  const renewAfterMs = occasion === 'review' ? limits.reviewAfterMs : limits.maxAgeMs;
  const written = await withStatementTimeout(
    QUALITY_STORE_LIMITS.statementTimeoutMs,
    async (tx) => {
      const held = new Map(
        (await findAccountNotes([...readings.keys()], tx)).map((note) => [note.oxyUserId, note]),
      );
      const notes: AccountNoteRow[] = [];
      const tooShort: string[] = [];
      const drift = { true: 0, false: 0 };
      for (const [oxyUserId, { readAt, ...reading }] of readings) {
        const note = held.get(oxyUserId);
        if (!noteIsDue(note, { revision, readAt, renewAfterMs })) {
          if (occasion === 'demand' && note) {
            drift[`${isImageFarmHistory(note) !== isImageFarmHistory(reading)}`] += 1;
          }
        } else if (reading.sample >= imageFarm.minSample) {
          notes.push({ oxyUserId, ...reading, revision, reviewedAt: readAt });
        } else if (note) {
          tooShort.push(oxyUserId);
        }
      }
      const storing = notes.slice(0, maxRows);
      const removing = tooShort.slice(0, maxRows - storing.length);
      return {
        stored: await writeAccountNotes(storing, tx),
        removed: await deleteAccountNotes(removing, tx),
        overBudget: notes.length - storing.length + (tooShort.length - removing.length),
        drift,
      };
    },
  );
  metrics.incrementCounter('quality_store_writes_total', written.stored, {
    table: 'account_quality',
    op: 'upsert',
  });
  metrics.incrementCounter('quality_store_writes_total', written.removed, {
    table: 'account_quality',
    op: 'delete',
  });
  for (const farmChanged of ['true', 'false'] as const) {
    metrics.incrementCounter('quality_account_note_drift_total', written.drift[farmChanged], {
      farm_changed: farmChanged,
    });
  }
  return { written: written.stored + written.removed, overBudget: written.overBudget };
}

export const accountNoteWriter = new WriteBehind<TimedReading>({
  table: 'account_quality',
  maxPending: limits.maxPending,
  maxWritesPerHour: limits.maxWritesPerHour,
  write: (readings, maxRows) => writeAccountReadings(readings, 'demand', maxRows),
});

/** Rests the note read alone: reading the posts goes on while the notes cannot be read. */
const reads = new Backoff();

/** Tests only: forget any rest of the note read. */
export function resetStoredNoteReads(): void {
  reads.recovered();
}

/**
 * The histories of the notes held for these accounts that are still good to use:
 * of the current rules and younger than `maxAgeMs`. None unless `enforce`, and
 * none when the notes cannot be read: this never rejects, so a failing store
 * leaves the caller reading the posts as it would without one.
 */
export async function findStoredHistories(
  oxyUserIds: readonly string[],
): Promise<Map<string, AuthorImageHistory>> {
  const histories = new Map<string, AuthorImageHistory>();
  if (config.quality.store !== 'enforce' || reads.restingForMs() > 0) return histories;
  const { revision } = MtnConfig.feed.recommendationQuality;
  let notes: AccountNoteRow[];
  try {
    notes = await withStatementTimeout(limits.readTimeoutMs, (tx) =>
      findAccountNotes(oxyUserIds, tx),
    );
    reads.recovered();
  } catch (error) {
    // Reads in flight together fail together: that is one struggle, not many.
    if (reads.restingForMs() === 0) reads.struggled();
    logger.warn('[Quality] account notes unreadable; reading posts instead', {
      accounts: oxyUserIds.length,
      ...describeQueryError(error),
    });
    return histories;
  }
  const oldest = Date.now() - limits.maxAgeMs;
  for (const { oxyUserId, sample, shortCaptionImages, ...note } of notes) {
    if (note.revision !== revision || note.reviewedAt.getTime() <= oldest) continue;
    histories.set(oxyUserId, { sample, shortCaptionImages });
  }
  return histories;
}
