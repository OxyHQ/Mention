import { subjectProductGrantSnapshotSchema } from '@oxy.so/contracts';
import { OxyApiError } from '@oxy.so/core';
import type { ActingFor } from '@oxy.so/core/server';
import { getServiceOxyClient } from '../../utils/oxyHelpers';

const productId = 'mention';
const capabilityKey = 'plus';

/** Read the active account's Mention Plus entitlement, including Oxy One grants. */
export async function hasMentionPlus(subject: ActingFor): Promise<boolean> {
  const accountId = subject.accountId;
  const path = `/v1/products/${productId}/access/${encodeURIComponent(accountId)}/service-grants`;
  const client = getServiceOxyClient().actingFor(subject);
  let reply: unknown;
  try {
    reply = await client.request<unknown>('GET', path);
  } catch (error) {
    // Oxy conceals product access from an unauthorized requester with this
    // specific 404. Treat the refusal as no access; missing routes and ledger
    // failures still surface as outages.
    if (
      error instanceof OxyApiError &&
      ((error.status === 403 && error.code === 'FORBIDDEN') ||
        (error.status === 404 &&
          error.code === 'NOT_FOUND' &&
          error.message === 'Product access is unavailable'))
    ) {
      return false;
    }
    throw error;
  }
  const { access } = subjectProductGrantSnapshotSchema.parse(reply);
  if (access.subjectAccountId !== accountId || access.productId !== productId) {
    throw new Error('Mention Plus entitlement attribution differs');
  }
  return access.capabilities.some(
    ({ key, grantIds }) => key === capabilityKey && grantIds.length > 0,
  );
}
