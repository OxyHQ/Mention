/**
 * When a row's id was minted. Both id shapes Mention stores carry it: a UUID v7
 * (48 leading bits of Unix milliseconds) and, for rows from before the cutover,
 * an ObjectId (32 leading bits of Unix seconds). `undefined` for anything else.
 */

const UUID_V7 = /^([0-9a-f]{8})-([0-9a-f]{4})-7[0-9a-f]{3}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const OBJECT_ID = /^([0-9a-f]{8})[0-9a-f]{16}$/i;

export function idTimestampMs(id: string): number | undefined {
  const v7 = UUID_V7.exec(id);
  if (v7) return Number.parseInt(`${v7[1]}${v7[2]}`, 16);
  const objectId = OBJECT_ID.exec(id);
  return objectId ? Number.parseInt(objectId[1], 16) * 1000 : undefined;
}
