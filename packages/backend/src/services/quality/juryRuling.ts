/**
 * WHAT A CROWDSOURCE DECISION SAYS ABOUT QUALITY.
 *
 * A jury decides whether material broke a policy, not whether it is good. Only a
 * confirmed finding that is itself about junk (spam, scams, fraud, coordinated or
 * automated posting) speaks to the quality judge. Findings about harm are
 * enforcement's to act on, and none of them, and nothing about a subject or a
 * viewpoint, becomes a quality signal.
 *
 *  - `junk`: this revision is a `violation` with such a finding against the
 *    author. Whether it is provisional is kept with it, in the signal's reason.
 *  - `withdraw`: this revision says anything else (`no_violation` on appeal, a
 *    correction, an escalation, no consensus), so an earlier ruling of the case
 *    no longer stands.
 *  - `ignore`: a revision already superseded when it was delivered.
 *
 * Kept is not the same as in force ({@link isRulingInForce}): a provisional
 * ruling does not act while CrowdSource enforcement only observes, and every
 * ruling lapses (`MtnConfig.feed.qualitySignals.juryLapse`).
 *
 * Pure.
 */

import type { Decision, TaxonomyCode } from '@crowdsource.you/contracts';
import { MtnConfig, type ModerationEnforcementMode } from '@mention/shared-types';

export const JUNK_FINDINGS: ReadonlySet<TaxonomyCode> = new Set<TaxonomyCode>([
  'integrity.spam',
  'integrity.scam',
  'integrity.fraud',
  'integrity.coordinated_manipulation',
  'platform_abuse.automation_abuse',
]);

/** Marks the stored reason of a ruling that is not final. */
const PROVISIONAL = 'provisional:';

export type JuryRuling =
  | { kind: 'junk'; reason: TaxonomyCode | `${typeof PROVISIONAL}${TaxonomyCode}` }
  | { kind: 'withdraw' }
  | { kind: 'ignore' };

export function juryRulingOf(
  decision: Pick<Decision, 'status' | 'outcome' | 'findings'>,
): JuryRuling {
  if (decision.status === 'superseded') return { kind: 'ignore' };
  if (decision.outcome !== 'violation') return { kind: 'withdraw' };
  // A finding may be about the reporter's or a reviewer's conduct instead.
  const finding = decision.findings.find(
    (held) =>
      JUNK_FINDINGS.has(held.code) &&
      (held.attribution === undefined || held.attribution === 'author'),
  );
  if (!finding) return { kind: 'withdraw' };
  const reason =
    decision.status === 'provisional' ? (`${PROVISIONAL}${finding.code}` as const) : finding.code;
  return { kind: 'junk', reason };
}

/**
 * Whether a kept ruling still speaks. Moderation that only observes takes
 * nothing down on a provisional ruling, so the quality judge acts on none
 * either; a final one it may.
 */
export function isRulingInForce(
  ruling: { reason: string | null; updatedAt: Date },
  context: { now: number; enforcementMode: ModerationEnforcementMode },
): boolean {
  const { provisionalMs, finalMs } = MtnConfig.feed.qualitySignals.juryLapse;
  const provisional = ruling.reason?.startsWith(PROVISIONAL) === true;
  if (provisional && context.enforcementMode === 'observe') return false;
  return context.now - ruling.updatedAt.getTime() < (provisional ? provisionalMs : finalMs);
}
