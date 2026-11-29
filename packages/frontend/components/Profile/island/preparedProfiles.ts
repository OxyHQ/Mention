/** The profile islands a tap composed ahead (`prepareProfileIsland`), by handle (lowercased): their keys. */
const prepared = new Map<string, string>();

export function rememberPreparedProfile(handle: string, key: string): void {
  prepared.set(handle.replace(/^@/, '').toLowerCase(), key);
}

/** The key of the profile island a tap composed for `handle`, if one did. */
export function preparedProfileKey(handle: string | undefined): string | undefined {
  return handle ? prepared.get(handle.replace(/^@/, '').toLowerCase()) : undefined;
}
