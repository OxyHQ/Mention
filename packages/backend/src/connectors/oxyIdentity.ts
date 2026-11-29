import {
  lookupExternalIdentitiesResponseSchema,
  resolveExternalIdentityResponseSchema,
  type ExternalIdentityProtocol,
  type ResolveExternalIdentityResponse,
} from '@oxy.so/contracts';
import { getServiceOxyClient } from '../utils/oxyHelpers';
import { oxyErrorDetails, oxyErrorStatus } from '../services/media/oxyFiles/oxyErrors';

type ResolveInput =
  | { handle: string }
  | { actorUri: string; transportAcct?: string; protocol: ExternalIdentityProtocol };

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
 * {@link askOxyResolve}, shared: a concurrent caller joins the question in
 * flight, and a successful answer younger than {@link resolveShareMs} answers
 * the same question again. A rejection is never shared past its own callers.
 */
async function requestOxyResolve(input: ResolveInput): Promise<ResolveExternalIdentityResponse> {
  if (resolveShareMs <= 0) return askOxyResolve(input);
  const key = resolveKey(input);
  const shared = sharedResolves.get(key);
  if (shared && Date.now() - shared.at < resolveShareMs) return structuredClone(shared.answer);
  let pending = inFlightResolves.get(key);
  if (!pending) {
    const askedAt = Date.now();
    pending = askOxyResolve(input)
      .then((answer) => {
        sharedResolves.delete(key);
        if (sharedResolves.size >= MAX_SHARED_RESOLVES) {
          const oldest = sharedResolves.keys().next().value;
          if (oldest !== undefined) sharedResolves.delete(oldest);
        }
        sharedResolves.set(key, { at: askedAt, answer });
        return answer;
      })
      .finally(() => {
        inFlightResolves.delete(key);
      });
    inFlightResolves.set(key, pending);
  }
  // Every caller gets its own copy: none can change another's answer.
  return structuredClone(await pending);
}

/** Oxy's resolve answer, checked against the contract and its own canonical user. */
async function askOxyResolve(input: ResolveInput): Promise<ResolveExternalIdentityResponse> {
  const response = await getServiceOxyClient().serviceRequest<unknown>(
    'POST',
    '/federation/identities/resolve',
    input,
  );
  const resolved = resolveExternalIdentityResponseSchema.parse(response);
  if (resolved.externalIdentity.userId !== resolved.user.id) {
    throw new Error('Oxy returned an inconsistent external identity');
  }
  return resolved;
}

/** Oxy verifies the source actor and owns its public identity and profile. */
export async function resolveOxyIdentity(
  input: ResolveInput,
): Promise<ResolveExternalIdentityResponse> {
  const resolved = await requestOxyResolve(input);
  if ('actorUri' in input && resolved.externalIdentity.actorUri !== input.actorUri) {
    throw new Error('Oxy returned an inconsistent external identity');
  }
  return resolved;
}

/** An Oxy answer that carries the source document Oxy fetched for it. */
export type ObservedOxySource = ResolveExternalIdentityResponse & {
  sourceDocument: Record<string, unknown>;
};

/**
 * One fresh read of a source actor, through Oxy: Oxy fetches the actor (a
 * signed, DNS-pinned GET, or `getProfile` for a DID), verifies it, and answers
 * with the identity AND the document it read. This is the only fetch of that
 * actor a Mention profile sync makes — Mention reads banner, counts, profile
 * fields, flags, inbox and keys from `sourceDocument` rather than asking the
 * source a second time. Oxy fetching independently is the security property
 * (it never trusts a document a caller hands it); Mention fetching too was the
 * duplicate.
 *
 * `status` is the source's own answer when Oxy could not verify it (410: the
 * actor is gone), 404 when Oxy refused it for any other reason. The resolved
 * source may differ from `actorUri` after a redirect; it is bound to the
 * document Oxy read (`sourceDocument` names it), and callers apply their own
 * origin rules to it.
 */
export async function observeOxySource(input: {
  actorUri: string;
  transportAcct?: string;
  protocol: ExternalIdentityProtocol;
}): Promise<{ status: number; resolved?: ObservedOxySource }> {
  let resolved: ResolveExternalIdentityResponse;
  try {
    resolved = await requestOxyResolve(input);
  } catch (error) {
    if (oxyErrorStatus(error) !== 404) throw error;
    const sourceStatus = oxyErrorDetails(error)?.sourceStatus;
    return { status: typeof sourceStatus === 'number' ? sourceStatus : 404 };
  }
  const { sourceDocument } = resolved;
  if (!sourceDocument) throw new Error('Oxy answered an actor resolve without the source document');
  return { status: 200, resolved: { ...resolved, sourceDocument } };
}

/** Read current Oxy proof without causing source discovery or minting identities. */
export async function lookupOxyIdentities(identifiers: string[]) {
  const response = await getServiceOxyClient().serviceRequest<unknown>(
    'POST',
    '/federation/identities/lookup',
    { identifiers },
  );
  return lookupExternalIdentitiesResponseSchema.parse(response).identities;
}
