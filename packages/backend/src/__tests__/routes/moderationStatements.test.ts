/**
 * What the appeal screen talks to: the statement read with the person's own session,
 * an appeal for a case Oxy holds, and a counter-notice Oxy refuses field by field.
 */
import express from 'express';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ oxyRequest: vi.fn() }));

vi.mock('../../utils/oxyHelpers', () => ({
  callerOxyUser: () => ({ request: mocks.oxyRequest }),
}));

import { closePostgres, connectPostgres } from '../../db/postgres';
import moderationStatementsRouter from '../../routes/moderationStatements.routes';

function makeApp() {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    (req as typeof req & { user: { id: string } }).user = { id: 'oxy-viewer' };
    next();
  });
  app.use('/moderation', moderationStatementsRouter);
  return app;
}

const oxyStatement = {
  id: 'stmt-1',
  reference: 'SOR-AAAA-BBBB',
  contest: {
    kind: 'jury_appeal',
    handler: 'oxy',
    url: 'https://mention.org/moderation/appeal/stmt-1',
    deadlineAt: null,
    reference: { secret: 'opaque' },
    appealable: true,
  },
  events: [],
};

beforeAll(async () => {
  await connectPostgres();
});
afterAll(async () => {
  await closePostgres();
});
beforeEach(() => mocks.oxyRequest.mockReset());

describe('/moderation (the appeal screen)', () => {
  it('reads the statement as the person, offers the appeal Oxy says is open, and hides the contest reference', async () => {
    mocks.oxyRequest.mockResolvedValueOnce(oxyStatement);
    const response = await request(makeApp()).get('/moderation/statements/stmt-1');

    expect(mocks.oxyRequest).toHaveBeenCalledWith('GET', '/moderation/statements/stmt-1');
    expect(response.status).toBe(200);
    expect(response.body.action).toBe('appeal');
    expect(response.body.statement.contest).not.toHaveProperty('reference');
  });

  it('answers 404 for a statement Oxy does not give this person', async () => {
    mocks.oxyRequest.mockRejectedValueOnce(Object.assign(new Error('no'), { status: 404 }));
    const response = await request(makeApp()).get('/moderation/statements/nope');
    expect(response.status).toBe(404);
    expect(response.body.error.code).toBe('STATEMENT_NOT_FOUND');
  });

  it('sends an appeal for a case Oxy holds to Oxy, with the person’s session', async () => {
    mocks.oxyRequest.mockResolvedValueOnce({});
    const response = await request(makeApp()).post('/moderation/appeals').send({
      statementId: 'stmt-oxy',
      reason: 'context_missing',
      statement: 'Please look again.',
    });

    expect(mocks.oxyRequest).toHaveBeenCalledWith(
      'POST',
      '/moderation/statements/stmt-oxy/appeal',
      {
        statement: 'Please look again.',
      },
    );
    expect(response.status).toBe(201);
    expect(response.body.appeal.status).toBe('open');
  });

  it('refuses an appeal body that names no reason', async () => {
    const response = await request(makeApp())
      .post('/moderation/appeals')
      .send({ statementId: 'x' });
    expect(response.status).toBe(400);
    expect(mocks.oxyRequest).not.toHaveBeenCalled();
  });

  it('relays Oxy’s per-field refusal of a counter-notice unchanged', async () => {
    const body = {
      error: 'Some details of your counter-notice need attention.',
      code: 'CONTENT_CLAIM_COUNTER_NOTICE_INVALID',
      fields: { 'subscriber.phone': 'Enter a telephone number we can reach you on.' },
    };
    mocks.oxyRequest.mockRejectedValueOnce(
      Object.assign(new Error('bad'), { status: 400, response: { status: 400, data: body } }),
    );
    const response = await request(makeApp())
      .post('/moderation/counter-notices')
      .send({ reference: 'OXY-7K3M-9Q2D' });

    expect(response.status).toBe(400);
    expect(response.body).toEqual(body);
  });
});
