import { createHash, randomInt } from 'node:crypto';

/**
 * Record keys for the records Mention writes (atproto TIDs): 64 bits, the top
 * one zero, then 53 bits of microseconds since the epoch and 10 bits of clock
 * id, written as 13 characters of base32-sortable.
 *
 * A post's key is DERIVED from the post (its time and its id), never drawn at
 * random: a write that died after the PDS took it and before the mapping row
 * was saved is retried onto the same key, so it replaces its own record instead
 * of publishing the post twice. Its time is the post's own, so a backdated
 * history post sorts where it was written.
 */

const BASE32_SORTABLE = '234567abcdefghijklmnopqrstuvwxyz';

/** The TID of a time (microseconds since the epoch) and a clock id (0–1023). */
export function tidFrom(micros: bigint, clockId: number): string {
  let value = ((micros & ((1n << 53n) - 1n)) << 10n) | BigInt(clockId & 1023);
  let out = '';
  for (let i = 0; i < 13; i++) {
    out = BASE32_SORTABLE[Number(value & 31n)] + out;
    value >>= 5n;
  }
  return out;
}

/** Whether `value` is a well-formed TID. */
export function isTid(value: string): boolean {
  return /^[234567abcdefghij][234567abcdefghijklmnopqrstuvwxyz]{12}$/.test(value);
}

/**
 * The key of a local post's record: its creation time, with the sub-millisecond
 * part and the clock id taken from its id, so two posts made in the same
 * millisecond still get different keys.
 */
export function postRecordKey(postId: string, createdAt: Date): string {
  const digest = createHash('sha256').update(postId).digest();
  const subMillis = digest.readUInt16BE(0) % 1000;
  const clockId = digest.readUInt16BE(2) % 1024;
  return tidFrom(BigInt(createdAt.getTime()) * 1000n + BigInt(subMillis), clockId);
}

/** A fresh key for a like, a repost or a follow, fixed when its write is queued. */
export function newRecordKey(now: number = Date.now()): string {
  return tidFrom(BigInt(now) * 1000n + BigInt(randomInt(1000)), randomInt(1024));
}
