/**
 * Ranking reads one follower count for everyone: Oxy's. A federated account's
 * origin total (`federated_actors.followers_count`) never ranks it above a native
 * account with the same Oxy count.
 */

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { MtnConfig, PostType } from '@mention/shared-types';

const { users } = vi.hoisted(() => ({ users: vi.fn() }));

vi.mock('../utils/oxyHelpers', () => ({
  getServiceOxyClient: () => ({
    users: {
      lookupMany: async (ids: string[]) => ({
        found: users(ids),
        missing: [],
        failed: [],
        error: undefined,
      }),
    },
  }),
}));

import { closePostgres, connectPostgres } from '../db/postgres';
import { feedRankingService } from '../services/feed/FeedRankingService';
import {
  resetOxyUserFailureMemory,
  resolveUserSummaries,
} from '../services/posts/postHydration/userSummaries';
import { clearFederationScope, federationScope, seedActor } from './helpers/federationFixtures';
import { feedCandidate } from './fixtures/feedCandidate';

const scope = federationScope('ranking-follower-parity');
const FEDERATED = scope.user('federated');
const NATIVE = scope.user('native');

beforeAll(async () => {
  await connectPostgres();
  await seedActor(scope, {
    username: 'large',
    oxyUserId: FEDERATED,
    followersUrl: `${scope.origin}/users/large/followers`,
    followersCount: 5_000_000,
  });
});

afterAll(async () => {
  await clearFederationScope(scope);
  await closePostgres();
});

beforeEach(() => {
  resetOxyUserFailureMemory();
});

/** Both accounts hold the same Oxy follower count. */
function oxyCounts(followers: number): void {
  users.mockImplementation((ids: string[]) =>
    ids.map((id) => ({
      id,
      username: id,
      name: {},
      isFederated: id === FEDERATED,
      _count: { followers },
    })),
  );
}

async function scores(signal: 'authority' | 'coldStartBoost'): Promise<Map<string, number>> {
  const rankingAsOf = Date.parse('2026-01-02T00:00:00Z');
  // Older than the cold-start freshness window, so only the author can lift it.
  const createdAt = new Date(
    rankingAsOf - MtnConfig.ranking.optInSignals.coldStartBoost.windowMs * 2,
  );
  const ranked = await feedRankingService.rankPosts(
    [FEDERATED, NATIVE].map((id) =>
      feedCandidate({ id, oxyUserId: id, type: PostType.TEXT, createdAt }),
    ),
    undefined,
    {
      authoritativeSignals: true,
      enabledSignals: new Set([signal]),
      preserveCandidates: true,
      rankingAsOf,
    },
  );
  return new Map(ranked.map((post) => [post.id, post.finalScore ?? 0]));
}

describe('ranking follower parity', () => {
  it('resolves one follower count per author, and no origin figure beside it', async () => {
    oxyCounts(3);
    const summaries = await resolveUserSummaries([FEDERATED, NATIVE]);

    expect(summaries.get(FEDERATED)?.followerCount).toBe(3);
    expect(summaries.get(NATIVE)?.followerCount).toBe(3);
    expect(summaries.get(FEDERATED)).not.toHaveProperty('remoteFollowerCount');
  });

  it.each(['authority', 'coldStartBoost'] as const)(
    '%s scores a large federated account as it scores a native one',
    async (signal) => {
      oxyCounts(3);
      const result = await scores(signal);

      expect(result.get(FEDERATED)).toBe(result.get(NATIVE));
    },
  );
});
