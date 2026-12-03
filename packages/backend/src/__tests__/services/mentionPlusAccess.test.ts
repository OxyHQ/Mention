import { OxyApiError } from '@oxy.so/core';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { hasMentionPlus } from '../../services/accounts/mentionPlusAccess';

const request = vi.hoisted(() => vi.fn());
const actingFor = vi.hoisted(() => vi.fn(() => ({ request })));
vi.mock('../../utils/oxyHelpers', () => ({ getServiceOxyClient: () => ({ actingFor }) }));

const subject = { accountId: '000000000000000000000001' };

describe('Mention Plus grant lookup', () => {
  beforeEach(() => {
    request.mockReset();
    actingFor.mockClear();
  });

  it('returns false for a verified empty grant snapshot', async () => {
    request.mockResolvedValue({
      schemaVersion: 1,
      access: {
        schemaVersion: 1,
        subjectAccountId: subject.accountId,
        productId: 'mention',
        evaluatedAt: '2026-12-03T00:00:00.000Z',
        capabilities: [],
        quotas: [],
        conflicts: [],
      },
      grants: [],
    });
    await expect(hasMentionPlus(subject)).resolves.toBe(false);
    expect(request).toHaveBeenCalledWith(
      'GET',
      `/v1/products/mention/access/${subject.accountId}/service-grants`,
    );
  });

  it.each([
    new OxyApiError('Product access is unavailable', { status: 404, code: 'NOT_FOUND' }),
    new OxyApiError('The account is not available', { status: 403, code: 'forbidden' }),
  ])('treats a product access refusal as denied: $message', async (error) => {
    request.mockRejectedValue(error);
    await expect(hasMentionPlus(subject)).resolves.toBe(false);
  });

  it.each([
    new OxyApiError('Resource not found', { status: 404, code: 'NOT_FOUND' }),
    new OxyApiError('Ledger unavailable', { status: 503, code: 'SERVICE_UNAVAILABLE' }),
  ])('propagates an unexpected upstream failure: $message', async (error) => {
    request.mockRejectedValue(error);
    await expect(hasMentionPlus(subject)).rejects.toBe(error);
  });

  it('fails closed when the grant response is malformed', async () => {
    request.mockResolvedValue({ schemaVersion: 1, grants: [] });
    await expect(hasMentionPlus(subject)).rejects.toThrow();
  });
});
