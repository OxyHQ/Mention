import { acceptedOutboundAuthors } from '../db/federation/followRepository';
import {
  clearFederationScope,
  federationScope,
  seedActor,
  seedFollow,
} from './helpers/federationFixtures';

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'bun:test';

/**
 * The viewer's own feed settings have to REACH the ranker.
 *
 * `UserSettings.feedSettings` is a fully built feature: `/settings/feed` writes
 * it, `routes/profileSettings.ts` validates and clamps every knob, the repository
 * stores it in eight columns, `FeedRankingSettings` types it, and
 * `FeedRankingService` reads `context.feedSettings` for the recency half-life,
 * the max age and the diversity penalties.
 *
 * Every part of that worked except the one that connected them:
 * `loadViewerFeedContext` never put the document on the context. So
 * `ctx.feedSettings` was `undefined` on every request in production, ranking fell
 * through to the `MtnConfig.ranking` defaults, and a viewer who lengthened their
 * recency half-life or switched diversity off changed nothing at all about their
 * feed. Nothing failed — the feature was simply inert.
 *
 * A shape assertion could not have caught that, and neither could the ranking
 * tests, which pass `feedSettings` in by hand. The gap was in the ASSEMBLY, so
 * this suite asserts on what `loadViewerFeedContext` returns after a real write
 * through the real repository.
 */

import { config } from '../config';
import { closePostgres, connectPostgres, getDb } from '../db/postgres';
import { userBehaviors } from '../db/schema/userProfile';
import { loadFeedPreferences, loadViewerFeedContext } from '../mtn/feed/feedContext';
import { interestWeight, selectedTopics } from '../mtn/feed/recommendation/interests';
import type { CandidatePost } from '../mtn/feed/engine/types';
import { setInterestTag, updateUserSettings } from '../db/userProfile/userSettingsRepository';
import { metrics } from '../utils/metrics';
import { serviceScope } from './helpers/serviceFixtures';

const scope = serviceScope('feed-context-settings');
const VIEWER = scope.user('viewer');
const previousInstrumentationSetting = config.postgres.queryMetricsEnabled;

beforeAll(async () => {
  config.postgres.queryMetricsEnabled = true;
  await connectPostgres();
});

beforeEach(async () => {
  await updateUserSettings(VIEWER, {
    unset: {
      'feedSettings.recency.halfLifeHours': true,
      'feedSettings.diversity.enabled': true,
      'feedSettings.diversity.sameAuthorPenalty': true,
    },
  });
});

afterAll(async () => {
  await closePostgres();
  config.postgres.queryMetricsEnabled = previousInstrumentationSetting;
});

describe('loadViewerFeedContext — the viewer feed settings reach the context', () => {
  it('carries a stored recency half-life through to ctx.feedSettings', async () => {
    await updateUserSettings(VIEWER, { set: { 'feedSettings.recency.halfLifeHours': 48 } });

    const ctx = await loadViewerFeedContext(VIEWER, undefined);

    expect(ctx.feedSettings?.recency?.halfLifeHours).toBe(48);
  });

  it('carries stored diversity knobs through to ctx.feedSettings', async () => {
    await updateUserSettings(VIEWER, {
      set: {
        'feedSettings.diversity.enabled': false,
        'feedSettings.diversity.sameAuthorPenalty': 0.6,
      },
    });

    const ctx = await loadViewerFeedContext(VIEWER, undefined);

    expect(ctx.feedSettings?.diversity?.enabled).toBe(false);
    expect(ctx.feedSettings?.diversity?.sameAuthorPenalty).toBe(0.6);
  });

  it('carries the saved Following order through the viewer context', async () => {
    await updateUserSettings(VIEWER, {
      set: { 'feedSettings.following.sort': 'relevance' },
    });
    const ctx = await loadViewerFeedContext(VIEWER, undefined);
    expect(ctx.feedSettings?.following?.sort).toBe('relevance');
  });

  /**
   * The stored value has to be DISTINGUISHABLE from the default, or this suite
   * would pass against a context that still ignores the document and happens to
   * agree with `MtnConfig`. 48 hours is deliberately not the 24-hour default.
   */
  it('does not merely echo the config default', async () => {
    const { MtnConfig } = await import('@mention/shared-types');
    await updateUserSettings(VIEWER, { set: { 'feedSettings.recency.halfLifeHours': 48 } });

    const ctx = await loadViewerFeedContext(VIEWER, undefined);

    expect(ctx.feedSettings?.recency?.halfLifeHours).not.toBe(
      MtnConfig.ranking.recency.halfLifeHours,
    );
  });

  it('is undefined for an anonymous viewer, so ranking keeps its defaults', async () => {
    const ctx = await loadViewerFeedContext(undefined, undefined);

    expect(ctx.feedSettings).toBeUndefined();
  });

  it('omits five personalization statements for a profile viewer with learned behavior', async () => {
    const reader = scope.user('profile');
    await getDb().insert(userBehaviors).values({ oxyUserId: reader });
    await updateUserSettings(reader, { set: { 'privacy.showSensitiveContent': true } });
    const statementCount = () =>
      metrics.getSeries('db_query_duration_ms').reduce((sum, series) => sum + series.count, 0);

    metrics.reset();
    const normal = await loadViewerFeedContext(reader, undefined);
    const normalCount = statementCount();
    expect(normal.userBehavior).toBeDefined();

    metrics.reset();
    const requestLanguages = { explicit: 'ca-ES', accepted: ['es-ES'] };
    const profile = await loadViewerFeedContext(reader, undefined, undefined, requestLanguages, {
      personalization: false,
    });

    expect(profile.userBehavior).toBeUndefined();
    expect(profile.showSensitiveContent).toBe(true);
    expect(profile.requestLanguages).toEqual(requestLanguages);
    expect(profile.viewerBaseLanguages).toEqual(['ca', 'es']);
    // One list expansion and the behavior row plus its three child tables.
    expect(normalCount - statementCount()).toBe(5);
  });
});

it('concurrent interest presses reach For You independently and are reversible', async () => {
  const viewer = scope.user('interests');
  await Promise.all(
    ['music', 'friends-and-family', 'music'].map((tag) => setInterestTag(viewer, tag, true)),
  );
  const ctx = await loadViewerFeedContext(viewer, undefined);
  expect(ctx.interestTags?.sort()).toEqual(['friends-and-family', 'music']);
  expect(selectedTopics(ctx)).toEqual(['music']);
  const graph = {
    ...ctx,
    followingIds: ['local', 'remote'],
    socialGraphUnavailable: false,
    subscribedListMemberIds: ['list'],
  };
  const score = interestWeight(graph);
  const post = (oxyUserId: string, topics: string[] = []) =>
    ({ oxyUserId, postClassification: { topics } }) as CandidatePost;
  expect(score(post('remote'))).toBeGreaterThan(score(post('list')));
  expect(score(post('local'))).toBeGreaterThan(score(post('other', ['music'])));
  expect(score(post('other', ['music']))).toBeGreaterThan(score(post('other')));
  expect(interestWeight({ ...graph, currentUserId: undefined })(post('local'))).toBe(1);
  expect(interestWeight({ ...graph, socialGraphUnavailable: true })(post('local'))).toBe(1);
  await setInterestTag(viewer, 'friends-and-family', false);
  expect((await loadViewerFeedContext(viewer, undefined)).interestTags).toEqual(['music']);
});

it('loads interests, privacy and ranking together with one settings query', async () => {
  const reader = scope.user('single-read');
  await updateUserSettings(reader, {
    set: {
      'interests.tags': ['science', 'music'],
      'privacy.hideBoostedPosts': true,
      'privacy.showSensitiveContent': true,
      'feedSettings.diversity.sameTopicPenalty': 0.72,
    },
  });
  metrics.reset();
  const preferences = await loadFeedPreferences(reader);
  expect(preferences).toMatchObject({
    interestTags: ['science', 'music'],
    hideBoostedPosts: true,
    showSensitiveContent: true,
    feedSettings: { diversity: { sameTopicPenalty: 0.72 } },
  });
  expect(metrics.getSeries('db_query_duration_ms').reduce((n, s) => n + s.count, 0)).toBe(1);
});

it('shares only linked, accepted outbound authors across graph consumers', async () => {
  const graphScope = federationScope('viewer-graph');
  try {
    for (const username of ['mutual', 'pending', 'inbound', 'unlinked', 'other']) {
      const { uri } = await seedActor(graphScope, {
        username,
        oxyUserId: username === 'unlinked' ? null : graphScope.user(username),
      });
      await seedFollow(graphScope, {
        remoteActorUri: uri,
        direction: username === 'inbound' ? 'inbound' : 'outbound',
        status: username === 'pending' ? 'pending' : 'accepted',
        localUserId:
          username === 'other' ? graphScope.user('other-viewer') : graphScope.localUserId,
      });
      if (username === 'mutual') await seedFollow(graphScope, { remoteActorUri: uri });
    }
    const authors = acceptedOutboundAuthors(graphScope.localUserId);
    expect([...(await authors)]).toEqual([
      [`${graphScope.origin}/users/mutual`, graphScope.user('mutual')],
    ]);
    const context = await loadViewerFeedContext(graphScope.localUserId, undefined, authors);
    expect(context.followingIds).toEqual([graphScope.user('mutual')]);
  } finally {
    await clearFederationScope(graphScope);
  }
});
