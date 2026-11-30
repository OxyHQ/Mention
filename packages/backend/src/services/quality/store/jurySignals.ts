/**
 * A jury decision kept as a quality signal (`quality_signals`, source `jury`),
 * one per case, revoked when a later revision no longer says so. It changes
 * nothing about the post: enforcement is
 * `services/moderation/ModerationEnforcementService.ts`'s, and whether anything
 * reads the signal is `QUALITY_SIGNALS`'.
 *
 * `QUALITY_STORE=off` records no ruling. A withdrawal is written whatever the
 * switch says: an appeal must undo what was recorded while it was on.
 */

import type { Decision } from '@crowdsource.you/contracts';
import { and, eq } from 'drizzle-orm';
import { config } from '../../../config';
import { lockCaseRevisions } from '../../../db/moderation/reportRepository';
import { getDb, type Transaction } from '../../../db/postgres';
import {
  recordQualitySignal,
  revokeQualitySignal,
} from '../../../db/quality/qualitySignalRepository';
import { posts } from '../../../db/schema/posts';
import { metrics } from '../../../utils/metrics';
import { juryRulingOf } from '../juryRuling';

export type JurySignalOutcome =
  /** Written, changed or reinstated. */
  | 'recorded'
  /** Already held as it is. */
  | 'unchanged'
  | 'withdrawn'
  /** Nothing to withdraw. */
  | 'nothing_held'
  /** A newer revision of the case has been applied. */
  | 'stale'
  /** The post, or anything public of the account, is gone. */
  | 'gone'
  /** Superseded, a subject the judge does not read, or the store is `off`. */
  | 'skipped';

export interface JuryCase {
  decision: Decision;
  caseId: string;
  subject: { type: string; id: string };
}

const POST_SUBJECTS: ReadonlySet<string> = new Set(['post', 'comment']);

/**
 * Keep what this decision revision says. Rejects when it cannot be written, so
 * the outbox tries again: a withdrawal lost would be an appeal not honoured.
 */
export async function recordJuryDecision(input: JuryCase): Promise<JurySignalOutcome> {
  const outcome = await apply(input);
  metrics.incrementCounter('quality_jury_signal_total', 1, { outcome });
  return outcome;
}

async function apply({ decision, caseId, subject }: JuryCase): Promise<JurySignalOutcome> {
  const aboutPost = POST_SUBJECTS.has(subject.type);
  if (!aboutPost && subject.type !== 'user') return 'skipped';
  const ruling = juryRulingOf(decision);
  if (ruling.kind === 'ignore') return 'skipped';
  if (ruling.kind === 'junk' && config.quality.store === 'off') return 'skipped';

  return getDb().transaction(async (tx) => {
    // Held until commit: a newer revision applying at the same time waits here
    // or is seen here, so an older one never has the last word.
    const revisions = await lockCaseRevisions(caseId, tx);
    if (revisions.some((revision) => revision > decision.revision)) return 'stale';
    if (ruling.kind === 'withdraw') {
      const revoked = await revokeQualitySignal({ source: 'jury', sourceRef: caseId }, tx);
      return revoked ? 'withdrawn' : 'nothing_held';
    }
    const about = aboutPost
      ? await postSubject(subject.id, tx)
      : await accountSubject(subject.id, tx);
    if (!about) return 'gone';
    const written = await recordQualitySignal(
      { source: 'jury', sourceRef: caseId, verdict: 'junk', reason: ruling.reason, ...about },
      tx,
    );
    return written ? 'recorded' : 'unchanged';
  });
}

async function postSubject(postId: string, tx: Transaction) {
  // Locked as the signal's foreign key would lock it, so a delete is waited for.
  const [post] = await tx
    .select({ author: posts.oxyUserId })
    .from(posts)
    .where(eq(posts.id, postId))
    .for('key share');
  return post ? { postId, subjectOxyUserId: post.author ?? undefined } : undefined;
}

/**
 * Only while the account still has a public post, as with its note, so a decision
 * landing after an erasure names nobody. One probe of `posts_owner_chrono_idx`.
 */
async function accountSubject(oxyUserId: string, tx: Transaction) {
  const [post] = await tx
    .select({ id: posts.id })
    .from(posts)
    .where(
      and(
        eq(posts.oxyUserId, oxyUserId),
        eq(posts.visibility, 'public'),
        eq(posts.status, 'published'),
      ),
    )
    .limit(1);
  return post ? { subjectOxyUserId: oxyUserId } : undefined;
}
