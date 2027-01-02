/** A statement is one opaque path segment, at most 64 characters. */
export function validStatementId(id: string) {
  return id.length > 0 && id.length <= 64 && !/[\\/?#\s]/.test(id) && id !== '.' && id !== '..';
}
