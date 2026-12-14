import {
  findModerationStatementsByOxyIds,
  type ModerationStatementRow,
} from '../../../db/moderation/moderationStatementRepository';

/**
 * What the inbox row of a `moderation` notification says, read from the statement when the
 * inbox is read: the row is one per statement and renewed at each step, so its words follow
 * the case instead of being frozen at the first notice.
 */
export const MODERATION_NOTICE_EVENTS = [
  'restricted',
  'decided_upheld',
  'decided_overturned',
  'decided_inconclusive',
  'lifted',
] as const;

export type ModerationNoticeEvent = (typeof MODERATION_NOTICE_EVENTS)[number];

export interface ModerationNotice {
  event: ModerationNoticeEvent;
  restrictionType: ModerationStatementRow['restrictionType'];
  /** What was restricted, in words ("Your post “Sunrise over…”"). */
  contentSummary: string | null;
}

/** The latest news of a statement: an overturned appeal says it all, a lift says the rest. */
export function noticeEventOf(
  row: Pick<ModerationStatementRow, 'appealStatus' | 'appealOutcome' | 'liftedAt'>,
): ModerationNoticeEvent {
  if (row.appealStatus === 'decided' && row.appealOutcome === 'overturned') {
    return 'decided_overturned';
  }
  if (row.liftedAt !== null) return 'lifted';
  if (row.appealStatus === 'decided') {
    return row.appealOutcome === 'upheld' ? 'decided_upheld' : 'decided_inconclusive';
  }
  return 'restricted';
}

/** The notices of these Oxy statement ids, by id. A statement Mention does not hold has none. */
export async function moderationNoticesFor(
  oxyStatementIds: readonly string[],
): Promise<Map<string, ModerationNotice>> {
  const notices = new Map<string, ModerationNotice>();
  for (const row of await findModerationStatementsByOxyIds(oxyStatementIds)) {
    if (row.oxyStatementId === null) continue;
    const summary = (row.request as { content?: { summary?: unknown } }).content?.summary;
    notices.set(row.oxyStatementId, {
      event: noticeEventOf(row),
      restrictionType: row.restrictionType,
      contentSummary: typeof summary === 'string' ? summary : null,
    });
  }
  return notices;
}
