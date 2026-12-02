import { apIri, createUrlBuilders, normalizeActorUsername } from '@oxy.so/federation';
import { sql } from 'drizzle-orm';
import { getDb, type Transaction } from '../../db/postgres';
import { primaryApType } from './apSchemas';

export const MENTION_MOVE_SOURCE = 'mention.earth';
export const MENTION_MOVE_DESTINATION = 'mention.org';
export const MOVE_FOLLOW_ID_PREFIX = ':mention-org-move:';

export function readMoveFollow(value: unknown, verifiedActor: string) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const activity = value as Record<string, unknown>;
  const type = primaryApType(activity.type);
  if (type !== 'Follow' && type !== 'Undo') return null;
  const follow = type === 'Follow' ? activity : activity.object;
  if (!follow || typeof follow !== 'object' || Array.isArray(follow)) return null;
  const record = follow as Record<string, unknown>;
  if (primaryApType(record.type) !== 'Follow' || apIri(record.actor) !== verifiedActor) return null;
  const id = apIri(record.id);
  const target = apIri(record.object);
  if (!id || !target) return null;
  const match = /^https:\/\/([^/]+)\/ap\/users\/([^/]+)$/.exec(target);
  if (!match) return null;
  const [, domain, rawUsername] = match;
  const username = normalizeActorUsername(rawUsername);
  if (!username || target !== createUrlBuilders(domain).actor(username)) return null;
  return { type, id, target, domain, username };
}

/** Serialize the old Undo and the new Follow against the same Oxy edge. */
export function withMoveFollowLock<T>(
  localAccountId: string,
  remoteActor: string,
  work: (tx: Transaction) => Promise<T>,
): Promise<T> {
  const key = `federation-follow:${localAccountId}:${remoteActor}`;
  return getDb().transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${key}, 0))`);
    return work(tx);
  });
}
