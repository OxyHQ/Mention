/**
 * Which of some Oxy accounts are PROVABLY remote — the question a removal asks
 * before it treats content as somebody else's. "Local" is decided by Oxy, not by
 * this database: a Move or an identity projection points an actor row at a
 * person here.
 */

import { sql } from 'drizzle-orm';
import { getDb } from '../../db/postgres';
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
