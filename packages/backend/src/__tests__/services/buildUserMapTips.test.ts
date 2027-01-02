import { beforeEach, describe, expect, it, vi } from 'vitest';
import { resetTipEligibility } from '../../services/tips/tipEligibility';

const mocks = vi.hoisted(() => ({
  resolveUserSummaries: vi.fn(),
  findTipDecliningIds: vi.fn(),
}));

vi.mock('../../services/posts/postHydration/userSummaries', () => ({
  resolveUserSummaries: mocks.resolveUserSummaries,
  resolveOrphanFederatedAuthors: vi.fn(async () => new Map()),
}));
vi.mock('../../db/tips/tipRepository', () => ({
  findTipDecliningIds: mocks.findTipDecliningIds,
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
  // `declined` switched tips off in Settings; everyone else takes them, and nobody linked or opted in anything.
  mocks.findTipDecliningIds.mockImplementation(async (ids: string[]) =>
    ids.filter((id) => id === 'declined'),
  );
});

describe('buildUserMap and tips', () => {
  it('stamps tipsEnabled on every native author who has not switched tips off, in one read for the page', async () => {
    const users = await buildUserMap([node('creator'), node('declined'), node('plain')]);
    expect(users.get('creator')?.tipsEnabled).toBe(true);
    expect(users.get('plain')?.tipsEnabled).toBe(true);
    expect(users.get('declined')?.tipsEnabled).toBeUndefined();
    expect(mocks.findTipDecliningIds).toHaveBeenCalledTimes(1);
    expect(mocks.findTipDecliningIds.mock.calls[0][0].sort()).toEqual([
      'creator',
      'declined',
      'plain',
    ]);
  });

  it('stamps from the settings read the hydration already made, with NO query of its own', async () => {
    const users = await buildUserMap(
      [node('creator'), node('declined'), node('mentioned')],
      undefined,
      {
        // `creator` and `declined` are post authors the privacy read covered; `mentioned` is not an author.
        tipKnown: { known: new Set(['creator', 'declined']), declining: new Set(['declined']) },
      },
    );
    expect(users.get('creator')?.tipsEnabled).toBe(true);
    expect(users.get('declined')?.tipsEnabled).toBeUndefined();
    expect(users.get('mentioned')?.tipsEnabled).toBeUndefined();
    expect(mocks.findTipDecliningIds).not.toHaveBeenCalled();
  });

  it('never stamps a federated author, which has no Oxy wallet', async () => {
    mocks.resolveUserSummaries.mockImplementation(
      async (ids: string[]) =>
        new Map(
          ids.map((id) => [
            id,
            { user: { id, username: `u-${id}`, name: {}, isFederated: id === 'remote' } },
          ]),
        ),
    );
    const users = await buildUserMap([node('creator'), node('remote')]);
    expect(users.get('creator')?.tipsEnabled).toBe(true);
    expect(users.get('remote')?.tipsEnabled).toBeUndefined();
    expect(mocks.findTipDecliningIds.mock.calls[0][0]).toEqual(['creator']);
  });

  it('reads no tip eligibility at all when the caller has no Tip action to draw', async () => {
    const users = await buildUserMap([node('creator')], undefined, { tipEligibility: false });
    expect(users.get('creator')?.tipsEnabled).toBeUndefined();
    expect(mocks.findTipDecliningIds).not.toHaveBeenCalled();
  });

  it('never fails a page because eligibility could not be read', async () => {
    mocks.findTipDecliningIds.mockRejectedValue(new Error('pool exhausted'));
    const users = await buildUserMap([node('creator')]);
    expect(users.get('creator')).toMatchObject({ id: 'creator' });
    expect(users.get('creator')?.tipsEnabled).toBeUndefined();
  });
});
