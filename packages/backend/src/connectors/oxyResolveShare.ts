/**
 * The shared-answer state of Oxy identity resolves (`oxyIdentity.ts`), in its
 * own module so that a caller that forgets answers (`activitypub/actor.service`
 * on a tombstone) does not depend on how a test doubles the resolve client.
 */
import type { ExternalIdentityProtocol, ResolveExternalIdentityResponse } from '@oxy.so/contracts';

/** What Mention asks Oxy to resolve: a handle, or an actor. */
export type ResolveInput =
  | { handle: string }
  | { actorUri: string; transportAcct?: string; protocol: ExternalIdentityProtocol };

type AskOxyResolve = (input: ResolveInput) => Promise<ResolveExternalIdentityResponse>;

/**
 * How long one verified answer from Oxy answers the same question again.
 *
 * Mention asked Oxy to resolve the same actor several times within moments:
 * 2,900 resolves in 30 minutes for 2,050 distinct actors (2026-11-29), from
 * the outbox sync, boost-author resolution, profile syncs and the WebFinger
 * fallback each asking for itself. Each resolve is a remote fetch by Oxy plus
 * a registry write, 330-540 ms. Within this window, and for concurrent callers,
 * they share one answer. Only a successful answer is shared; a refusal is asked
 * again, as before. Zero in tests (every scripted answer is read), unless a
 * test sets it.
 */
let resolveShareMs = process.env.NODE_ENV === 'test' ? 0 : 60_000;
/** Bound on remembered answers; the oldest is forgotten first. */
const MAX_SHARED_RESOLVES = 5_000;
const sharedResolves = new Map<string, { at: number; answer: ResolveExternalIdentityResponse }>();
const inFlightResolves = new Map<string, Promise<ResolveExternalIdentityResponse>>();
/**
 * Bumped by {@link forgetOxyResolvesFor}. An answer whose ask started before
 * the latest forget is returned to its own callers but never stored, so a read
 * that began before a tombstone cannot put the pre-Delete answer back.
 */
let forgetEpoch = 0;

/**
 * Forget every shared answer about `actorUri` (its actor keys, and any handle
 * key that resolved to it), and stop new callers joining a question about it
 * that is already in flight. Called when Mention learns the actor is gone
 * (tombstone) and before it re-reads a handle's holder to reclaim the handle:
 * both need Oxy's current answer, never one shared from before (Devin Review on
 * #2165: a pre-Delete answer replayed by handle reclamation reactivated the
 * deleted actor and refused the account that took its handle).
 */
export function forgetOxyResolvesFor(actorUri: string): void {
  forgetEpoch += 1;
  const actorKeyPrefix = JSON.stringify(['actor', actorUri]).slice(0, -1);
  for (const [key, entry] of sharedResolves) {
    if (
      key.startsWith(`${actorKeyPrefix},`) ||
      entry.answer.externalIdentity.actorUri === actorUri
    ) {
      sharedResolves.delete(key);
    }
  }
  for (const key of inFlightResolves.keys()) {
    if (key.startsWith(`${actorKeyPrefix},`)) inFlightResolves.delete(key);
  }
}

/** Test seam: the sharing window, and forgetting every shared answer. */
export function setOxyResolveShareMsForTests(ms: number): void {
  resolveShareMs = ms;
  sharedResolves.clear();
  inFlightResolves.clear();
}

/** One key per question: the same fields in the same order, whatever the caller built. */
function resolveKey(input: ResolveInput): string {
  return 'handle' in input
    ? JSON.stringify(['handle', input.handle])
    : JSON.stringify(['actor', input.actorUri, input.transportAcct ?? null, input.protocol]);
}

/**
 * `askOxyResolve`, shared: a concurrent caller joins the question in
 * flight, and a successful answer younger than {@link resolveShareMs} answers
 * the same question again. A rejection is never shared past its own callers.
 */
export async function shareOxyResolve(
  input: ResolveInput,
  askOxyResolve: AskOxyResolve,
): Promise<ResolveExternalIdentityResponse> {
  if (resolveShareMs <= 0) return askOxyResolve(input);
  const key = resolveKey(input);
  const shared = sharedResolves.get(key);
  if (shared && Date.now() - shared.at < resolveShareMs) return structuredClone(shared.answer);
  let pending = inFlightResolves.get(key);
  if (!pending) {
    const askedAt = Date.now();
    const askedInEpoch = forgetEpoch;
    pending = askOxyResolve(input)
      .then((answer) => {
        // A forget since this ask began: the answer may predate it, so it
        // answers only the callers that asked, and is not kept.
        if (askedInEpoch !== forgetEpoch) return answer;
        sharedResolves.delete(key);
        if (sharedResolves.size >= MAX_SHARED_RESOLVES) {
          const oldest = sharedResolves.keys().next().value;
          if (oldest !== undefined) sharedResolves.delete(oldest);
        }
        sharedResolves.set(key, { at: askedAt, answer });
        return answer;
      })
      .finally(() => {
        if (inFlightResolves.get(key) === pending) inFlightResolves.delete(key);
      });
    inFlightResolves.set(key, pending);
  }
  // Every caller gets its own copy: none can change another's answer.
  return structuredClone(await pending);
}
