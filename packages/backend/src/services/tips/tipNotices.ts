import { findSettledTipsByIds } from '../../db/tips/tipRepository';

/** What a `tip` notification says, read from the tip it names when the inbox is read. */
export interface TipNotice {
  amountFairBaseUnits: number;
  postId: string | null;
}

/**
 * The tips behind a page of `tip` notifications, by tip id. A tip counts only for the account it was
 * addressed to, so an id that names somebody else's tip shows nothing.
 */
export async function tipNoticesFor(
  rows: ReadonlyArray<{ entityId: string; recipientId: string }>,
): Promise<Map<string, TipNotice>> {
  const notices = new Map<string, TipNotice>();
  if (rows.length === 0) return notices;
  const recipients = new Map(rows.map((row) => [row.entityId, row.recipientId]));
  for (const tip of await findSettledTipsByIds([...recipients.keys()])) {
    if (recipients.get(tip.id) !== tip.creatorOxyUserId) continue;
    notices.set(tip.id, { amountFairBaseUnits: tip.amountFairBaseUnits, postId: tip.postId });
  }
  return notices;
}
