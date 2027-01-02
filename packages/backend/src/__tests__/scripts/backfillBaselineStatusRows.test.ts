/** `backfillBaselineStatus` relabels only native posts the current ruleset judged. */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closePostgres, connectPostgres } from '../../db/postgres';
import { loadPostRecord } from '../../db/posts/postRepository';
import { backfillBaselineStatus } from '../../scripts/backfillBaselineStatus';
import { BASELINE_CLASSIFIER_VERSION } from '../../services/moderation/BaselineContentClassifier';
import { clearPostScope, postScope, seedPost } from '../helpers/postFixtures';

const scope = postScope('baseline-status');

beforeAll(async () => {
  await connectPostgres();
});

afterAll(async () => {
  await clearPostScope(scope);
  await closePostgres();
});

describe('backfillBaselineStatus', () => {
  it('relabels judged native posts once, and nothing that was not judged', async () => {
    const judged = { status: 'pending', version: BASELINE_CLASSIFIER_VERSION } as const;
    const native = await seedPost(scope, { postClassification: judged });
    const unjudged = await seedPost(scope);
    const older = await seedPost(scope, {
      postClassification: { ...judged, version: BASELINE_CLASSIFIER_VERSION - 1 },
    });
    const failed = await seedPost(scope, { postClassification: { ...judged, status: 'failed' } });
    const federated = await seedPost(scope, {
      postClassification: judged,
      federation: {
        activityId: `https://${scope.name}.test/notes/1`,
        actorUri: `https://${scope.name}.test/users/a`,
      },
    });
    const postIds = [native, unjudged, older, failed, federated].map((post) => post.id);
    const statuses = () =>
      Promise.all(postIds.map(async (id) => (await loadPostRecord(id))?.postClassification.status));

    expect(await backfillBaselineStatus({ postIds })).toEqual({ candidates: 1, updated: 0 });
    expect(await statuses()).toEqual(['pending', 'pending', 'pending', 'failed', 'pending']);

    const options = { postIds, dryRun: false };
    expect(await backfillBaselineStatus(options)).toEqual({ candidates: 1, updated: 1 });
    expect(await statuses()).toEqual(['baseline', 'pending', 'pending', 'failed', 'pending']);
    expect((await loadPostRecord(native.id))?.updatedAt).toEqual(native.updatedAt);
    expect(await backfillBaselineStatus(options)).toEqual({ candidates: 0, updated: 0 });
  });
});
