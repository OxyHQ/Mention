import { getServiceOxyClient } from '../../../utils/oxyHelpers';

/**
 * Oxy's side of an account's identity (oxy `routes/federation.ts`, "Mention's
 * Bluesky identities"): Oxy holds the rotation key and records the DID.
 */

/** The account's rotation public key (`did:key`), created by Oxy on first use. */
export async function oxyRotationKey(oxyUserId: string): Promise<string> {
  const response = await getServiceOxyClient().serviceRequest<{ rotationKey?: unknown }>(
    'POST',
    `/federation/atproto/identities/${encodeURIComponent(oxyUserId)}/rotation-key`,
  );
  if (typeof response?.rotationKey !== 'string' || !response.rotationKey.startsWith('did:key:')) {
    throw new Error('Oxy answered no rotation key');
  }
  return response.rotationKey;
}

/** Tell Oxy the account's DID and handle; Oxy checks them against PLC. */
export async function registerWithOxy(
  oxyUserId: string,
  did: string,
  handle: string,
): Promise<void> {
  await getServiceOxyClient().serviceRequest(
    'PUT',
    `/federation/atproto/identities/${encodeURIComponent(oxyUserId)}`,
    { did, handle },
  );
}
