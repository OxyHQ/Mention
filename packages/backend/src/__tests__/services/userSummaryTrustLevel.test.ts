import { describe, it, expect, vi } from 'vitest';
import type { User as OxyUser } from '@oxy.so/core';

// The identity cache and Oxy clients are reached only by the resolvers, not by the
// pure mapping under test; stub them so importing the module builds no live client.
vi.mock('../../runtime/oxyClient', () => ({ getRuntimeOxyClient: () => ({}) }));
vi.mock('../../utils/oxyHelpers', () => ({ getServiceOxyClient: () => ({}) }));
vi.mock('../../services/accounts/userSummaryCache', () => ({
  mget: vi.fn(),
  mset: vi.fn(),
  invalidate: vi.fn(),
}));

import { toCachedUser } from '../../services/posts/postHydration/userSummaries';

const oxyUser = (extra: Record<string, unknown>) =>
  ({ id: 'u1', username: 'alice', name: { displayName: 'Alice' }, ...extra }) as OxyUser;

describe('PostUser.trustLevel', () => {
  it.each([0, 1, 4])('passes a valid level (%s) through', (level) => {
    expect(toCachedUser('u1', oxyUser({ trustLevel: level })).user.trustLevel).toBe(level);
  });

  it.each([5, -1, 1.5, '3', null, undefined])('drops %s instead of clamping it', (level) => {
    expect(toCachedUser('u1', oxyUser({ trustLevel: level })).user.trustLevel).toBeUndefined();
  });
});
