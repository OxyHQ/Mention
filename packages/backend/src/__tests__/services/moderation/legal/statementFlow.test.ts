/**
 * A jury restriction, end to end, against a real database: the enforcement and the statement
 * of reasons it owes commit together, Oxy is told once and in order, the author can appeal
 * through CrowdSource, and the decision that answers the appeal is reported back.
 *
 * Oxy and CrowdSource are the two seams, and both are injected (`OxyModerationApi`,
 * `CaseAppealGateway`); everything between them is real.
 */
import { decisionFixture } from '@crowdsource.you/core/testing';
import { uuidv7 } from '@oxy.so/db';
import { and, eq, inArray } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { claimModerationOutboxEvent } from '../../../../db/moderation/moderationOutboxRepository';
import { closePostgres, connectPostgres, type Database } from '../../../../db/postgres';
import {
  moderationEnforcements,
  moderationOutbox,
  moderationStatements,
} from '../../../../db/schema/moderation';
import { posts } from '../../../../db/schema/posts';
import { applyDecisionEnforcement } from '../../../../services/moderation/ModerationEnforcementService';
import { fileJuryAppeal } from '../../../../services/moderation/legal/appealService';
import { CaseAppealError } from '../../../../services/moderation/legal/caseAppealGateway';
import type { OxyModerationApi } from '../../../../services/moderation/legal/oxyModerationClient';
import { settleAppealsForDecision } from '../../../../services/moderation/legal/statementIssuer';
import { deliverStatementOutboxEvent } from '../../../../services/moderation/legal/statementDeliveryWorker';
import { moderationNoticesFor } from '../../../../services/moderation/legal/statementNotice';

let db: Database;
const postIds: string[] = [];
const decisionIds: string[] = [];

async function createPost(overrides: { federated?: boolean } = {}): Promise<string> {
  const id = uuidv7();
  await db.insert(posts).values({
    id,
    oxyUserId: 'oxy-statement-author',
    status: 'published',
    ...(overrides.federated ? { federationActivityId: `https://remote.example/${id}` } : {}),
  });
  postIds.push(id);
  return id;
}

function decision(outcome: 'violation' | 'no_violation', revision = 1) {
  const fixture = { ...decisionFixture({ outcome }), revision, id: `dec_${randomUUID()}` };
  decisionIds.push(fixture.id);
  return fixture;
}

async function enforce(
  postId: string,
  decided: ReturnType<typeof decision>,
  caseId = `case_${randomUUID()}`,
) {
  await applyDecisionEnforcement({
    decision: decided,
    caseId,
    subject: { type: 'post', id: postId },
    mode: 'automatic',
  });
  return caseId;
}

async function statementsOf(postId: string) {
  return db.select().from(moderationStatements).where(eq(moderationStatements.subjectId, postId));
}

/** An Oxy that accepts everything, and says what it was told. */
function fakeOxy() {
  const calls: string[] = [];
  const api: OxyModerationApi = {
    createStatement: vi.fn(async (body) => {
      calls.push(`create:${body.idempotencyKey}`);
      return {
        id: `oxy-${randomUUID()}`,
        reference: 'SOR-AAAA-BBBB',
        contest: { kind: 'jury_appeal', handler: 'application', url: null },
        delivery: { inApp: true, email: 'queued' },
        replayed: false,
      };
    }),
    appendStatementEvent: vi.fn(async (_id, body) => {
      calls.push(`event:${body.type}`);
      return { id: 'event' };
    }),
    readStatement: vi.fn(),
    listDirectives: vi.fn(),
    acknowledgeDirective: vi.fn(),
  };
  return { api, calls };
}

/**
 * Deliver the queued steps of THIS file's statements, oldest first. The outbox is shared by
 * every test file, so only the events of the posts created here are claimed.
 */
async function deliverAll(api: OxyModerationApi, notify = vi.fn(async () => undefined)) {
  const mine = db
    .select({ id: moderationStatements.id })
    .from(moderationStatements)
    .where(inArray(moderationStatements.subjectId, postIds));
  const queued = await db
    .select({ id: moderationOutbox.id })
    .from(moderationOutbox)
    .where(
      and(
        eq(moderationOutbox.status, 'pending'),
        inArray(moderationOutbox.payloadStatementId, mine),
      ),
    )
    .orderBy(moderationOutbox.createdAt, moderationOutbox.id);
  for (const { id } of queued) {
    const event = await claimModerationOutboxEvent({ leaseOwner: 'test', eventId: id });
    if (!event) continue;
    await deliverStatementOutboxEvent(event, { api, notify });
    await db
      .update(moderationOutbox)
      .set({ status: 'processed' })
      .where(eq(moderationOutbox.id, id));
  }
  return notify;
}

beforeAll(async () => {
  db = await connectPostgres();
});

afterEach(async () => {
  await db.delete(moderationStatements).where(inArray(moderationStatements.subjectId, postIds));
  await db
    .delete(moderationEnforcements)
    .where(inArray(moderationEnforcements.decisionId, decisionIds));
  await db.delete(posts).where(inArray(posts.id, postIds));
  postIds.length = 0;
  decisionIds.length = 0;
});

afterAll(async () => {
  await closePostgres();
});

describe('a jury restriction owes its author a statement of reasons', () => {
  it('writes the statement with the enforcement, once, and none for what changed nothing', async () => {
    const postId = await createPost();
    const violation = decision('violation');
    await enforce(postId, violation);
    await enforce(postId, violation); // the webhook arrives twice

    const [statement] = await statementsOf(postId);
    expect(await statementsOf(postId)).toHaveLength(1);
    expect(statement).toMatchObject({
      subjectOxyUserId: 'oxy-statement-author',
      action: 'restrict',
      restrictionType: 'content_disabled',
      decisionId: violation.id,
    });
    expect(statement.enforcementId).not.toBeNull();

    // A federated post's author is not an Oxy account Mention can tell.
    const remote = await createPost({ federated: true });
    await enforce(remote, decision('violation'));
    expect(await statementsOf(remote)).toHaveLength(0);
  });

  it('tells Oxy about the statement, then about its lifting, in order, and notifies the author', async () => {
    const postId = await createPost();
    const caseId = await enforce(postId, decision('violation'));
    await enforce(postId, decision('no_violation', 2), caseId);

    const oxy = fakeOxy();
    const notify = await deliverAll(oxy.api);

    expect(
      oxy.calls.map(
        (call) =>
          call.split(':')[0] + ':' + (call.split(':')[0] === 'event' ? call.split(':')[1] : ''),
      ),
    ).toEqual(['create:', 'event:restriction_lifted']);
    const [statement] = await statementsOf(postId);
    expect(statement.liftedAt).not.toBeNull();
    expect(statement.oxyStatementId).not.toBeNull();
    expect(notify).toHaveBeenCalledWith('oxy-statement-author', statement.oxyStatementId);
    expect(await moderationNoticesFor([statement.oxyStatementId as string])).toEqual(
      new Map([[statement.oxyStatementId, expect.objectContaining({ event: 'lifted' })]]),
    );
  });

  it('records a refusal no retry can change and retries every other failure', async () => {
    const postId = await createPost();
    await enforce(postId, decision('violation'));
    const oxy = fakeOxy();
    vi.mocked(oxy.api.createStatement).mockRejectedValueOnce(
      Object.assign(new Error('down'), { status: 503 }),
    );
    const [{ id: outboxId }] = await db
      .select({ id: moderationOutbox.id })
      .from(moderationOutbox)
      .innerJoin(
        moderationStatements,
        eq(moderationStatements.id, moderationOutbox.payloadStatementId),
      )
      .where(eq(moderationStatements.subjectId, postId));
    const event = await claimModerationOutboxEvent({ leaseOwner: 'test', eventId: outboxId });
    await expect(
      deliverStatementOutboxEvent(event!, { api: oxy.api, notify: vi.fn() }),
    ).rejects.toThrow('down');

    vi.mocked(oxy.api.createStatement).mockRejectedValueOnce(
      Object.assign(new Error('gone'), {
        status: 404,
        response: { data: { error: 'SUBJECT_NOT_FOUND', message: 'no such account' } },
      }),
    );
    await deliverStatementOutboxEvent(event!, { api: oxy.api, notify: vi.fn() });
    const [statement] = await statementsOf(postId);
    expect(statement.oxyStatementId).toBeNull();
    expect(statement.deliveryError).toContain('SUBJECT_NOT_FOUND');
  });
});

describe('appealing a jury restriction', () => {
  async function deliveredStatement() {
    const postId = await createPost();
    const caseId = await enforce(postId, decision('violation'));
    const oxy = fakeOxy();
    await deliverAll(oxy.api);
    const [statement] = await statementsOf(postId);
    return { postId, caseId, statement, oxy };
  }

  it('files the appeal as the author, records it, and tells Oxy the contest opened', async () => {
    const { statement, caseId, oxy } = await deliveredStatement();
    const gateway = {
      file: vi.fn(async () => ({
        appealId: 'appeal_1',
        openedRevision: 2,
        status: 'open' as const,
      })),
    };
    const input = {
      userId: 'oxy-statement-author',
      statementId: statement.oxyStatementId as string,
      reason: 'finding_incorrect' as const,
      statement: 'It was satire.',
    };

    const state = await fileJuryAppeal(input, gateway);
    expect(state).toMatchObject({ status: 'open', outcome: null });
    expect(gateway.file).toHaveBeenCalledWith(
      expect.objectContaining({
        caseId,
        appellantOxyUserId: 'oxy-statement-author',
        statement: 'It was satire.',
      }),
    );
    await expect(fileJuryAppeal(input, gateway)).rejects.toMatchObject({
      code: 'STATEMENT_APPEAL_EXISTS',
    });

    await deliverAll(oxy.api);
    expect(oxy.calls).toContain('event:contest_opened');
  });

  it('answers 404 for someone else’s statement and maps a refusal or an outage', async () => {
    const { statement } = await deliveredStatement();
    const refuse = { file: vi.fn().mockRejectedValue(new CaseAppealError('not_eligible', 'no')) };
    const down = { file: vi.fn().mockRejectedValue(new CaseAppealError('unavailable', 'down')) };
    const base = {
      statementId: statement.oxyStatementId as string,
      reason: 'context_missing' as const,
    };

    await expect(fileJuryAppeal({ ...base, userId: 'someone-else' }, refuse)).rejects.toMatchObject(
      { statusCode: 404 },
    );
    await expect(
      fileJuryAppeal({ ...base, userId: 'oxy-statement-author' }, refuse),
    ).rejects.toMatchObject({ code: 'STATEMENT_NOT_APPEALABLE' });
    await expect(
      fileJuryAppeal({ ...base, userId: 'oxy-statement-author' }, down),
    ).rejects.toMatchObject({ statusCode: 502 });
    expect((await statementsOf(statement.subjectId))[0].appealStatus).toBeNull();
  });

  it('settles the appeal when the decision it opened arrives, and reports the outcome', async () => {
    const { statement, caseId, oxy } = await deliveredStatement();
    const gateway = {
      file: async () => ({ appealId: 'appeal_1', openedRevision: 2, status: 'open' as const }),
    };
    await fileJuryAppeal(
      {
        userId: 'oxy-statement-author',
        statementId: statement.oxyStatementId as string,
        reason: 'finding_incorrect',
      },
      gateway,
    );

    const answer = decision('no_violation', 2);
    // An older revision does not answer it; the one the appeal opened does.
    await db.transaction((tx) => settleAppealsForDecision({ ...answer, revision: 1 }, caseId, tx));
    expect((await statementsOf(statement.subjectId))[0].appealStatus).toBe('open');
    await db.transaction((tx) => settleAppealsForDecision(answer, caseId, tx));

    const [settled] = await statementsOf(statement.subjectId);
    expect(settled).toMatchObject({ appealStatus: 'decided', appealOutcome: 'overturned' });
    await deliverAll(oxy.api);
    expect(oxy.calls).toEqual(
      expect.arrayContaining(['event:contest_opened', 'event:contest_decided']),
    );
  });
});
