import { OxyApiError } from '@oxy.so/core';
import { getServiceOxyClient } from '../../../utils/oxyHelpers';

/**
 * Oxy's side of an account's identity (oxy `routes/federation.ts`, "Mention's
 * Bluesky identities"): Oxy holds the rotation key and records the DID.
 */

/**
 * The person proved they own a Bluesky account (an Oxy linked account): they
 * bring THAT account to Mention (the migration, docs/bluesky-native.md phase 2)
 * and never get a second identity.
 */
export class LinkedBlueskyAccount extends Error {
  constructor() {
    super('The account has linked its own Bluesky account');
    this.name = 'LinkedBlueskyAccount';
  }
}

/**
 * The account's rotation public key (`did:key`), created by Oxy on first use.
 * Throws {@link LinkedBlueskyAccount} when Oxy refuses because the person has
 * linked their own Bluesky account.
 */
export async function oxyRotationKey(oxyUserId: string): Promise<string> {
  let response: { rotationKey?: unknown } | undefined;
  try {
    response = await getServiceOxyClient().serviceRequest<{ rotationKey?: unknown }>(
      'POST',
      `/federation/atproto/identities/${encodeURIComponent(oxyUserId)}/rotation-key`,
    );
  } catch (error) {
    if (
      error instanceof OxyApiError &&
      error.status === 409 &&
      error.details?.reason === 'linked_atproto_account'
    ) {
      throw new LinkedBlueskyAccount();
    }
    throw error;
  }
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
