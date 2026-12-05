import { afterAll, afterEach, beforeAll, expect, it } from 'vitest';
import { PostType } from '@mention/shared-types';
import { config } from '../../config';
import { closePostgres, connectPostgres } from '../../db/postgres';
import { threadSlicingService } from '../../services/posts/ThreadSlicingService';
import { metrics } from '../../utils/metrics';
import { clearServiceScope, seedPost, serviceScope } from '../helpers/serviceFixtures';

/**
 * A boost of a reply is sliced as `[parent, boost]` under `replyContext` — the
 * boost is the subject, the parent its context — on every feed, including those
 * that do not thread their own replies (`enableReplyContext: false`, the profile).
 */

const scope = serviceScope('thread-slicing-boosted-reply');
const previousInstrumentationSetting = config.postgres.queryMetricsEnabled;

beforeAll(async () => {
  config.postgres.queryMetricsEnabled = true;
  await connectPostgres();
});

afterEach(async () => {
  await clearServiceScope(scope);
});

afterAll(async () => {
  await closePostgres();
  config.postgres.queryMetricsEnabled = previousInstrumentationSetting;
});

it('prepends the boosted reply’s parent, and leaves a boosted top-level post alone', async () => {
  const parent = await seedPost(scope, { oxyUserId: scope.user('borja') });
  const reply = await seedPost(scope, {
    oxyUserId: scope.user('nate'),
    isReply: true,
    parentPostId: parent.id,
  });
  const repostOfReply = await seedPost(scope, {
    oxyUserId: scope.user('nate'),
    type: PostType.REPOST,
    boostOf: reply.id,
  });
  const repostOfPost = await seedPost(scope, {
    oxyUserId: scope.user('nate'),
    type: PostType.REPOST,
    boostOf: parent.id,
  });

  metrics.reset();
  const { slices, additionalPostIds } = await threadSlicingService.sliceFeed(
    [repostOfReply, repostOfPost],
    { enableReplyContext: false },
  );

  expect(slices.map((slice) => ({ ids: slice._sliceKey, reason: slice.reason?.type }))).toEqual([
    { ids: `${parent.id}+${repostOfReply.id}`, reason: 'replyContext' },
    { ids: repostOfPost.id, reason: undefined },
  ]);
  expect(additionalPostIds).toEqual([parent.id]);
  // One projection for the originals. Only the parent needs full assembly
  // (its row and the combined child-table statement).
  expect(
    metrics.getSeries('db_query_duration_ms').reduce((sum, series) => sum + series.count, 0),
  ).toBe(3);
});

it('ignores a draft original and retains reply links already in the window', async () => {
  const parent = await seedPost(scope);
  const draft = await seedPost(scope, { status: 'draft', parentPostId: parent.id });
  const onPageReply = await seedPost(scope, { parentPostId: parent.id });
  const draftRepost = await seedPost(scope, { type: PostType.REPOST, boostOf: draft.id });
  const onPageRepost = await seedPost(scope, {
    type: PostType.REPOST,
    boostOf: onPageReply.id,
  });

  const { slices } = await threadSlicingService.sliceFeed(
    [draftRepost, onPageRepost, onPageReply],
    { enableReplyContext: false },
  );

  expect(slices.map((slice) => slice._sliceKey)).toEqual([
    draftRepost.id,
    `${parent.id}+${onPageRepost.id}`,
    onPageReply.id,
  ]);

  metrics.reset();
  const inWindow = await threadSlicingService.sliceFeed([onPageRepost, onPageReply, parent], {
    enableReplyContext: false,
  });

  expect(inWindow.slices.map((slice) => slice._sliceKey)).toEqual([
    `${parent.id}+${onPageRepost.id}`,
    onPageReply.id,
  ]);
  expect(inWindow.additionalPostIds).toEqual([]);
  expect(metrics.getSeries('db_query_duration_ms')).toHaveLength(0);
});
