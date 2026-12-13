import { hkdfSync } from 'node:crypto';
import { getMediaHmacRoot } from '../../../config';

/**
 * The password of an account on Mention's PDS, derived and never stored
 * (docs/bluesky-native.md#who-holds-which-key): HKDF-SHA256 over
 * `MENTION_PRIVATE_KEY` with its own label and the account's Oxy id. A database
 * dump opens nothing. If the root secret is ever rotated, a failed sign-in
 * resets the password to the new value through the admin API.
 */
export function pdsAccountPassword(oxyUserId: string): string {
  const root = getMediaHmacRoot();
  if (!root) throw new Error('MENTION_PRIVATE_KEY is not configured');
  return Buffer.from(
    hkdfSync('sha256', root, Buffer.alloc(0), `atproto-pds-account|${oxyUserId}`, 32),
  ).toString('base64url');
}
