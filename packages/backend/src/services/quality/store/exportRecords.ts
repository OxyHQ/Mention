/**
 * What the quality store owes an account's data export: what the account said it
 * wants less of, what no person said about it, and the note held on its posts.
 * Read whatever `QUALITY_STORE` says, since rows outlive the switch.
 */

import { findAccountNote } from '../../../db/quality/accountQualityRepository';
import { findQualitySignalsForExport } from '../../../db/quality/qualitySignalRepository';
import { getDb } from '../../../db/postgres';

export type QualityExportRecord =
  | { type: 'qualitySignal'; data: unknown }
  | { type: 'accountQuality'; data: unknown };

/** One record at a time, read in keyset pages of `pageSize`. */
export async function* qualityExportRecords(
  oxyUserId: string,
  pageSize: number,
): AsyncGenerator<QualityExportRecord> {
  let afterId: string | undefined;
  for (;;) {
    const page = await findQualitySignalsForExport({ oxyUserId, afterId, limit: pageSize });
    for (const data of page) yield { type: 'qualitySignal', data };
    if (page.length < pageSize) break;
    afterId = page[page.length - 1].id;
  }
  const note = await findAccountNote(oxyUserId, getDb());
  if (note) yield { type: 'accountQuality', data: note };
}
