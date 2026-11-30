/**
 * A CrowdSource decision as a quality signal, over real rows: which findings
 * become one, that an appeal or a correction withdraws it, that an older revision
 * never has the last word, and that it goes through the decision worker.
 */

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq, inArray, like } from 'drizzle-orm';
import { decisionFixture } from '@crowdsource.you/core/testing';
import { MtnConfig } from '@mention/shared-types';
import type { Decision } from '@crowdsource.you/contracts';

vi.mock('../services/moderation/ModerationEnforcementService', () => ({
  applyDecisionEnforcement: vi.fn(async () => [{ action: 'restrict', result: 'recorded' }]),
}));

import { config } from '../config';
import { closePostgres, connectPostgres, getDb } from '../db/postgres';
import { posts } from '../db/schema/posts';
import { reports } from '../db/schema/moderation';
import { qualitySignals } from '../db/schema/quality';
import { applyDecisionOutboxEvent } from '../services/moderation/ModerationDecisionWorker';
import { resetQualityEvidence, ruledPostIds } from '../services/quality/consume/evidence';
import { isRulingInForce, JUNK_FINDINGS, juryRulingOf } from '../services/quality/juryRuling';
import { recordJuryDecision } from '../services/quality/store/jurySignals';
import { qualityExportRecords } from '../services/quality/store/exportRecords';
import { metrics } from '../utils/metrics';
import { clearPostScope, postScope, seedPost } from './helpers/postFixtures';

const scope = postScope('quality-jury');
const AUTHOR = scope.user('author');
const quality = config.quality as unknown as {
  store: 'off' | 'shadow' | 'enforce';
  signals: 'off' | 'enforce';
};
const crowdSource = config.crowdSource as unknown as {
  enforcementMode: 'observe' | 'manual' | 'automatic';
};

let cases = 0;
let caseId = '';

type Options = NonNullable<Parameters<typeof decisionFixture>[0]>;

const decision = (over: Options = {}): Decision =>
  decisionFixture({
    caseId,
    id: `dec-quality-jury-${cases}-${over.revision ?? 1}`,
    findingCode: 'integrity.spam',
    ...((over.revision ?? 1) > 1 ? { supersedesDecisionId: 'dec-quality-jury-earlier' } : {}),
    ...over,
  });

const appeal = () => decision({ revision: 2, outcome: 'no_violation', status: 'corrected' });

async function report(subject: { type: 'post' | 'user'; id: string }) {
  await getDb()
    .insert(reports)
    .values({
      reportedType: subject.type,
      reportedId: subject.id,
      reporter: `quality-jury-reporter-${cases}`,
      categories: ['spam'],
      crowdSourceCaseId: caseId,
      localStatus: 'submitted',
    });
}

/** The case's signals, standing or revoked. */
const held = () =>
  getDb().select().from(qualitySignals).where(eq(qualitySignals.sourceRef, caseId));

const apply = (given: Decision) =>
  applyDecisionOutboxEvent({
    _id: `moderation:decision.apply:${given.id}`,
    kind: 'decision.apply',
    payload: { eventId: given.id, caseId, decision: given },
    attempts: 1,
    availableAt: new Date(),
    expiresAt: new Date(),
    createdAt: new Date(),
  });

beforeAll(async () => {
  await connectPostgres();
});

afterAll(async () => {
  await closePostgres();
});

beforeEach(() => {
  quality.store = 'shadow';
  cases += 1;
  caseId = `case-quality-jury-${cases}`;
  metrics.reset();
});

afterEach(async () => {
  quality.store = 'off';
  await getDb().delete(qualitySignals).where(like(qualitySignals.sourceRef, 'case-quality-jury-%'));
  await getDb().delete(reports).where(like(reports.reporter, 'quality-jury-reporter-%'));
  await clearPostScope(scope);
  await getDb()
    .delete(posts)
    .where(inArray(posts.oxyUserId, [AUTHOR]));
});

describe('what a decision says about quality', () => {
  it('is junk only for a violation with a junk finding against the author', () => {
    for (const code of JUNK_FINDINGS) {
      expect(juryRulingOf(decision({ findingCode: code }))).toEqual({
        kind: 'junk',
        reason: code,
      });
    }
    // Harm is enforcement's business, and a viewpoint is nobody's.
    for (const code of [
      'harassment.targeted_abuse',
      'hate.slur',
      'sexual_content.nudity',
      'other.policy_specific',
    ] as const) {
      expect(juryRulingOf(decision({ findingCode: code }))).toEqual({ kind: 'withdraw' });
    }
    const spam = decision();
    const aboutReporter = {
      ...spam,
      findings: spam.findings.map((finding) => ({ ...finding, attribution: 'reporter' as const })),
    };
    expect(juryRulingOf(aboutReporter)).toEqual({ kind: 'withdraw' });
  });

  it('withdraws on any other outcome, and ignores a superseded revision', () => {
    for (const outcome of [
      'no_violation',
      'inconclusive',
      'insufficient_context',
      'escalated',
      'content_unavailable',
    ] as const) {
      expect(juryRulingOf(decision({ outcome }))).toEqual({ kind: 'withdraw' });
    }
    expect(juryRulingOf(decision({ status: 'superseded' }))).toEqual({ kind: 'ignore' });
  });
});

describe('through the decision worker', () => {
  async function ruledPost() {
    const post = await seedPost(scope, { oxyUserId: AUTHOR });
    await report({ type: 'post', id: post.id });
    return post.id;
  }

  it('records a spam ruling on the post and its author, once', async () => {
    const postId = await ruledPost();

    await apply(decision());
    await apply(decision());

    expect(await held()).toMatchObject([
      {
        source: 'jury',
        verdict: 'junk',
        reason: 'integrity.spam',
        postId,
        subjectOxyUserId: AUTHOR,
        actorOxyUserId: null,
        revokedAt: null,
      },
    ]);
    expect(metrics.getCounter('quality_jury_signal_total', { outcome: 'recorded' })).toBe(1);
    expect(metrics.getCounter('quality_jury_signal_total', { outcome: 'unchanged' })).toBe(1);
  });

  it('revokes it on appeal, and reinstates it if a later revision rules again', async () => {
    await ruledPost();
    await apply(decision());

    await apply(appeal());
    expect((await held())[0].revokedAt).toBeInstanceOf(Date);

    await apply(decision({ revision: 3, status: 'corrected' }));
    expect(await held()).toMatchObject([{ revokedAt: null }]);
  });

  it('lets no older revision undo a newer one, in either direction', async () => {
    await ruledPost();
    await apply(appeal());
    await apply(decision());
    expect(await held()).toEqual([]);

    await apply(decision({ revision: 3, status: 'corrected' }));
    await apply(appeal());
    expect(await held()).toMatchObject([{ revokedAt: null }]);
  });

  it('keeps nothing for a harm finding', async () => {
    await ruledPost();
    await apply(decision({ findingCode: 'harassment.targeted_abuse' }));
    expect(await held()).toEqual([]);
  });

  it('records no ruling with the store off, and still withdraws one held', async () => {
    await ruledPost();
    quality.store = 'off';
    await apply(decision());
    expect(await held()).toEqual([]);

    quality.store = 'shadow';
    await apply(decision());
    quality.store = 'off';
    await apply(appeal());
    expect((await held())[0].revokedAt).toBeInstanceOf(Date);
  });
});

describe('whether a kept ruling is in force', () => {
  const { provisionalMs, finalMs } = MtnConfig.feed.qualitySignals.juryLapse;
  const mode = crowdSource.enforcementMode;

  afterEach(() => {
    crowdSource.enforcementMode = mode;
    quality.signals = 'off';
  });

  async function ruledPost(status: 'provisional' | 'final') {
    const post = await seedPost(scope, { oxyUserId: AUTHOR });
    await report({ type: 'post', id: post.id });
    await apply(decision({ status }));
    return post.id;
  }

  /** What the consumers would act on now. */
  async function inForce(postId: string) {
    quality.signals = 'enforce';
    resetQualityEvidence();
    return (await ruledPostIds()).has(postId);
  }

  /** Age the ruling by moving the record of it back. */
  const age = (ms: number) =>
    getDb()
      .update(qualitySignals)
      .set({ updatedAt: new Date(Date.now() - ms) })
      .where(eq(qualitySignals.sourceRef, caseId));

  it('holds a provisional ruling back while moderation only observes', async () => {
    const postId = await ruledPost('provisional');
    crowdSource.enforcementMode = 'observe';
    expect(await inForce(postId)).toBe(false);
    crowdSource.enforcementMode = 'automatic';
    expect(await inForce(postId)).toBe(true);
  });

  it('lets a final ruling act while moderation only observes', async () => {
    const postId = await ruledPost('final');
    crowdSource.enforcementMode = 'observe';
    expect(await inForce(postId)).toBe(true);
  });

  it('acts on the final revision of a ruling it first held provisionally', async () => {
    const postId = await ruledPost('provisional');
    crowdSource.enforcementMode = 'observe';
    await apply(decision({ revision: 2, status: 'final' }));
    expect(await inForce(postId)).toBe(true);
  });

  it('lets a provisional ruling lapse long before a final one', async () => {
    crowdSource.enforcementMode = 'automatic';
    const postId = await ruledPost('provisional');
    await age(provisionalMs - 60_000);
    expect(await inForce(postId)).toBe(true);
    await age(provisionalMs + 60_000);
    expect(await inForce(postId)).toBe(false);
  });

  it('lets a final ruling lapse too', async () => {
    const postId = await ruledPost('final');
    await age(finalMs - 60_000);
    expect(await inForce(postId)).toBe(true);
    await age(finalMs + 60_000);
    expect(await inForce(postId)).toBe(false);
  });

  it('reads the age and the mode of a ruling alone', () => {
    const now = Date.now();
    const ruling = (reason: string, ms: number) => ({
      reason,
      updatedAt: new Date(now - ms),
    });
    const observe = { now, enforcementMode: 'observe' as const };
    expect(isRulingInForce(ruling('provisional:integrity.spam', 0), observe)).toBe(false);
    expect(isRulingInForce(ruling('integrity.spam', provisionalMs + 1), observe)).toBe(true);
    expect(isRulingInForce(ruling('integrity.spam', finalMs), observe)).toBe(false);
  });
});

describe('a ruling about an account', () => {
  const rule = (subject: { type: string; id: string }) =>
    recordJuryDecision({ decision: decision(), caseId, subject });

  it('names the account alone, and shows in its export', async () => {
    await seedPost(scope, { oxyUserId: AUTHOR });
    await report({ type: 'user', id: AUTHOR });

    expect(await rule({ type: 'user', id: AUTHOR })).toBe('recorded');
    expect(await held()).toMatchObject([{ postId: null, subjectOxyUserId: AUTHOR }]);

    const exported: unknown[] = [];
    for await (const record of qualityExportRecords(AUTHOR, 10)) exported.push(record);
    expect(exported).toMatchObject([{ type: 'qualitySignal', data: { sourceRef: caseId } }]);
  });

  it('names nobody who has nothing public left, or whose post is gone', async () => {
    expect(await rule({ type: 'user', id: AUTHOR })).toBe('gone');
    expect(await rule({ type: 'post', id: 'quality-jury-missing' })).toBe('gone');
    expect(await rule({ type: 'job', id: 'quality-jury-job' })).toBe('skipped');
    expect(await held()).toEqual([]);
  });

  it('goes with its post', async () => {
    const post = await seedPost(scope, { oxyUserId: AUTHOR });
    await rule({ type: 'post', id: post.id });
    await getDb().delete(posts).where(eq(posts.id, post.id));
    expect(await held()).toEqual([]);
  });
});
