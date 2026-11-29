/**
 * Which of some Oxy accounts are PROVABLY remote — the question a removal asks
 * before it treats content as somebody else's. "Local" is decided by Oxy, not by
 * this database: a Move or an identity projection points an actor row at a
 * person here.
 */

import { eq, sql } from 'drizzle-orm';
import { hasActorKeyPair } from '../../db/federation/actorKeyPairRepository';
import { getDb } from '../../db/postgres';
import { federatedFollows } from '../../db/schema/federation';
import { lookupOxyUsers, type OxyUserReadSource } from '../../utils/oxyUserLookup';

/** Returns the ids among `ids` that are PROVABLY remote. Anything else is treated as local. */
export type RemoteAccountClassifier = (ids: readonly string[]) => Promise<ReadonlySet<string>>;

/**
 * The default classifier: no `federated_actors` row means local; with one, Oxy
 * decides. Memoized for its own lifetime. Fails closed: an account Oxy did not
 * answer for is local.
 */
export function createRemoteAccountClassifier(
  lookup: typeof lookupOxyUsers = lookupOxyUsers,
  source: OxyUserReadSource = 'federation.retention',
): RemoteAccountClassifier {
  const remote = new Map<string, boolean>();
  return async (ids) => {
    const unknown = [...new Set(ids)].filter((id) => id && !remote.has(id));
    if (unknown.length > 0) {
      const rows = await getDb().execute<{ oxy_user_id: string }>(sql`
        select distinct oxy_user_id from federated_actors
        where oxy_user_id = any(${sql.param(unknown)}::text[])
      `);
      const withActorRow = new Set(rows.map((row) => row.oxy_user_id));
      for (const id of unknown) if (!withActorRow.has(id)) remote.set(id, false);
      const ask = unknown.filter((id) => withActorRow.has(id));
      if (ask.length > 0) {
        const answer = await lookup(ask, source).catch(() => null);
        const federated = new Set(
          (answer?.found ?? [])
            .filter((user) => user.type === 'federated' || user.isFederated === true)
            .map((user) => String(user.id)),
        );
        const failed = new Set((answer?.failed ?? ask).map(String));
        for (const id of ask) {
          // A failed answer is not remembered: the next call asks again.
          if (failed.has(id) && !federated.has(id)) continue;
          remote.set(id, federated.has(id));
        }
      }
    }
    return new Set(ids.filter((id) => remote.get(id) === true));
  };
}

/** Oxy could not be asked who owns a post a removal names: try the removal again. */
export class PostOwnershipUnknownError extends Error {
  constructor() {
    super('Oxy could not say who owns the post a removal names');
    this.name = 'PostOwnershipUnknownError';
  }
}

/** Rows only an account here leaves: a signing key of ours, or a follow edge held as the local side. */
async function hasLocalFootprint(oxyUserId: string): Promise<boolean> {
  if (await hasActorKeyPair(oxyUserId)) return true;
  const rows = await getDb()
    .select({ id: federatedFollows.id })
    .from(federatedFollows)
    .where(eq(federatedFollows.localUserId, oxyUserId))
    .limit(1);
  return rows.length > 0;
}

/**
 * Whether an account is a person (or account) HERE — the positive question a
 * single removal asks, where {@link RemoteAccountClassifier} asks the cautious
 * one. Oxy lists no archived or restricted account, and the account of an actor
 * that is gone is archived: for an unlisted one, only a local footprint counts,
 * so its origin can still take its posts down.
 *
 * Throws {@link PostOwnershipUnknownError} when Oxy cannot be asked.
 */
export async function isAccountHere(
  oxyUserId: string,
  lookup: typeof lookupOxyUsers = lookupOxyUsers,
): Promise<boolean> {
  const answer = await lookup([oxyUserId], 'federation.deletion').catch(() => null);
  if (!answer || answer.failed.length > 0) throw new PostOwnershipUnknownError();
  // One id was asked: a user answered under another id is the account it merged into.
  const [user] = answer.found;
  if (user) return !(user.type === 'federated' || user.isFederated === true);
  return hasLocalFootprint(oxyUserId);
}
