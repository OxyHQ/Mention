import { describe, expect, it } from 'bun:test';
import { parseTechForPalestineSummary } from '../casualtyFigures';

const answer = (overrides: Record<string, unknown> = {}) => ({
  gaza: {
    reports: 1,
    last_update: '2026-03-04',
    killed: { total: 12345, children: 2345, women: 100 },
    injured: { total: 34567 },
    ...overrides,
  },
  west_bank: { killed: { total: 1 } },
});

describe('parseTechForPalestineSummary', () => {
  it('reads the three counts and the date, and nothing else', () => {
    expect(parseTechForPalestineSummary(answer())).toEqual({
      killed: 12345,
      children: 2345,
      injured: 34567,
      lastUpdate: '2026-03-04',
    });
  });

  it('discards an answer with any count missing, negative, fractional or not a number', () => {
    for (const bad of [
      { killed: { children: 1 } },
      { killed: { total: -1, children: 1 } },
      { killed: { total: 1.5, children: 1 } },
      { killed: { total: '12345', children: 1 } },
      { killed: { total: Number.MAX_SAFE_INTEGER + 2, children: 1 } },
      { injured: {} },
      { injured: { total: null } },
    ]) {
      expect(parseTechForPalestineSummary(answer(bad))).toBeNull();
    }
  });

  it('discards an answer whose date is missing or not a calendar date', () => {
    for (const lastUpdate of [
      undefined,
      '2026-02-30',
      '4 March 2026',
      '2026-03-04T00:00:00Z',
      20260304,
    ]) {
      expect(parseTechForPalestineSummary(answer({ last_update: lastUpdate }))).toBeNull();
    }
  });

  it('discards anything that is not the expected document', () => {
    for (const bad of [null, undefined, 'text', 42, [], {}, { gaza: null }, { gaza: 'x' }]) {
      expect(parseTechForPalestineSummary(bad)).toBeNull();
    }
  });
});
