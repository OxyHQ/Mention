/**
 * A federated account's authority comes from its origin's follower count, which
 * Mention stores; Oxy's count holds only the follows made through this server.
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
import type { CachedUserSummary } from '../services/accounts/userSummaryCache';
import { clearFederationScope, federationScope, seedActor } from './helpers/federationFixtures';
import { feedCandidate } from './fixtures/feedCandidate';

const scope = federationScope('recommendation-follower-counts');
const KNOWN = scope.user('known');
const HIDDEN = scope.user('hidden');
const NEVER_FETCHED = scope.user('never-fetched');
const NATIVE = scope.user('native');

beforeAll(async () => {
  await connectPostgres();
  const actor = (username: string, oxyUserId: string) => ({
    username,
    oxyUserId,
    followersUrl: `${scope.origin}/users/${username}/followers`,
    followersCount: 4200,
  });
  await seedActor(scope, actor('known', KNOWN));
  await seedActor(scope, { ...actor('hidden', HIDDEN), followersCount: null });
  await seedActor(scope, { ...actor('never', NEVER_FETCHED), lastFetchedAt: null });
});

afterAll(async () => {
  await clearFederationScope(scope);
  await closePostgres();
});

beforeEach(() => {
  resetOxyUserFailureMemory();
  users.mockImplementation((ids: string[]) =>
    ids.map((id) => ({
      id,
      username: id,
      name: {},
      isFederated: id !== NATIVE,
      _count: { followers: 1 },
    })),
  );
});

describe('resolved author summaries', () => {
  it('carry the origin count for a federated account, and nothing when it is unknown', async () => {
    const summaries = await resolveUserSummaries([KNOWN, HIDDEN, NEVER_FETCHED, NATIVE]);

    expect(summaries.get(KNOWN)).toMatchObject({ followerCount: 1, remoteFollowerCount: 4200 });
    expect(summaries.get(HIDDEN)?.remoteFollowerCount).toBeUndefined();
    expect(summaries.get(NEVER_FETCHED)?.remoteFollowerCount).toBeUndefined();
    expect(summaries.get(NATIVE)?.remoteFollowerCount).toBeUndefined();
  });
});

describe('author authority', () => {
  const summary = (
    id: string,
    isFederated: boolean,
    counts: Partial<CachedUserSummary>,
  ): [string, CachedUserSummary] => [
    id,
    { user: { id, username: id, name: {}, isFederated }, ...counts },
  ];
  const summaries = new Map([
    summary('large', true, { followerCount: 0, remoteFollowerCount: 5_000_000 }),
    summary('unknown', true, { followerCount: 0 }),
    summary('native', false, { followerCount: 0 }),
  ]);

  async function scores(useRemoteFollowerCounts: boolean): Promise<Map<string, number>> {
    const createdAt = new Date('2026-01-01T00:00:00Z');
    const ranked = await feedRankingService.rankPosts(
      [...summaries.keys()].map((id) =>
        feedCandidate({ id, oxyUserId: id, type: PostType.TEXT, createdAt }),
      ),
      undefined,
      {
        authorSummaries: summaries,
        useRemoteFollowerCounts,
        authoritativeSignals: true,
        enabledSignals: new Set(['authority']),
        preserveCandidates: true,
        rankingAsOf: createdAt.getTime(),
      },
    );
    return new Map(ranked.map((post) => [post.id, post.finalScore ?? 0]));
  }

  it('lifts a large federated account within the bound, and leaves an unknown one neutral', async () => {
    const result = await scores(true);
    const { min, max } = MtnConfig.ranking.authority;

    expect(result.get('unknown')).toBe(1);
    expect(result.get('large')).toBe(max);
    // A native account's Oxy count is the real one, zero included.
    expect(result.get('native')).toBeGreaterThanOrEqual(min);
    expect(result.get('native')).toBe(1);
  });

  it('keeps Oxy’s figure on a surface that does not recommend', async () => {
    const result = await scores(false);
    expect(result.get('large')).toBe(result.get('native'));
  });
});
