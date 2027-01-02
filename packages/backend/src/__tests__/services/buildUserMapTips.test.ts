import { beforeEach, describe, expect, it, vi } from 'vitest';
import { resetTipEligibility } from '../../services/tips/tipEligibility';

const mocks = vi.hoisted(() => ({
  resolveUserSummaries: vi.fn(),
  findReceivingCreatorIds: vi.fn(),
}));

vi.mock('../../services/posts/postHydration/userSummaries', () => ({
  resolveUserSummaries: mocks.resolveUserSummaries,
  resolveOrphanFederatedAuthors: vi.fn(async () => new Map()),
}));
vi.mock('../../db/tips/tipRepository', () => ({
  findReceivingCreatorIds: mocks.findReceivingCreatorIds,
}));

import { buildUserMap } from '../../services/posts/postHydration/authorMaps';
import type { HydratedGraphNode } from '../../services/posts/postHydration/types';

const node = (author: string) =>
  ({
    post: {
      id: `post-${author}`,
      oxyUserId: author,
      authorship: [{ oxyUserId: author, role: 'owner', status: 'accepted' }],
      mentions: [],
    },
  }) as unknown as HydratedGraphNode;

beforeEach(() => {
  vi.clearAllMocks();
  mocks.resolveUserSummaries.mockImplementation(
    async (ids: string[]) =>
      new Map(ids.map((id) => [id, { user: { id, username: `u-${id}`, name: {} } }])),
  );
  resetTipEligibility();
  mocks.findReceivingCreatorIds.mockImplementation(async (ids: string[]) =>
    ids.filter((id) => id === 'creator'),
  );
});

describe('buildUserMap and tips', () => {
  it('stamps tipsEnabled on the authors who receive tips, in one read for the page', async () => {
    const users = await buildUserMap([node('creator'), node('plain')]);
    expect(users.get('creator')?.tipsEnabled).toBe(true);
    expect(users.get('plain')?.tipsEnabled).toBeUndefined();
    expect(mocks.findReceivingCreatorIds).toHaveBeenCalledTimes(1);
    expect(mocks.findReceivingCreatorIds.mock.calls[0][0].sort()).toEqual(['creator', 'plain']);
  });

  it('reads no tip eligibility at all when the caller has no Tip action to draw', async () => {
    const users = await buildUserMap([node('creator')], undefined, { tipEligibility: false });
    expect(users.get('creator')?.tipsEnabled).toBeUndefined();
    expect(mocks.findReceivingCreatorIds).not.toHaveBeenCalled();
  });

  it('never fails a page because eligibility could not be read', async () => {
    mocks.findReceivingCreatorIds.mockRejectedValue(new Error('pool exhausted'));
    const users = await buildUserMap([node('creator')]);
    expect(users.get('creator')).toMatchObject({ id: 'creator' });
    expect(users.get('creator')?.tipsEnabled).toBeUndefined();
  });
});
