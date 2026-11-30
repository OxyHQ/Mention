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
 *    author.
 *  - `withdraw`: this revision says anything else (`no_violation` on appeal, a
 *    correction, an escalation, no consensus), so an earlier ruling of the case
 *    no longer stands.
 *  - `ignore`: a revision already superseded when it was delivered.
 *
 * Pure.
 */

import type { Decision, TaxonomyCode } from '@crowdsource.you/contracts';

export const JUNK_FINDINGS: ReadonlySet<TaxonomyCode> = new Set<TaxonomyCode>([
  'integrity.spam',
  'integrity.scam',
  'integrity.fraud',
  'integrity.coordinated_manipulation',
  'platform_abuse.automation_abuse',
]);

export type JuryRuling =
  | { kind: 'junk'; reason: TaxonomyCode }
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
  return finding ? { kind: 'junk', reason: finding.code } : { kind: 'withdraw' };
}
