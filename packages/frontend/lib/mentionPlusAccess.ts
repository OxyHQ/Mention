import { parseContract, subjectProductAccessQueryCheck } from '@oxy.so/contracts/client';
import type { OxyServices } from '@oxy.so/core';
import { MENTION_PLUS_PRODUCT_ID, MENTION_PLUS_CAPABILITY_KEY } from '@/config';
import { includesPlus } from '@/lib/payments/plusCheckout';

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
