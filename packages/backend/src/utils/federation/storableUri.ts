/**
 * The longest key a Postgres btree entry holds, in bytes: no id longer than this
 * is stored under a unique index, so none can name a stored row.
 */
export const MAX_STORABLE_URI_BYTES = 2_704;

/** Whether an id could name something stored here: Postgres holds it as indexed text. */
export function isStorableUri(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    !value.includes('\u0000') &&
    Buffer.byteLength(value) <= MAX_STORABLE_URI_BYTES
  );
}
