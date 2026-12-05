import type { SubjectProductAccess } from '@oxy.so/contracts';
import type { PlusOfferBinding } from './plusCheckout';

/** Whether an access answer for this account grants the Plus capability. */
export function includesPlus(
  access: SubjectProductAccess,
  accountId: string,
  binding: Pick<PlusOfferBinding, 'productId' | 'capabilityKey'>,
): boolean {
  if (access.subjectAccountId !== accountId || access.productId !== binding.productId)
    throw new Error('Account changed');
  return access.capabilities.some(
    (capability) => capability.key === binding.capabilityKey && capability.grantIds.length > 0,
  );
}
