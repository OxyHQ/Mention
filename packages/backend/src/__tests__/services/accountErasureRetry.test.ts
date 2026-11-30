import { describe, expect, it } from 'vitest';
import { DrizzleQueryError } from 'drizzle-orm/errors';

/**
 * The erasure's retry policy and its error text, without a database
 * (`services/accounts/accountErasure/erasureRetry.ts`). The ledger half (the
 * backoff stored on the row, the ceiling refusing the automatic claim, the
 * operator resuming it) is in `accountErasure.test.ts` and
 * `accountEventReconciliation.test.ts`.
 */

import {
  ERASURE_MAX_ATTEMPTS,
  ERASURE_RETRY_BASE_MS,
  ERASURE_RETRY_CEILING_LOG,
  ERASURE_RETRY_MAX_MS,
  ErasureStepError,
  REDACTED_ACCOUNT,
  describeErasureError,
  erasureRetryDelayMs,
  isBelowRetryCeiling,
  postgresCause,
} from '../../services/accounts/accountErasure/erasureRetry';
import { RECONCILIATION_INTERVAL_MS } from '../../services/accounts/accountErasure/AccountEventReconciliationJob';

const MINUTE = 60 * 1000;
const ACCOUNT = '01a0d834-0000-7000-8000-00000000beef';

/** What postgres.js rejects with when `statement_timeout` cancels a statement. */
function statementTimeout(): Error {
  return Object.assign(new Error('canceling statement due to statement timeout'), {
    name: 'PostgresError',
    code: '57014',
    severity: 'ERROR',
    // Postgres puts row values here; it must never reach the ledger.
    detail: `Key (oxy_user_id)=(${ACCOUNT}) is still referenced`,
  });
}

/** The exact statement that failed in production, as drizzle wraps it. */
function failedContentRoomHostUpdate(): DrizzleQueryError {
  return new DrizzleQueryError(
    'update "posts" set "content_room_host" = $1, "updated_at" = $2 where ("posts"."content_room_host" = $3 and ("posts"."oxy_user_id" is null or "posts"."oxy_user_id" <> $4)) returning "id"',
    [null, '2026-11-30T05:00:00.000Z', ACCOUNT, ACCOUNT],
    statementTimeout(),
  );
}

describe('erasureRetryDelayMs', () => {
  it('starts at the sweep interval, doubles, and stops at the cap', () => {
    expect(ERASURE_RETRY_BASE_MS).toBeGreaterThanOrEqual(RECONCILIATION_INTERVAL_MS);
    expect([1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => erasureRetryDelayMs(n) / MINUTE)).toEqual([
      5, 10, 20, 40, 80, 160, 320, 360, 360,
    ]);
    expect(erasureRetryDelayMs(500)).toBe(ERASURE_RETRY_MAX_MS);
    // A row that never recorded an attempt gets the first wait, not a fraction of it.
    expect(erasureRetryDelayMs(0)).toBe(ERASURE_RETRY_BASE_MS);
  });

  it('reaches the ceiling about a day after the first attempt', () => {
    let waited = 0;
    for (let attempt = 1; attempt < ERASURE_MAX_ATTEMPTS; attempt += 1) {
      waited += erasureRetryDelayMs(attempt);
    }
    expect(waited / (60 * MINUTE)).toBeGreaterThan(20);
    expect(waited / (60 * MINUTE)).toBeLessThan(26);
  });

  it('allows attempts below the ceiling and none at or past it', () => {
    expect(isBelowRetryCeiling(ERASURE_MAX_ATTEMPTS - 1)).toBe(true);
    expect(isBelowRetryCeiling(ERASURE_MAX_ATTEMPTS)).toBe(false);
    expect(isBelowRetryCeiling(82)).toBe(false);
  });
});

describe('describeErasureError', () => {
  it('leads with the SQLSTATE and the Postgres message, and keeps no bound parameter', () => {
    const text = describeErasureError(failedContentRoomHostUpdate(), [ACCOUNT]);
    expect(text).toMatch(
      /^57014 canceling statement due to statement timeout \(query: update "posts"/,
    );
    expect(text).not.toContain('params');
    expect(text).not.toContain(ACCOUNT);
    expect(text).not.toContain('2026-11-30');
    // `detail` carries row values and is never read.
    expect(text).not.toContain('still referenced');
  });

  it('finds the Postgres error however deep the wrapping is', () => {
    const wrapped = new Error('outer', {
      cause: new Error('middle', { cause: statementTimeout() }),
    });
    expect(postgresCause(wrapped)).toEqual({
      code: '57014',
      message: 'canceling statement due to statement timeout',
    });
    expect(describeErasureError(wrapped)).toBe(
      '57014 canceling statement due to statement timeout (outer)',
    );
    expect(postgresCause(new Error('no database here'))).toBeNull();
    // A `code` that is not a SQLSTATE (Node's own) is not mistaken for one.
    expect(postgresCause(Object.assign(new Error('x'), { code: 'ECONNRESET' }))).toBeNull();
  });

  it('keeps a plain error as it is, with the account id and handle replaced', () => {
    expect(
      describeErasureError(new Error(`delivery to ${ACCOUNT} (@someone) failed`), [
        ACCOUNT,
        'someone',
      ]),
    ).toBe(`delivery to ${REDACTED_ACCOUNT} (@${REDACTED_ACCOUNT}) failed`);
    expect(describeErasureError('a string')).toBe('a string');
  });

  it('bounds the text', () => {
    expect(describeErasureError(new Error('x'.repeat(5_000))).length).toBe(1_000);
  });
});

describe('ErasureStepError', () => {
  it('names the step, carries the SQLSTATE, and does not keep the original as its cause', () => {
    const error = new ErasureStepError('posts.contentRoomHost', failedContentRoomHostUpdate(), [
      ACCOUNT,
    ]);
    expect(error.step).toBe('posts.contentRoomHost');
    expect(error.sqlState).toBe('57014');
    expect(error.message).toMatch(
      /^erasure step posts\.contentRoomHost failed: 57014 canceling statement due to statement timeout/,
    );
    expect(error.message).not.toContain(ACCOUNT);
    expect(error.cause).toBeUndefined();
    expect(new ErasureStepError('caches.dropped', new Error('redis down'), []).sqlState).toBeNull();
  });
});

describe('the alarm contract', () => {
  it('logs the ceiling with the exact text the CloudWatch metric filter matches', () => {
    expect(ERASURE_RETRY_CEILING_LOG).toBe('[AccountErasure] erasure reached the retry ceiling');
  });
});
