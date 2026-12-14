import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MtnConfig } from '@mention/shared-types';

/**
 * Health is never a signal about a person (`services/topics/excludedUserTopics`).
 *
 * The first block pins the one definition. The rest drive every place that READS
 * a per-user topic list into ranking with a record that still carries `health`,
 * the state of a row written before the exclusion existed: each must behave as if
 * the entry were not there. The writers and the stores are in
 * `services/userHealthSignals.test.ts` and `db/purgeHealthUserSignals.test.ts`.
 */

const redis = vi.hoisted(() => ({
  sAdd: vi.fn(),
  expire: vi.fn(),
  sMembers: vi.fn(),
}));

vi.mock('../utils/redis', () => ({
  getRedisClient: () => ({
    isReady: true,
    isOpen: true,
    sAdd: redis.sAdd,
    expire: redis.expire,
    sMembers: redis.sMembers,
    multi: () => {
      const queued: Array<() => void> = [];
      const tx = {
        sAdd: (...args: unknown[]) => {
          queued.push(() => redis.sAdd(...args));
          return tx;
        },
        expire: (...args: unknown[]) => {
          queued.push(() => redis.expire(...args));
          return tx;
        },
        execAsPipeline: async () => queued.forEach((run) => run()),
      };
      return tx;
    },
  }),
}));

import {
  carriesExcludedUserTopic,
  excludedUserTopicNames,
  isExcludedUserTopic,
  withoutExcludedTopicPreferences,
  withoutExcludedUserTopics,
} from '../services/topics/excludedUserTopics';
import { buildBehaviorSets, type RankablePost } from '../services/feed/ranking/signalContext';
import { personalizationScore } from '../services/feed/ranking/signals/personalization';
import { noveltyBoost } from '../services/feed/ranking/signals/optIn';
import { selectedTopics } from '../mtn/feed/recommendation/interests';
import { matchesViewerInterests } from '../mtn/feed/engine/filters';
import { ContentAffinityService } from '../services/feed/ContentAffinityService';
import { getRecentTopics, recordSeenTopics } from '../services/feed/viewerRecentTopics';
import type { FeedEngineContext } from '../mtn/feed/engine/types';

const R = MtnConfig.ranking;

function healthPost(extra: Record<string, unknown> = {}): RankablePost {
  return {
    id: 'p-health',
    hashtags: ['health'],
    postClassification: {
      topics: ['health'],
      topicRefs: [{ name: 'health', topicId: 'topic-health' }],
    },
    ...extra,
  } as unknown as RankablePost;
}

const HEALTH_ENTRY = { topic: 'health', topicId: 'topic-health', weight: 0.9 };

describe('the excluded-topic definition', () => {
  it('names health, its aliases and every spelling of either', () => {
    for (const name of [
      'health',
      'Health',
      ' #health ',
      'fitness',
      '#MentalHealth',
      'mental_health',
      'Mental Health',
      'mental-health',
      'yoga',
      'nutrition',
    ]) {
      expect(isExcludedUserTopic(name)).toBe(true);
    }
  });

  it('leaves every other topic, and anything that is not a name, alone', () => {
    for (const name of ['music', 'sports', 'science', 'healthcare-policy', '', '  ']) {
      expect(isExcludedUserTopic(name)).toBe(false);
    }
    for (const value of [undefined, null, 7, {}]) expect(isExcludedUserTopic(value)).toBe(false);
  });

  it('filters names and preferences without reordering or rewriting what stays', () => {
    expect(withoutExcludedUserTopics(['Music', 'health', 'Yoga', 'tech'])).toEqual([
      'Music',
      'tech',
    ]);
    const kept = { topic: 'music', weight: 0.4 };
    expect(withoutExcludedTopicPreferences([{ topic: 'wellness' }, kept])).toEqual([kept]);
  });

  it('treats a post under an excluded topic as one whole, whichever label it is read by', () => {
    expect(carriesExcludedUserTopic(['diabetes', 'health'])).toBe(true);
    expect(carriesExcludedUserTopic(['diabetes', 'news'])).toBe(false);
    expect(carriesExcludedUserTopic([undefined, 3])).toBe(false);
  });

  it('lists the stored spellings a purge has to compare', () => {
    expect(excludedUserTopicNames()).toEqual([
      'fitness',
      'health',
      'meditation',
      'mentalhealth',
      'nutrition',
      'wellness',
      'workout',
      'yoga',
    ]);
  });
});

describe('ranking and personalization ignore a stored health preference', () => {
  it('builds no topic weights or ids from it', () => {
    const sets = buildBehaviorSets(
      { preferredTopics: [HEALTH_ENTRY, { topic: 'music', topicId: 'topic-music', weight: 0.9 }] },
      new Set(['weightedTopicAffinity']),
    );
    expect([...(sets?.preferredTopicWeights?.byName.keys() ?? [])]).toEqual(['music']);
    expect([...(sets?.preferredTopicWeights?.byId.keys() ?? [])]).toEqual(['topic-music']);

    const legacy = buildBehaviorSets({ preferredTopics: [HEALTH_ENTRY] });
    expect([...(legacy?.preferredTopicIds ?? [])]).toEqual([]);
  });

  it('does not hide health either: a hidden topic is a signal about the person too', () => {
    expect(buildBehaviorSets({ hiddenTopics: ['health', 'wellness'] })?.hiddenTopics.size).toBe(0);
  });

  it('scores a health post as neutral for a viewer who "prefers" health, by either match path', () => {
    const behavior = { preferredTopics: [HEALTH_ENTRY] };
    const post = healthPost();
    expect(personalizationScore(post, behavior, buildBehaviorSets(behavior))).toBe(1);
    expect(
      personalizationScore(
        post,
        behavior,
        buildBehaviorSets(behavior, new Set(['weightedTopicAffinity'])),
        [],
        true,
      ),
    ).toBe(1);
  });

  it('POSITIVE CONTROL: the same shape for another topic does lift the score', () => {
    const behavior = { preferredTopics: [{ topic: 'music', topicId: 'topic-music', weight: 0.9 }] };
    const post = {
      id: 'p-music',
      hashtags: ['music'],
      postClassification: {
        topics: ['music'],
        topicRefs: [{ name: 'music', topicId: 'topic-music' }],
      },
    } as unknown as RankablePost;
    const sets = buildBehaviorSets(behavior, new Set(['weightedTopicAffinity']));
    expect(personalizationScore(post, behavior, sets, [], true)).toBeCloseTo(
      1 + ((0.9 - 0.1) / 0.9) * (R.personalization.topicMatch - 1),
    );
  });

  it('does not let a health post pass the engagement floor on a learned health interest', () => {
    const post = {
      id: 'p',
      hashtags: ['health'],
      createdAt: new Date(0),
      postClassification: { topics: ['health'] },
    } as never;
    const ctx = (preferredTopics: Array<{ topic: string; weight: number }>) =>
      ({ userBehavior: { preferredTopics } }) as unknown as FeedEngineContext;
    const cfg = { strongTopicWeight: 0.3, freshnessGraceMs: 0 };

    expect(matchesViewerInterests(post, ctx([{ topic: 'health', weight: 0.9 }]), cfg)).toBe(false);
    expect(matchesViewerInterests(post, ctx([{ topic: 'Mental_Health', weight: 0.9 }]), cfg)).toBe(
      false,
    );
    // The control: the interest does carry the post when it is not an excluded one.
    const music = {
      ...(post as object),
      hashtags: ['music'],
      postClassification: { topics: ['music'] },
    };
    expect(
      matchesViewerInterests(music as never, ctx([{ topic: 'music', weight: 0.9 }]), cfg),
    ).toBe(true);
  });

  it('does not take an onboarding health interest as a selected topic', () => {
    const ctx = { interestTags: ['health', 'Fitness', 'music'] } as unknown as FeedEngineContext;
    expect(selectedTopics(ctx)).toEqual(['music']);
  });

  it('ranks content-affinity candidates on every topic but health', () => {
    const service = new ContentAffinityService() as unknown as {
      collectPreferredTopics(
        behavior: unknown,
        hidden: Set<string>,
      ): Array<{ topic: string; weight: number }>;
      collectHiddenTopics(behavior: unknown): Set<string>;
    };
    const behavior = {
      preferredTopics: [
        { topic: 'health', weight: 0.9 },
        { topic: 'Wellness', weight: 0.8 },
        { topic: 'music', weight: 0.5 },
      ],
      hiddenTopics: ['health', 'politics'],
    };
    expect(service.collectPreferredTopics(behavior, new Set())).toEqual([
      { topic: 'music', weight: 0.5 },
    ]);
    expect([...service.collectHiddenTopics(behavior)].sort()).toEqual(['politics']);
  });

  it('gives a health post no novelty lift, since a recent set can never hold health', () => {
    const recent = new Set(['music']);
    expect(noveltyBoost(healthPost(), recent)).toBe(1);
    // The control: a post on a topic the viewer has not seen is lifted.
    expect(
      noveltyBoost(
        { id: 'p', postClassification: { topics: ['gaming'] } } as unknown as RankablePost,
        recent,
      ),
    ).toBe(R.optInSignals.noveltyBoost.boost);
  });
});

describe('the recent-topics set', () => {
  beforeEach(() => {
    redis.sAdd.mockReset();
    redis.expire.mockReset();
    redis.sMembers.mockReset();
  });

  it('never records an excluded topic, and records the rest of the same batch', async () => {
    await recordSeenTopics('viewer', ['Health', 'music', '#fitness', 'tech']);
    expect(redis.sAdd).toHaveBeenCalledTimes(1);
    expect(redis.sAdd.mock.calls[0][1]).toEqual(['music', 'tech']);
  });

  it('writes nothing at all when every topic is excluded', async () => {
    await recordSeenTopics('viewer', ['health', 'wellness']);
    expect(redis.sAdd).not.toHaveBeenCalled();
  });

  it('reads around an excluded topic a set written before the exclusion still holds', async () => {
    redis.sMembers.mockResolvedValue(['health', 'music', 'yoga']);
    expect([...(await getRecentTopics('viewer'))]).toEqual(['music']);
  });
});
