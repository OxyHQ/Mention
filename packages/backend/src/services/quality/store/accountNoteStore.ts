/**
 * Account notes kept in `account_quality` behind `QUALITY_STORE`. A note is
 * computed when somebody needs the account's history (`./accountHistory.ts`) and
 * written later, only when it is worth a write ({@link noteNeedsWrite}). Under
 * `enforce` a fresh note answers that need without reading the posts again.
 */

import { MtnConfig } from '@mention/shared-types';
import { config } from '../../../config';
import {
  deleteAccountNotes,
  findAccountNotes,
  writeAccountNotes,
  type AccountNoteRow,
} from '../../../db/quality/accountQualityRepository';
import { metrics } from '../../../utils/metrics';
import { withStatementTimeout } from '../../../utils/withStatementTimeout';
import { noteNeedsWrite, type AccountReading } from '../accountNote';
import { isImageFarmHistory, type AuthorImageHistory } from '../imageHistory';
import { QUALITY_STORE_LIMITS } from './limits';
import { WriteBehind } from './writeBehind';

const limits = QUALITY_STORE_LIMITS.accountNotes;

export interface TimedReading extends AccountReading {
  readAt: Date;
}

/**
 * Write these readings now, and only what they change; returns the rows written.
 * An account below the judge's minimum sample is new here: it has no note, and
 * loses one it had.
 */
export async function writeAccountReadings(
  readings: ReadonlyMap<string, TimedReading>,
): Promise<number> {
  const { revision, imageFarm } = MtnConfig.feed.recommendationQuality;
  const now = Date.now();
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
        if (reading.sample < imageFarm.minSample) {
          if (note) tooShort.push(oxyUserId);
          continue;
        }
        // How often the note held would have judged differently: what `enforce` risks.
        if (note && note.revision === revision) {
          drift[`${isImageFarmHistory(note) !== isImageFarmHistory(reading)}`] += 1;
        }
        const context = {
          revision,
          now,
          rewriteAfterMs: limits.rewriteAfterMs,
          renewAfterMs: limits.reviewAfterMs,
        };
        if (noteNeedsWrite(note, reading, context)) {
          notes.push({ oxyUserId, ...reading, revision, reviewedAt: readAt });
        }
      }
      return {
        stored: await writeAccountNotes(notes, tx),
        removed: await deleteAccountNotes(tooShort, tx),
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
  return written.stored + written.removed;
}

export const accountNoteWriter = new WriteBehind<TimedReading>({
  table: 'account_quality',
  maxPending: limits.maxPending,
  maxWritesPerHour: limits.maxWritesPerHour,
  write: writeAccountReadings,
});

/**
 * The histories of the notes held for these accounts that are still good to use:
 * of the current rules and younger than `maxAgeMs`. None unless `enforce`.
 */
export async function findStoredHistories(
  oxyUserIds: readonly string[],
): Promise<Map<string, AuthorImageHistory>> {
  const histories = new Map<string, AuthorImageHistory>();
  if (config.quality.store !== 'enforce') return histories;
  const { revision } = MtnConfig.feed.recommendationQuality;
  const notes = await withStatementTimeout(QUALITY_STORE_LIMITS.statementTimeoutMs, (tx) =>
    findAccountNotes(oxyUserIds, tx),
  );
  const oldest = Date.now() - limits.maxAgeMs;
  for (const { oxyUserId, sample, shortCaptionImages, ...note } of notes) {
    if (note.revision !== revision || note.reviewedAt.getTime() < oldest) continue;
    histories.set(oxyUserId, { sample, shortCaptionImages });
  }
  return histories;
}
