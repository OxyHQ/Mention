import type { SignatureEvaluation, SignaturePolicy } from '@oxy.so/federation';
import { metrics } from '../../utils/metrics';

/**
 * What an inbound HTTP Signature must cover at the `/ap` inboxes.
 *
 * The minimum itself and its evaluation live in `@oxy.so/federation`
 * (`signaturePolicy`); this module binds Mention's switch
 * (`FEDERATION_SIGNATURE_POLICY`) to it and counts what it evaluates. How to
 * read the counts: docs/federation-behaviors.md.
 */

/**
 * How many software/host pairs one process names in
 * `federation_signature_violation_total`. The metric's series ceiling is
 * computed from this (`utils/metrics.ts`).
 */
export const MAX_NAMED_SENDERS = 64;

/** A host a metric label can carry as it is; anything else is `other`. */
const LABEL_HOST_PATTERN = /^[a-z0-9_.:-]{1,64}$/;

/** The policy's `onEvaluation` sink, with the senders it has named so far. */
export function createSignatureEvaluationRecorder(): (evaluation: SignatureEvaluation) => void {
  const namedSenders = new Set<string>();

  /**
   * The `sender_host` label. A rejected evaluation is unauthenticated input, so
   * the host it claims is never recorded and never takes a place from a sender
   * that proved its key.
   */
  function senderHostLabel({ outcome, software, senderHost }: SignatureEvaluation): string {
    if (outcome !== 'accepted') return 'unauthenticated';
    if (!senderHost || !LABEL_HOST_PATTERN.test(senderHost)) return 'other';
    const sender = `${software} ${senderHost}`;
    if (!namedSenders.has(sender)) {
      if (namedSenders.size >= MAX_NAMED_SENDERS) return 'other';
      namedSenders.add(sender);
    }
    return senderHost;
  }

  return (evaluation) => {
    const { mode, outcome, software, violations } = evaluation;
    metrics.incrementCounter('federation_signature_evaluation_total', 1, {
      mode,
      outcome,
      software,
      compliant: violations.length === 0 ? 'true' : 'false',
    });
    if (violations.length === 0) return;
    const sender_host = senderHostLabel(evaluation);
    for (const violation of violations) {
      metrics.incrementCounter('federation_signature_violation_total', 1, {
        mode,
        outcome,
        software,
        sender_host,
        violation,
      });
    }
  };
}

/**
 * The actor router's `inbound.signaturePolicy` for a switch value; `off` is no
 * policy at all.
 */
export function buildInboundSignaturePolicy({
  mode,
  expectedHosts,
}: {
  mode: 'off' | 'report' | 'enforce';
  expectedHosts: readonly string[];
}): SignaturePolicy | undefined {
  if (mode === 'off') return undefined;
  return {
    mode,
    expectedHosts: [...new Set(expectedHosts.map((host) => host.toLowerCase()))],
    onEvaluation: createSignatureEvaluationRecorder(),
  };
}
