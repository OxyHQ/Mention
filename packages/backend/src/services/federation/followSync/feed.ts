/**
 * Mention's reads of Oxy's follow feed (Oxy ADR 0069): which local accounts'
 * follows of remote accounts changed, what is true of a pair now, and every such
 * follow there is.
 *
 * Oxy answers only the attested workload of Mention's BACKEND task and names no
 * account, so these run there: the leader job, its retry worker and the
 * divergence report. Nothing here sends a person's session, a scope or an API
 * key. The response shapes are `@oxy.so/contracts`' and are parsed, so a shape
 * this code does not understand fails the read instead of being acted on.
 */

import {
  FEDERATION_FOLLOW_CHANGES_MAX_LIMIT,
  FEDERATION_FOLLOW_EDGES_MAX_LIMIT,
  FEDERATION_FOLLOW_STATES_MAX_PAIRS,
  federationFollowChangesResponseSchema,
  federationFollowEdgesResponseSchema,
  federationFollowStatesResponseSchema,
  type FederationFollowChangesResponse,
  type FederationFollowEdgesResponse,
  type FederationFollowPair,
  type FederationFollowState,
} from '@oxy.so/contracts';
import { getServiceOxyClient } from '../../../utils/oxyHelpers';

/** One attempt of one read. The caller owns retrying. */
const READ_TIMEOUT_MS = 10_000;

export interface FollowReadOptions {
  /** Bound on the request, for a caller a person is waiting on. */
  timeoutMs?: number;
}

/**
 * Never answered from the SDK's response cache: the same `after` must see what
 * has happened since, and a state is only worth acting on while it is current.
 */
function requestOptions(options: FollowReadOptions = {}) {
  return {
    cache: false,
    deduplicate: false,
    retry: false,
    timeout: options.timeoutMs ?? READ_TIMEOUT_MS,
  };
}

/**
 * The instant a feed cursor (a uuid v7) names. What is logged about a cursor:
 * the logger redacts a bare id, and the time says what it covers.
 */
export function followCursorTime(cursor: string): Date {
  return new Date(Number.parseInt(cursor.replaceAll('-', '').slice(0, 12), 16));
}

/** The key two accounts are asked about under. */
export function followPairKey(pair: FederationFollowPair): string {
  return `${pair.followerId} ${pair.targetId}`;
}

/** One page of the changes after `after` (a cursor Oxy returned, or `head`). */
export async function readFollowChanges(after: string): Promise<FederationFollowChangesResponse> {
  const query = new URLSearchParams({
    after,
    limit: String(FEDERATION_FOLLOW_CHANGES_MAX_LIMIT),
  });
  const response = await getServiceOxyClient().serviceRequest<unknown>(
    'GET',
    `/federation/follow-changes?${query}`,
    undefined,
    requestOptions(),
  );
  return federationFollowChangesResponseSchema.parse(response);
}

/**
 * What is true of each pair now, keyed by {@link followPairKey}. Rejects unless
 * every pair asked about is answered.
 */
export async function readFollowStates(
  pairs: readonly FederationFollowPair[],
  options: FollowReadOptions = {},
): Promise<Map<string, FederationFollowState>> {
  const states = new Map<string, FederationFollowState>();
  for (let from = 0; from < pairs.length; from += FEDERATION_FOLLOW_STATES_MAX_PAIRS) {
    const asked = pairs
      .slice(from, from + FEDERATION_FOLLOW_STATES_MAX_PAIRS)
      .map(({ followerId, targetId }) => ({ followerId, targetId }));
    const response = await getServiceOxyClient().serviceRequest<unknown>(
      'POST',
      '/federation/follow-states',
      { pairs: asked },
      requestOptions(options),
    );
    for (const state of federationFollowStatesResponseSchema.parse(response).states) {
      states.set(followPairKey(state), state);
    }
  }
  if (pairs.some((pair) => !states.has(followPairKey(pair)))) {
    throw new Error('Oxy did not answer every follow pair asked about');
  }
  return states;
}

/** One page of the walk over every local follow of a remote account. */
export async function readFollowEdges(after?: string): Promise<FederationFollowEdgesResponse> {
  const query = new URLSearchParams({ limit: String(FEDERATION_FOLLOW_EDGES_MAX_LIMIT) });
  if (after !== undefined) query.set('after', after);
  const response = await getServiceOxyClient().serviceRequest<unknown>(
    'GET',
    `/federation/follow-edges?${query}`,
    undefined,
    requestOptions(),
  );
  return federationFollowEdgesResponseSchema.parse(response);
}
