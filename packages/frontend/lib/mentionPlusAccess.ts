import { parseContract, subjectProductAccessQueryCheck } from '@oxy.so/contracts/client';
import type { OxyServices } from '@oxy.so/core';
import { MENTION_PLUS_PRODUCT_ID, MENTION_PLUS_CAPABILITY_KEY } from '@/config';
import type { PlusOfferBinding } from '@/lib/payments/plusCheckout';

export function includesPlus(
  access: import('@oxy.so/contracts').SubjectProductAccess,
  accountId: string,
  binding: Pick<PlusOfferBinding, 'productId' | 'capabilityKey'>,
): boolean {
  if (access.subjectAccountId !== accountId || access.productId !== binding.productId)
    throw new Error('Account changed');
  return access.capabilities.some(
    (capability) => capability.key === binding.capabilityKey && capability.grantIds.length > 0,
  );
}

export const mentionPlusAccessBinding =
  MENTION_PLUS_PRODUCT_ID && MENTION_PLUS_CAPABILITY_KEY
    ? { productId: MENTION_PLUS_PRODUCT_ID, capabilityKey: MENTION_PLUS_CAPABILITY_KEY }
    : null;

/** Authoritative for both individual and bundled access. The caller owns the
 * active session and must recheck it before using an asynchronous answer. */
export async function readMentionPlusAccess(
  oxyServices: Pick<OxyServices, 'billing'>,
  accountId: string,
): Promise<boolean> {
  const binding = mentionPlusAccessBinding;
  if (!accountId || !binding) return false;
  const access = await oxyServices.billing.productAccess(
    parseContract(subjectProductAccessQueryCheck, {
      schemaVersion: 1,
      subjectAccountId: accountId,
      productId: binding.productId,
    }),
  );
  return includesPlus(access, accountId, binding);
}
