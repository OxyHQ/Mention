import { getNormalizedUserHandle } from '@oxy.so/core';
import { findActiveAccountsByUsers } from '../../../db/atproto/accountRepository';
import { findActorsByOxyUserIds } from '../../../db/federation/actorRepository';
import { lookupOxyUsers } from '../../../utils/oxyUserLookup';
import type { MentionTarget } from './richText';

/**
 * Who each mentioned Oxy user is on Bluesky, for the post's `#mention` facets.
 * In at most three batched reads, the same sources the ActivityPub Note builder
 * resolves mentions from:
 *
 * 1. a Bluesky account (`federated_actors`, protocol `atproto`): its DID and
 *    handle; any other federated actor: its acct, as plain text;
 * 2. a Mention user with an active account: its DID and `mention.earth` handle;
 * 3. anyone else: their Oxy handle, as plain text.
 *
 * An id that resolves to nobody is absent, and its placeholder is dropped, as
 * the Note builder drops it.
 */
export async function resolveMentionTargets(
  ids: readonly string[],
): Promise<Map<string, MentionTarget>> {
  const targets = new Map<string, MentionTarget>();
  const unique = [...new Set(ids.filter(Boolean))];
  if (unique.length === 0) return targets;

  for (const actor of await findActorsByOxyUserIds(unique)) {
    if (!actor.oxyUserId || !actor.acct) continue;
    targets.set(
      actor.oxyUserId,
      actor.protocol === 'atproto' ? { label: actor.acct, did: actor.uri } : { label: actor.acct },
    );
  }

  const local = unique.filter((id) => !targets.has(id));
  if (local.length === 0) return targets;
  const accounts = await findActiveAccountsByUsers(local);
  for (const [id, account] of accounts)
    targets.set(id, { label: account.handle, did: account.did });

  const rest = local.filter((id) => !targets.has(id));
  if (rest.length === 0) return targets;
  // A failed lookup throws: the write is retried rather than published with the
  // mention missing for good.
  const { found } = await lookupOxyUsers(rest, 'federation.follow_delivery');
  for (const user of found) {
    const handle = getNormalizedUserHandle(user);
    if (user.id && handle) targets.set(String(user.id), { label: handle });
  }
  return targets;
}
