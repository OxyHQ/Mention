import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { and, arrayOverlaps, eq } from 'drizzle-orm';

/**
 * Health never reaches a per-user store (`services/topics/excludedUserTopics`).
 *
 * Every case drives the real writer against real rows and then reads the TABLE,
 * not the record the service handed back: a store that is empty because nothing
 * was recorded at all would pass a record-level assertion. Each exclusion has a
 * positive control on a topic that is allowed, so "nothing stored" is shown to
 * mean "health was refused" and not "the interaction never landed".
 *
 * The post-level label is the other half of the decision and is asserted last:
 * the post keeps `health` in its classification, which search and safety read.
 */

import { closePostgres, connectPostgres, getDb } from '../../db/postgres';
import { posts } from '../../db/schema/posts';
import { userBehaviorTopics, userBehaviors, userSettings } from '../../db/schema/userProfile';
import { entityFollows } from '../../db/schema/engagement';
import {
  deleteUserBehavior,
  loadUserBehavior,
  updateUserBehavior,
} from '../../db/userProfile/userBehaviorRepository';
import {
  loadFeedSettings,
  setInterestTag,
  updateUserSettings,
} from '../../db/userProfile/userSettingsRepository';
import { ruleBasedTopicClassifier } from '../../services/moderation/contentClassification/TopicClassifier';
import { canonicalHashtag } from '../../services/moderation/contentClassification/taxonomy';
import { userPreferenceService } from '../../services/feed/UserPreferenceService';
import { clearServiceScope, readPost, seedPost, serviceScope } from '../helpers/serviceFixtures';

const scope = serviceScope('user-health-signals');
const VIEWER = scope.user('viewer');
const AUTHOR = scope.user('author');

const recentTopics = vi.hoisted(() => ({ recordSeenTopics: vi.fn() }));
vi.mock('../../services/feed/viewerRecentTopics', () => recentTopics);

beforeAll(async () => {
  await connectPostgres();
});

beforeEach(async () => {
  vi.clearAllMocks();
  await clearServiceScope(scope);
  await deleteUserBehavior(VIEWER);
});

afterEach(async () => {
  await clearServiceScope(scope);
  await deleteUserBehavior(VIEWER);
  await getDb().delete(userSettings).where(eq(userSettings.oxyUserId, VIEWER));
  await getDb().delete(entityFollows).where(eq(entityFollows.userId, VIEWER));
});

afterAll(async () => {
  await closePostgres();
});

/** Every `user_behavior_topics` row of the viewer, read from the table. */
async function storedTopicNames(): Promise<string[]> {
  const rows = await getDb()
    .select({ topic: userBehaviorTopics.topic })
    .from(userBehaviorTopics)
    .innerJoin(userBehaviors, eq(userBehaviors.id, userBehaviorTopics.behaviorId))
    .where(eq(userBehaviors.oxyUserId, VIEWER));
  return rows.map((row) => row.topic).sort();
}

async function storedHiddenTopics(): Promise<string[]> {
  const [row] = await getDb()
    .select({ hiddenTopics: userBehaviors.hiddenTopics })
    .from(userBehaviors)
    .where(eq(userBehaviors.oxyUserId, VIEWER));
  return row?.hiddenTopics ?? [];
}

async function storedInterestTags(): Promise<string[] | null> {
  const [row] = await getDb()
    .select({ interestTags: userSettings.interestTags })
    .from(userSettings)
    .where(eq(userSettings.oxyUserId, VIEWER));
  return row?.interestTags ?? null;
}

describe('learned topic weights', () => {
  it('learns nothing from a post classified as health, under any of its labels', async () => {
    const post = await seedPost(scope, {
      oxyUserId: AUTHOR,
      hashtags: ['fitness', 'diabetes'],
      postClassification: {
        status: 'classified',
        topics: ['health', 'diabetes', 'news'],
        topicRefs: [
          { name: 'health', topicId: 'topic-health' },
          { name: 'diabetes', topicId: 'topic-diabetes' },
        ],
      },
    });

    for (const type of ['like', 'save', 'comment', 'view'] as const) {
      await userPreferenceService.recordInteraction(VIEWER, post.id, type);
    }

    expect(await storedTopicNames()).toEqual([]);
    // The interaction did land: the author relationship and the post type are learned.
    const behavior = await loadUserBehavior(VIEWER);
    expect(behavior?.preferredAuthors.map((author) => author.authorId)).toEqual([AUTHOR]);
  });

  it('learns nothing from a hashtag that is an alias of health', async () => {
    const post = await seedPost(scope, {
      oxyUserId: AUTHOR,
      hashtags: ['yoga', 'MentalHealth'],
      postClassification: { status: 'baseline', topics: [] },
    });

    await userPreferenceService.recordInteraction(VIEWER, post.id, 'like');

    expect(await storedTopicNames()).toEqual([]);
  });

  it('POSITIVE CONTROL: the same interaction on another topic is learned', async () => {
    const post = await seedPost(scope, {
      oxyUserId: AUTHOR,
      hashtags: ['jazz'],
      postClassification: { status: 'classified', topics: ['music'] },
    });

    await userPreferenceService.recordInteraction(VIEWER, post.id, 'like');

    expect(await storedTopicNames()).toEqual(['jazz', 'music']);
  });

  it('does not rebuild a health weight from the viewer own posts', async () => {
    await seedPost(scope, {
      oxyUserId: VIEWER,
      hashtags: ['nutrition'],
      postClassification: { status: 'classified', topics: ['health'] },
    });
    await seedPost(scope, { oxyUserId: VIEWER, hashtags: ['jazz'] });
    // A behaviour row has to exist for the sweep to refine it.
    await updateUserBehavior(VIEWER, () => undefined, { createIfMissing: true });

    await userPreferenceService.batchUpdatePreferences(VIEWER);

    expect(await storedTopicNames()).toEqual(['jazz']);
  });

  it('feeds the recent-topics set nothing for a health post, and the topics of any other', async () => {
    const health = await seedPost(scope, {
      oxyUserId: AUTHOR,
      hashtags: ['fitness'],
      postClassification: { status: 'classified', topics: ['health'] },
    });
    const music = await seedPost(scope, {
      oxyUserId: AUTHOR,
      postClassification: { status: 'classified', topics: ['music'] },
    });

    await userPreferenceService.recordInteraction(VIEWER, health.id, 'like');
    expect(recentTopics.recordSeenTopics).not.toHaveBeenCalled();

    await userPreferenceService.recordInteraction(VIEWER, music.id, 'like');
    expect(recentTopics.recordSeenTopics).toHaveBeenCalledWith(VIEWER, ['music']);
  });
});

describe('hidden topics', () => {
  it('hiding a health post hides the author but records no hidden health topic', async () => {
    const post = await seedPost(scope, {
      oxyUserId: AUTHOR,
      hashtags: ['wellness', 'fitness'],
      postClassification: { status: 'classified', topics: ['health'] },
    });

    await userPreferenceService.recordInteraction(VIEWER, post.id, 'hide');

    expect((await loadUserBehavior(VIEWER))?.hiddenAuthors).toEqual([AUTHOR]);
    expect(await storedHiddenTopics()).toEqual([]);
  });

  it('POSITIVE CONTROL: hiding a post with another hashtag records it', async () => {
    const post = await seedPost(scope, {
      oxyUserId: AUTHOR,
      hashtags: ['Politics'],
      postClassification: { status: 'classified', topics: ['politics'] },
    });

    await userPreferenceService.recordInteraction(VIEWER, post.id, 'hide');

    expect(await storedHiddenTopics()).toEqual(['politics']);
  });
});

describe('the behaviour repository is the boundary, whoever writes', () => {
  it('stores no health topic or hidden topic a caller puts in the record', async () => {
    await updateUserBehavior(
      VIEWER,
      (behavior) => {
        const now = new Date();
        behavior.preferredTopics.push(
          { topic: 'health', interactionCount: 9, lastInteractionAt: now, weight: 0.9 },
          { topic: 'Mental_Health', interactionCount: 9, lastInteractionAt: now, weight: 0.9 },
          { topic: 'music', interactionCount: 9, lastInteractionAt: now, weight: 0.9 },
        );
        behavior.hiddenTopics.push('health', 'wellness', 'politics');
      },
      { createIfMissing: true },
    );

    expect(await storedTopicNames()).toEqual(['music']);
    expect(await storedHiddenTopics()).toEqual(['politics']);
  });

  it('reads around a health row stored before the exclusion, and removes it on the next write', async () => {
    await updateUserBehavior(VIEWER, () => undefined, { createIfMissing: true });
    const [{ id: behaviorId }] = await getDb()
      .select({ id: userBehaviors.id })
      .from(userBehaviors)
      .where(eq(userBehaviors.oxyUserId, VIEWER));
    await getDb()
      .insert(userBehaviorTopics)
      .values([
        { behaviorId, topic: 'health', weight: 0.8, interactionCount: 40 },
        { behaviorId, topic: 'yoga', weight: 0.4, interactionCount: 20 },
        { behaviorId, topic: 'music', weight: 0.2, interactionCount: 10 },
      ]);
    await getDb()
      .update(userBehaviors)
      .set({ hiddenTopics: ['health', 'politics'] })
      .where(eq(userBehaviors.id, behaviorId));

    const read = await loadUserBehavior(VIEWER);
    expect(read?.preferredTopics.map((topic) => topic.topic)).toEqual(['music']);
    expect(read?.hiddenTopics).toEqual(['politics']);
    // Still in the table: a read does not write.
    expect(await storedTopicNames()).toEqual(['health', 'music', 'yoga']);

    await updateUserBehavior(VIEWER, (behavior) => {
      behavior.skipRate = 0.5;
    });

    expect(await storedTopicNames()).toEqual(['music']);
    expect(await storedHiddenTopics()).toEqual(['politics']);
  });
});

describe('onboarding interests', () => {
  it('refuses a health chip, still clears one, and keeps the others', async () => {
    await setInterestTag(VIEWER, 'music', true);
    await setInterestTag(VIEWER, 'health', true);
    await setInterestTag(VIEWER, 'fitness', true);
    expect(await storedInterestTags()).toEqual(['music']);

    // A row written before the rule can still be cleared by the chip.
    await getDb()
      .update(userSettings)
      .set({ interestTags: ['health', 'music'] })
      .where(eq(userSettings.oxyUserId, VIEWER));
    await setInterestTag(VIEWER, 'health', false);
    expect(await storedInterestTags()).toEqual(['music']);
  });

  it('refuses a health chip on a viewer with no settings row, writing no row at all', async () => {
    await setInterestTag(VIEWER, 'wellness', true);
    expect(await storedInterestTags()).toBeNull();
  });

  it('drops health from a whole-list save without refusing the rest of it', async () => {
    const saved = await updateUserSettings(VIEWER, {
      set: { 'interests.tags': ['music', 'Health', '#Mental_Health', 'science'] },
    });

    expect(saved.interests?.tags).toEqual(['music', 'science']);
    expect(await storedInterestTags()).toEqual(['music', 'science']);
  });

  it('feeds ranking no health interest from a row stored before the exclusion', async () => {
    await getDb()
      .insert(userSettings)
      .values({ oxyUserId: VIEWER, interestTags: ['health', 'yoga', 'music'] });

    expect((await loadFeedSettings(VIEWER))?.interests?.tags).toEqual(['music']);
  });
});

describe('post-level classification is untouched', () => {
  it('keeps health on a post, in its topics and its refs, and still finds it by that label', async () => {
    const post = await seedPost(scope, {
      oxyUserId: AUTHOR,
      postClassification: {
        status: 'classified',
        topics: ['health'],
        topicRefs: [{ name: 'health', topicId: 'topic-health' }],
      },
    });

    const stored = await readPost(post.id);
    expect(stored?.postClassification.topics).toEqual(['health']);
    expect(stored?.postClassification.topicRefs?.map((ref) => ref.name)).toEqual(['health']);

    const found = await getDb()
      .select({ id: posts.id })
      .from(posts)
      .where(and(eq(posts.id, post.id), arrayOverlaps(posts.classificationTopics, ['health'])));
    expect(found).toEqual([{ id: post.id }]);
  });

  it('still classifies text and hashtags as health', () => {
    expect(
      ruleBasedTopicClassifier.classify({
        text: 'Small steps for your mental health',
        hashtagsNorm: [],
        focused: false,
      }),
    ).toContain('health');
    expect(
      ruleBasedTopicClassifier.classify({
        text: '',
        hashtagsNorm: [canonicalHashtag('yoga')],
        focused: false,
      }),
    ).toContain('health');
  });
});
