import { expect, it } from 'vitest';
import { presetWeight } from '../mtn/feed/recommendation/interests';
import { varietyTopic } from '../services/moderation/contentClassification/topicHierarchy';
import type { CandidatePost, FeedEngineContext } from '../mtn/feed/engine/types';

const now = Date.now();
const ctx = { rankingAsOf: now, followingIdSet: new Set(['friend']) } as FeedEngineContext;
function post(hours: number, likes: number, oxyUserId = 'new') {
  return {
    oxyUserId,
    createdAt: new Date(now - hours * 3600000),
    stats: { likesCount: likes },
  } as CandidatePost;
}

it('prefers fresh public home posts, rising trends and less exposed discovery authors', () => {
  const home = presetWeight('for_you', ctx);
  const trends = presetWeight('trending', ctx);
  const discover = presetWeight('explore', ctx);
  const fresh = post(0, 0);
  const rising = post(2, 100);
  expect(home(fresh)).toBeGreaterThan(home(rising));
  expect(trends(rising)).toBeGreaterThan(trends(fresh));
  expect(trends(rising)).toBeGreaterThan(trends(post(50, 100)));
  expect(discover(fresh)).toBeGreaterThan(discover(rising));
  expect(discover(rising)).toBeGreaterThan(discover(post(2, 100, 'friend')));
  expect(presetWeight('following', ctx)(rising)).toBe(1);
  expect(
    presetWeight('for_you', {
      ...ctx,
      currentUserId: 'reader',
      interestTags: ['friends-and-family'],
      followingIds: ['friend'],
    })(post(0, 2, 'friend')),
  ).toBe(1.5);
});

it('groups subtopics under their subject even when news is listed first', () => {
  expect(varietyTopic(['news', 'foreign_policy'])).toBe('politics');
  expect(varietyTopic(['Parliament'])).toBe('politics');
  expect(varietyTopic(['news'])).toBe('news');
  expect(varietyTopic([])).toBeUndefined();
});
