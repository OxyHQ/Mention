import { subjectProductGrantSnapshotSchema } from '@oxy.so/contracts';
import type { ActingFor } from '@oxy.so/core/server';
import { getServiceOxyClient } from '../../utils/oxyHelpers';

const productId = 'mention';
const capabilityKey = 'plus';

/** Read the active account's Mention Plus entitlement, including Oxy One grants. */
export async function hasMentionPlus(subject: ActingFor): Promise<boolean> {
  const accountId = subject.accountId;
  const path = `/v1/products/${productId}/access/${encodeURIComponent(accountId)}/service-grants`;
  const reply = await getServiceOxyClient().actingFor(subject).request<unknown>('GET', path);
  const { access } = subjectProductGrantSnapshotSchema.parse(reply);
  if (access.subjectAccountId !== accountId || access.productId !== productId) {
    throw new Error('Mention Plus entitlement attribution differs');
  }
  return access.capabilities.some(
    ({ key, grantIds }) => key === capabilityKey && grantIds.length > 0,
  );
}
