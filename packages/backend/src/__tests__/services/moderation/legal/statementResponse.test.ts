import { describe, expect, it } from 'vitest';
import type { StatementView } from '../../../../services/moderation/legal/oxyModerationContract';
import { buildStatementResponse } from '../../../../services/moderation/legal/statementResponse';

function view(overrides: Partial<StatementView['contest']>, events: StatementView['events'] = []) {
  return {
    id: 's1',
    reference: 'SOR-AAAA-BBBB',
    contest: {
      kind: 'jury_appeal',
      handler: 'application',
      url: null,
      deadlineAt: null,
      reference: { crowdSourceCaseId: 'case_1' },
      appealable: false,
      ...overrides,
    },
    events,
  } as unknown as StatementView;
}

const local = { appealStatus: null, liftedAt: null } as never;

describe('what the appeal screen may offer for a statement', () => {
  it('offers an appeal for a jury decision Mention holds, and never sends the opaque contest reference', () => {
    const response = buildStatementResponse(view({}), local);
    expect(response.action).toBe('appeal');
    expect(response.statement.contest).not.toHaveProperty('reference');
  });

  it('offers none once an appeal exists, the restriction is lifted or the deadline passed', () => {
    const open = {
      appealStatus: 'open',
      appealFiledAt: new Date(),
      appealDecidedAt: null,
      appealOutcome: null,
      liftedAt: null,
    } as never;
    expect(buildStatementResponse(view({}), open)).toMatchObject({
      action: 'none',
      appeal: { status: 'open' },
    });
    expect(
      buildStatementResponse(view({}), { appealStatus: null, liftedAt: new Date() } as never)
        .action,
    ).toBe('none');
    expect(
      buildStatementResponse(
        view({ deadlineAt: '2026-01-01T00:00:00Z' }),
        local,
        new Date('2026-06-01'),
      ).action,
    ).toBe('none');
  });

  it('shows redress and no form for an authority order, which a jury cannot hear', () => {
    expect(buildStatementResponse(view({ kind: 'authority_redress' }), undefined).action).toBe(
      'redress_only',
    );
  });

  it('reads a counter-notice’s course off the statement’s events', () => {
    const url = 'https://oxy.so/transparency/legal/counter-notice/?reference=OXY-7K3M-9Q2D';
    const available = buildStatementResponse(
      view({ kind: 'counter_notice', handler: 'oxy', url }),
      undefined,
    );
    expect(available).toMatchObject({
      action: 'counter_notice',
      counterNotice: { claimReference: 'OXY-7K3M-9Q2D', state: 'available', reinstateAt: null },
    });

    const filed = buildStatementResponse(
      view({ kind: 'counter_notice', handler: 'oxy', url }, [
        {
          id: 'e1',
          type: 'contest_opened',
          data: { reinstateAt: '2026-12-30T00:00:00Z' },
          createdAt: '2026-12-16T00:00:00Z',
        },
      ]),
      undefined,
    );
    expect(filed).toMatchObject({
      action: 'none',
      counterNotice: { state: 'filed', reinstateAt: '2026-12-30T00:00:00Z' },
    });
  });
});
